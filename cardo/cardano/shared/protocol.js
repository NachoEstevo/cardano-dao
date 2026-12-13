import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  AddressSchema, Constr, Data, TxOutRefSchema, applyParamsToScript, calculateMinLovelaceFromUTxO,
  credentialToAddress, fromText, getAddressDetails, networkToId, validatorToAddress, validatorToScriptHash
} from '@lucid-evolution/lucid';
import { action, price } from '../lab/payments.js';

const floor = 3_500_000n;
const collateral = 5_000_000n;
const vaultToken = fromText('KadoVault');
const offerToken = fromText('KadoOffer');
const pkh = Data.Bytes({ minLength: 28, maxLength: 28 });
const windowSchema = Data.Object({ start: Data.Integer(), end: Data.Integer() });
const permitSchema = Data.Object({
  merchant: pkh, recipient: AddressSchema, policy: pkh, amount: Data.Integer(),
  windows: Data.Array(windowSchema), next: Data.Integer(), revoked: Data.Boolean()
});
const accountSchema = Data.Object({ owner: pkh, floor: Data.Integer(), permits: Data.Array(permitSchema) });
const pendingSchema = Data.Object({
  owner: pkh, merchant: pkh, recipient: AddressSchema, source: TxOutRefSchema,
  permitIndex: Data.Integer(), periodIndex: Data.Integer(), start: Data.Integer(), end: Data.Integer(), amount: Data.Integer()
});

let blueprint;
function code(title) {
  blueprint ??= JSON.parse(readFileSync(new URL('../lab/plutus.json', import.meta.url)));
  const validator = blueprint.validators.find(v => v.title === title);
  assert.ok(validator, `Build ${title} first`);
  return validator.compiledCode;
}

function keyAddress(address, network) {
  const details = getAddressDetails(address);
  assert.ok(['Base', 'Enterprise'].includes(details.type) && details.paymentCredential?.type === 'Key',
    'A key payment address is required');
  assert.equal(details.networkId, networkToId(network), 'Address belongs to another network');
  return details;
}

function credentialData({ type, hash }) {
  return type === 'Key' ? { PubKeyCredential: [hash] } : { ScriptCredential: [hash] };
}

function addressData(address, network) {
  const { paymentCredential, stakeCredential } = keyAddress(address, network);
  return {
    addressCredential: credentialData(paymentCredential),
    addressStakingCredential: stakeCredential ? { StakingHash: [credentialData(stakeCredential)] } : null
  };
}

function asCredential(credential) {
  return 'PubKeyCredential' in credential ? { type: 'Key', hash: credential.PubKeyCredential[0] }
    : { type: 'Script', hash: credential.ScriptCredential[0] };
}

function asAddress(datum, utxo) {
  const network = getAddressDetails(utxo.address).networkId === 1 ? 'Mainnet' : 'Custom';
  const stake = datum.addressStakingCredential?.StakingHash?.[0];
  assert.ok(stake || datum.addressStakingCredential === null, 'Unexpected collection address');
  return credentialToAddress(network, asCredential(datum.addressCredential), stake && asCredential(stake));
}

function time(value) {
  const ms = Number(value);
  assert.ok(Number.isSafeInteger(ms) && ms >= 0, 'Time out of range');
  return ms;
}

function onSlot(lucid, value) {
  assert.equal(typeof value, 'number', 'Specify time in Unix milliseconds');
  assert.equal(lucid.slotToUnixTime(lucid.unixTimeToSlot(value)), time(value), 'Time must match the start of a slot');
  return value;
}

const refData = ({ txHash, outputIndex }) => ({ txOutRefId: txHash, txOutRefIdx: BigInt(outputIndex) });
const inline = value => ({ kind: 'inline', value });

export function protocolFor(seed, owner, network) {
  const signer = keyAddress(owner.address, network).paymentCredential.hash;
  const pendingValidator = { type: 'PlutusV3', script: code('shared_hold.shared_hold.spend') };
  const accountValidator = {
    type: 'PlutusV3', script: applyParamsToScript(code('shared_pool.shared_pool.mint'), [
      new Constr(0, [seed.txHash, BigInt(seed.outputIndex)]), signer, validatorToScriptHash(pendingValidator)
    ])
  };
  const policy = validatorToScriptHash(accountValidator);
  return {
    network, owner: signer, seed: { txHash: seed.txHash, outputIndex: seed.outputIndex },
    accountValidator, pendingValidator, accountAddress: validatorToAddress(network, accountValidator),
    pendingAddress: validatorToAddress(network, pendingValidator), policy, unit: policy + vaultToken
  };
}

// A datum can be decoded independently. Authenticity also needs its NFT or source transaction.
export function readAccount(utxo) {
  const state = Data.from(utxo.datum, accountSchema);
  return {
    ...state, balance: utxo.assets.lovelace - state.floor,
    permits: state.permits.map(permit => ({
      ...permit, next: Number(permit.next), recipient: asAddress(permit.recipient, utxo),
      windows: permit.windows.map(({ start, end }) => ({ start: time(start), end: time(end) }))
    }))
  };
}

export function readPending(utxo) {
  const pending = Data.from(utxo.datum, pendingSchema);
  return {
    ...pending, recipient: asAddress(pending.recipient, utxo),
    source: { txHash: pending.source.txOutRefId, outputIndex: Number(pending.source.txOutRefIdx) },
    permitIndex: Number(pending.permitIndex), periodIndex: Number(pending.periodIndex),
    start: time(pending.start), end: time(pending.end)
  };
}

function current(protocol, account) {
  assert.equal(account.address, protocol.accountAddress);
  assert.equal(account.assets[protocol.unit], 1n);
  assert.equal(Object.keys(account.assets).length, 2);
  const state = Data.from(account.datum, accountSchema);
  assert.equal(state.owner, protocol.owner);
  assert.equal(state.floor, floor);
  assert.ok(account.assets.lovelace >= floor);
  return state;
}

function currentPending(protocol, pending) {
  assert.equal(pending.address, protocol.pendingAddress);
  const state = readPending(pending);
  assert.equal(state.owner, protocol.owner);
  assert.equal(state.amount, price);
  assert.deepEqual(pending.assets, { lovelace: state.amount });
  return state;
}

function ensureMinimum(lucid, address, assets, datum) {
  const minimum = calculateMinLovelaceFromUTxO(lucid.config().protocolParameters.coinsPerUtxoByte, { address, assets, datum });
  assert.ok(assets.lovelace >= minimum, `The output requires at least ${minimum} lovelace`);
}

function outputAccount(tx, protocol, state, lovelace) {
  assert.ok(lovelace >= state.floor, 'Insufficient available balance');
  return tx.pay.ToContract(protocol.accountAddress, inline(Data.to(state, accountSchema)), {
    lovelace, [protocol.unit]: 1n
  });
}

function spendAccount(lucid, protocol, account, redeemer, signer = protocol.owner) {
  return lucid.newTx().collectFrom([account], redeemer).attach.SpendingValidator(protocol.accountValidator).addSignerKey(signer);
}

function validOffer(offer, policy) {
  const { paymentCredential } = getAddressDetails(offer.address);
  assert.ok(paymentCredential?.type === 'Script' && paymentCredential.hash === policy &&
    offer.assets[policy + offerToken] === 1n && Object.keys(offer.assets).length === 2 && offer.assets.lovelace > 0n,
  'The offer does not match the permission policy');
}

function ownerRecipient(protocol, recipient) {
  assert.equal(keyAddress(recipient, protocol.network).paymentCredential.hash, protocol.owner,
    'Address must belong to the holder payment key');
}

function range(lucid, tx, validFrom, validTo) {
  assert.ok(validFrom < validTo, 'Empty validity interval');
  return tx.validFrom(onSlot(lucid, validFrom)).validTo(onSlot(lucid, validTo));
}

export function open(lucid, protocol, { seed, owner, permits, balance }) {
  ownerRecipient(protocol, owner.address);
  ownerRecipient(protocol, seed.address);
  assert.deepEqual(refData(seed), refData(protocol.seed));
  assert.ok(typeof balance === 'bigint' && balance > 0n, 'Invalid available balance');
  assert.ok(permits.length >= 1 && permits.length <= 2, 'An account can have at most two permissions');
  const state = { owner: protocol.owner, floor, permits: permits.map(({ merchant, policy, offer, windows }) => {
    validOffer(offer, policy);
    assert.equal(Data.from(offer.datum).fields[0], price, 'The current price does not match the permission');
    assert.equal(windows.length, 3, 'Cada permiso necesita tres ventanas');
    assert.ok(windows.every(({ start, end }, i) => start < end && (i === 0 || windows[i - 1].end <= start)),
      'Windows must be ordered and cannot overlap');
    return {
      merchant: keyAddress(merchant.address, protocol.network).paymentCredential.hash,
      recipient: addressData(merchant.address, protocol.network), policy, amount: price, next: 0n, revoked: false,
      windows: windows.map(({ start, end }) => ({ start: BigInt(onSlot(lucid, start)), end: BigInt(onSlot(lucid, end)) }))
    };
  }) };
  assert.ok(state.permits.every(permit => permit.merchant !== protocol.owner), 'The holder cannot also be the merchant');
  assert.equal(new Set(state.permits.map(permit => permit.merchant)).size, permits.length, 'Duplicate merchant');
  assert.equal(new Set(state.permits.map(permit => permit.policy)).size, permits.length, 'Oferta repetida');
  ensureMinimum(lucid, protocol.accountAddress, { lovelace: floor, [protocol.unit]: 1n }, Data.to(state, accountSchema));
  const tx = lucid.newTx().collectFrom([seed]).readFrom(permits.map(permit => permit.offer))
    .attach.MintingPolicy(protocol.accountValidator).mintAssets({ [protocol.unit]: 1n }, action(0, 0n))
    .addSignerKey(protocol.owner);
  return outputAccount(tx, protocol, state, floor + balance).pay.ToAddress(owner.address, { lovelace: collateral });
}

export function authorize(lucid, protocol, { account, permitIndex, periodIndex, offer, validFrom, validTo }) {
  const state = current(protocol, account);
  const permit = state.permits[permitIndex];
  const window = permit?.windows[periodIndex];
  assert.ok(window && Number.isInteger(permitIndex) && Number.isInteger(periodIndex), 'Unknown permission or period');
  validOffer(offer, permit.policy);
  const pending = Data.to({
    owner: state.owner, merchant: permit.merchant, recipient: permit.recipient, source: refData(account),
    permitIndex: BigInt(permitIndex), periodIndex: BigInt(periodIndex), ...window, amount: permit.amount
  }, pendingSchema);
  const funds = { lovelace: permit.amount };
  const tx = spendAccount(lucid, protocol, account, action(2, BigInt(permitIndex), BigInt(periodIndex), 0n, 1n), permit.merchant)
    .readFrom([offer]);
  ensureMinimum(lucid, protocol.pendingAddress, funds, pending);
  permit.next = BigInt(periodIndex + 1);
  return range(lucid, outputAccount(tx, protocol, state, account.assets.lovelace - permit.amount)
    .pay.ToContract(protocol.pendingAddress, inline(pending), funds), validFrom, validTo);
}

export function withdraw(lucid, protocol, { account, amount, recipient }) {
  const state = current(protocol, account);
  ownerRecipient(protocol, recipient);
  assert.ok(typeof amount === 'bigint' && amount > 0n, 'Invalid withdrawal amount');
  const funds = { lovelace: amount };
  ensureMinimum(lucid, recipient, funds);
  const tx = spendAccount(lucid, protocol, account, action(0, amount, 0n, 1n));
  return outputAccount(tx, protocol, state, account.assets.lovelace - amount).pay.ToAddress(recipient, funds);
}

export function revoke(lucid, protocol, { account, permitIndex }) {
  const state = current(protocol, account);
  assert.ok(Number.isInteger(permitIndex) && state.permits[permitIndex], 'Permiso desconocido');
  state.permits[permitIndex].revoked = true;
  return outputAccount(spendAccount(lucid, protocol, account, action(1, BigInt(permitIndex), 0n)), protocol, state, account.assets.lovelace);
}

export function capture(lucid, protocol, { pending, validFrom, validTo, recipient }) {
  const state = currentPending(protocol, pending);
  // El destino explícito permite evaluar un rechazo del validador en pruebas locales.
  const destination = recipient ?? state.recipient;
  keyAddress(destination, protocol.network);
  const tx = lucid.newTx().collectFrom([pending], action(0, 0n)).attach.SpendingValidator(protocol.pendingValidator)
    .addSignerKey(state.merchant).pay.ToAddress(destination, { lovelace: state.amount });
  return range(lucid, tx, validFrom, validTo);
}

export function reclaim(lucid, protocol, { pending, recipient, validFrom }) {
  const state = currentPending(protocol, pending);
  ownerRecipient(protocol, recipient);
  return lucid.newTx().collectFrom([pending], action(1, 0n)).attach.SpendingValidator(protocol.pendingValidator)
    .addSignerKey(state.owner).validFrom(onSlot(lucid, validFrom)).pay.ToAddress(recipient, { lovelace: state.amount });
}

export function close(lucid, protocol, { account, recipient }) {
  current(protocol, account);
  ownerRecipient(protocol, recipient);
  return spendAccount(lucid, protocol, account, action(3, 0n)).attach.MintingPolicy(protocol.accountValidator)
    .mintAssets({ [protocol.unit]: -1n }, action(1)).pay.ToAddress(recipient, { lovelace: account.assets.lovelace });
}
