import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import {
  CML, coreToOutRef, coreToTxOutput, credentialToAddress, getAddressDetails, slotToUnixTime, validatorToScriptHash
} from '@lucid-evolution/lucid';
import { query } from '../preprod-index.js';
import { inline, listingFor, none, price } from '../lab/payments.js';
import { protocolFor, readAccount, readPending } from './protocol.js';

const network = 'Preprod';
const opening = ['offer:0', 'offer:1', 'create', 'withdraw', 'authorize:0', 'revoke:0'];
const hashPattern = /^[0-9a-f]{64}$/;
const floor = 3_500_000n;
const initialBalance = 8_000_000n;
const withdrawal = 2_000_000n;
const list = xs => Array.from({ length: xs?.len() ?? 0 }, (_, i) => xs.get(i));
const ref = ({ txHash, outputIndex }) => `${txHash}#${outputIndex}`;
const address = hash => credentialToAddress(network, { type: 'Key', hash });

function describe(row, action) {
  const { tx_hash: hash, block_hash: blockHash, block_height: block, absolute_slot: slot, cbor } = row;
  assert.ok(Number.isSafeInteger(block) && block > 0 && hashPattern.test(blockHash) &&
    Number.isSafeInteger(slot) && slot >= 0 && typeof cbor === 'string', `Unconfirmed inclusion for ${action}`);
  const tx = CML.Transaction.from_cbor_hex(cbor);
  const body = tx.body();
  assert.equal(CML.hash_transaction(body).to_hex(), hash, `Hash mismatch for ${action}`);
  assert.equal(tx.is_valid(), true, `Invalid transaction flag for ${action}`);
  const witnesses = tx.witness_set();
  assert.equal(witnesses.bootstrap_witnesses()?.len() ?? 0, 0);
  const [witness, ...extra] = list(witnesses.vkeywitnesses());
  assert.ok(witness && !extra.length, `Expected one payment key signature for ${action}`);
  const signer = witness.vkey().hash().to_hex();
  assert.ok(witness.vkey().verify(Buffer.from(hash, 'hex'), witness.ed25519_signature()), `Invalid signature for ${action}`);
  assert.deepEqual(list(body.required_signers()).map(key => key.to_hex()), [signer]);
  assert.ok(body.fee() > 0n);
  const start = body.validity_interval_start();
  const end = body.ttl();
  assert.ok((start === undefined || BigInt(slot) >= start) && (end === undefined || BigInt(slot) < end),
    `Inclusion outside the signed interval for ${action}`);
  const outputs = list(body.outputs()).map((output, outputIndex) => ({ ...coreToTxOutput(output), txHash: hash, outputIndex }));
  return {
    action, hash, blockHash, block, slot, signer, fee: body.fee(), start, end, mint: body.mint(), outputs,
    inputs: list(body.inputs()).map(coreToOutRef), references: list(body.reference_inputs()).map(coreToOutRef),
    scripts: list(witnesses.plutus_v3_scripts()).map(script => script.hash().to_hex())
  };
}

function minted(tx, policy, unit, quantity) {
  const id = CML.ScriptHash.from_hex(policy);
  assert.equal(tx.mint?.policy_count(), 1);
  const assets = tx.mint.get_assets(id);
  assert.equal(assets?.keys().len(), 1);
  assert.equal(tx.mint.get(id, CML.AssetName.from_hex(unit.slice(policy.length))), quantity);
}

function verifyOffer(tx) {
  const configs = tx.inputs.map(seed => listingFor(seed, { address: address(tx.signer) }, network));
  const output = tx.outputs[0];
  const [config, ...extra] = configs.filter(candidate => output.address === candidate.listing && output.assets[candidate.unit] === 1n);
  assert.ok(config && !extra.length, `Unexpected offer origin for ${tx.action}`);
  assert.deepEqual(output.assets, config.publication);
  assert.equal(output.datum, inline([price, none, none]).value);
  assert.equal(output.scriptRef, undefined);
  minted(tx, config.policy, config.unit, 1n);
  return { policy: config.policy, merchant: tx.signer, output };
}

function accountOutput(tx, protocol) {
  const [output, ...extra] = tx.outputs.filter(item => item.address === protocol.accountAddress);
  assert.ok(output && !extra.length && output.outputIndex === 0 && !output.scriptRef);
  assert.deepEqual(output.assets, { lovelace: output.assets.lovelace, [protocol.unit]: 1n });
  assert.equal(readAccount(output).floor, floor);
  return output;
}

function payment(tx, index, signer, amount, exactAddress) {
  const output = tx.outputs[index];
  assert.ok(output && !output.datum && !output.datumHash && !output.scriptRef);
  const details = getAddressDetails(output.address);
  assert.equal(details.networkId, 0);
  assert.deepEqual(details.paymentCredential, { type: 'Key', hash: signer });
  if (exactAddress) assert.equal(output.address, exactAddress);
  assert.deepEqual(output.assets, { lovelace: amount });
}

function checkRange(tx, from, to) {
  assert.ok(tx.start !== undefined && slotToUnixTime(network, Number(tx.start)) >= from,
    `Invalid start of the interval for ${tx.action}`);
  if (to !== undefined) {
    assert.ok(tx.end !== undefined && slotToUnixTime(network, Number(tx.end)) <= to,
      `Invalid end of the interval for ${tx.action}`);
  }
}

export async function inspectProof(proof, read = query) {
  proof ??= JSON.parse(await readFile(new URL('./proof.json', import.meta.url), 'utf8'));
  assert.ok(Array.isArray(proof), 'The proof must be an array of actions and hashes');
  // Studio spends its pending output. Música spends the account, so either can go first.
  const order = proof.map(step => step.action);
  const independent = ['capture:0-0', 'authorize:1'];
  if (order[opening.length] === 'authorize:1') independent.reverse();
  const musicPaid = order.includes('capture:1-0');
  const ending = musicPaid ? ['capture:1-0', 'close'] : ['close', 'reclaim:1-0'];
  assert.deepEqual(order, [...opening, ...independent, ...ending]);
  const hashes = proof.map(step => step.hash);
  assert.ok(hashes.every(hash => typeof hash === 'string' && hashPattern.test(hash)));
  assert.equal(new Set(hashes).size, proof.length);
  const rows = await read('tx_cbor', { _tx_hashes: hashes });
  assert.equal(rows.length, hashes.length);
  const txs = proof.map(({ hash, action }, i) => {
    const matches = rows.filter(row => row.tx_hash === hash);
    assert.equal(matches.length, 1, `No confirmed CBOR for ${action} ${hash}`);
    const tx = describe(matches[0], action);
    if (i > 0) {
      const previous = rows.find(row => row.tx_hash === hashes[i - 1]);
      assert.ok(previous.block_height < tx.block && previous.absolute_slot < tx.slot ||
        previous.block_height === tx.block && previous.absolute_slot === tx.slot && previous.block_hash === tx.blockHash,
      `Unexpected inclusion order for ${action}`);
    }
    return tx;
  });

  const byAction = new Map(txs.map(tx => [tx.action, tx]));
  const [published0, published1, created, withdrawn, authorized0, revoked] = txs;
  const captured = byAction.get('capture:0-0');
  const authorized1 = byAction.get('authorize:1');
  const closed = byAction.get('close');
  const offers = [verifyOffer(published0), verifyOffer(published1)];
  const owner = created.signer;
  assert.equal(new Set([owner, ...offers.map(offer => offer.merchant)]).size, 3);
  const candidates = created.inputs.map(seed => protocolFor(seed, { address: address(owner) }, network));
  const [protocol, ...extra] = candidates.filter(candidate =>
    created.outputs[0].address === candidate.accountAddress && created.outputs[0].assets[candidate.unit] === 1n);
  assert.ok(protocol && !extra.length, 'Could not derive the account NFT from the signed seed');
  const pendingScriptHash = validatorToScriptHash(protocol.pendingValidator);

  const knownScripts = new Set([protocol.accountAddress, protocol.pendingAddress, ...offers.map(({ output }) => output.address)]);
  const scriptOutputs = tx => tx.outputs.filter(output => knownScripts.has(output.address));
  const knownRefs = new Set(txs.flatMap(tx => scriptOutputs(tx).map(ref)));
  const verifyStep = (tx, { signer, script, consumes = [], references = [], outputs = [], hasMint = false }) => {
    assert.equal(tx.signer, signer, `Unexpected signature for ${tx.action}`);
    assert.deepEqual(tx.scripts, [script], `Expected validator for ${tx.action}`);
    assert.deepEqual(tx.inputs.map(ref).filter(input => knownRefs.has(input)).sort(), consumes.map(ref).sort(), `Unexpected spend for ${tx.action}`);
    assert.deepEqual(tx.references.map(ref).sort(), references.map(ref).sort(), `Unexpected reference for ${tx.action}`);
    assert.deepEqual(scriptOutputs(tx).map(ref), outputs.map(ref), `Unexpected outputs for ${tx.action}`);
    if (!hasMint) assert.equal(tx.mint?.policy_count() ?? 0, 0);
  };

  for (const [i, tx] of [published0, published1].entries()) {
    const { merchant, policy, output } = offers[i];
    verifyStep(tx, { signer: merchant, script: policy, outputs: [output], hasMint: true });
  }

  const funded = accountOutput(created, protocol);
  const initial = readAccount(funded);
  assert.equal(initial.owner, owner);
  assert.equal(initial.balance, initialBalance);
  assert.equal(initial.permits.length, 2);
  for (const [i, permit] of initial.permits.entries()) {
    const { merchant, policy } = offers[i];
    const destination = getAddressDetails(permit.recipient);
    assert.deepEqual(destination.paymentCredential, { type: 'Key', hash: merchant });
    assert.equal(destination.networkId, 0);
    assert.deepEqual([permit.merchant, permit.policy, permit.amount, permit.next, permit.revoked], [merchant, policy, price, 0, false]);
    assert.equal(permit.windows.length, 3);
    assert.ok(permit.windows.every(({ start, end }, j) => start < end && (j === 0 || permit.windows[j - 1].end <= start)));
  }
  verifyStep(created, { signer: owner, script: protocol.policy, references: offers.map(offer => offer.output), outputs: [funded], hasMint: true });
  minted(created, protocol.policy, protocol.unit, 1n);
  payment(created, 1, owner, 5_000_000n);
  const ownerAddress = created.outputs[1].address;

  const free = accountOutput(withdrawn, protocol);
  verifyStep(withdrawn, { signer: owner, script: protocol.policy, consumes: [funded], outputs: [free] });
  payment(withdrawn, 1, owner, withdrawal, ownerAddress);
  assert.deepEqual(readAccount(free), { ...initial, balance: initialBalance - withdrawal });

  function authorization(tx, previous, permitIndex) {
    const prior = readAccount(previous);
    const permit = prior.permits[permitIndex];
    const { start, end } = permit.windows[0];
    const account = accountOutput(tx, protocol);
    const hold = tx.outputs[1];
    assert.equal(hold.address, protocol.pendingAddress);
    assert.equal(hold.scriptRef, undefined);
    assert.deepEqual(hold.assets, { lovelace: price });
    const pending = readPending(hold);
    assert.deepEqual(pending, {
      owner, merchant: permit.merchant, recipient: permit.recipient, amount: price,
      source: { txHash: previous.txHash, outputIndex: previous.outputIndex }, permitIndex, periodIndex: 0, start, end
    });
    verifyStep(tx, { signer: permit.merchant, script: protocol.policy,
      consumes: [previous], references: [offers[permitIndex].output], outputs: [account, hold] });
    checkRange(tx, start, end);
    const permits = prior.permits.map((item, i) => i === permitIndex ? { ...item, next: 1 } : item);
    assert.deepEqual(readAccount(account), { ...prior, balance: prior.balance - price, permits });
    return { account, hold, pending };
  }

  const editor = authorization(authorized0, free, 0);
  const restricted = accountOutput(revoked, protocol);
  const beforeRevoke = readAccount(editor.account);
  verifyStep(revoked, { signer: owner, script: protocol.policy, consumes: [editor.account], outputs: [restricted] });
  assert.deepEqual(readAccount(restricted), {
    ...beforeRevoke, permits: [{ ...beforeRevoke.permits[0], revoked: true }, beforeRevoke.permits[1]]
  });
  function verifyCharge(tx, { pending, hold }) {
    verifyStep(tx, { signer: pending.merchant, script: pendingScriptHash, consumes: [hold] });
    checkRange(tx, pending.start, pending.end);
    payment(tx, 0, pending.merchant, price, pending.recipient);
  }
  verifyCharge(captured, editor);

  const music = authorization(authorized1, restricted, 1);
  assert.equal(readAccount(music.account).balance, 0n);
  verifyStep(closed, { signer: owner, script: protocol.policy, consumes: [music.account], hasMint: true });
  minted(closed, protocol.policy, protocol.unit, -1n);
  payment(closed, 0, owner, floor, ownerAddress);
  if (musicPaid) {
    verifyCharge(byAction.get('capture:1-0'), music);
  } else {
    const reclaimed = byAction.get('reclaim:1-0');
    verifyStep(reclaimed, { signer: owner, script: pendingScriptHash, consumes: [music.hold] });
    checkRange(reclaimed, music.pending.end);
    payment(reclaimed, 0, owner, price, ownerAddress);
  }

  const transactions = txs.map(({ action, hash, block, slot, fee, signer }) => ({
    action, hash, block, slot, fee: String(fee), signer: signer === owner ? 'holder' : signer === offers[0].merchant ? 'merchant 0' : 'merchant 1'
  }));
  const contracts = [
    ...offers.map(({ policy, output }, i) => ({
      name: "Shared offer "+i, address: output.address, policy, tx: txs[i].hash
    })),
    { name: "Shared pool", address: protocol.accountAddress, policy: protocol.policy, tx: created.hash },
    { name: "Payment hold", address: protocol.pendingAddress, policy: null, tx: byAction.get("authorize:0").hash }
  ];
  return { transactions, contracts };
}

export async function verifyProof(proof, read = query) {
  return (await inspectProof(proof, read)).transactions;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.table(await verifyProof());
}
