import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CML, Emulator, Lucid, credentialToAddress, generateEmulatorAccountFromPrivateKey as account,
  getAddressDetails, utxoToCore
} from '@lucid-evolution/lucid';
import { assembleOwner, selectOwner } from './wallet.js';

const addressHex = address => CML.Address.from_bech32(address).to_hex();
const payment = address => getAddressDetails(address).paymentCredential;
const asCip30 = utxos => utxos.map(input => utxoToCore(input).to_cbor_hex());

function witness(privateKey, hash, datum) {
  const keys = CML.VkeywitnessList.new();
  keys.add(CML.make_vkey_witness(CML.TransactionHash.from_hex(hash), CML.PrivateKey.from_bech32(privateKey)));
  const result = CML.TransactionWitnessSet.new();
  result.set_vkeywitnesses(keys);
  if (datum != null) result.set_plutus_datums(datums(datum));
  return result.to_cbor_hex();
}

function datums(value) {
  const list = CML.PlutusDataList.new();
  list.add(CML.PlutusData.from_cbor_hex(value));
  return list;
}

test('selecciona una cuenta enterprise de Preprod y entrega una transacción válida con una firma externa', async () => {
  const owner = account({ lovelace: 24_000_000n });
  const merchant = account({});
  const provider = new Emulator([owner]);
  const live = await provider.getUtxos(owner.address);
  const lucid = await Lucid(provider, 'Preprod');
  const selected = await selectOwner(lucid, provider, { addressHex: addressHex(owner.address), utxos: asCip30(live) });
  assert.deepEqual(selected, { address: owner.address, utxos: live });
  const prepared = await lucid.newTx().pay.ToAddress(merchant.address, { lovelace: 5_000_000n }).complete();
  const quote = { cbor: prepared.toCBOR(), owner: selected.address };
  const hash = prepared.toHash();
  const signed = assembleOwner(quote, hash, witness(owner.privateKey, hash));
  assert.equal(await provider.submitTx(signed), hash);
  provider.awaitBlock();
  assert.equal((await provider.getUtxos(merchant.address))[0].assets.lovelace, 5_000_000n);
});

test('la clave de pago anterior conserva su propia garantía al rotar a otra dirección base', async () => {
  const old = account({ lovelace: 5_000_000n });
  const current = account({ lovelace: 25_000_000n });
  const other = account({ lovelace: 50_000_000n });
  const stake = payment(account({}).address);
  old.address = credentialToAddress('Preprod', payment(old.address), stake);
  current.address = credentialToAddress('Preprod', payment(current.address), stake);
  const provider = new Emulator([old, { ...old, assets: { lovelace: 7_000_000n } }, current, other]);
  const oldInputs = await provider.getUtxos(old.address);
  const all = [...oldInputs, ...await provider.getUtxos(current.address), ...await provider.getUtxos(other.address)];
  const lucid = await Lucid(provider, 'Preprod');
  const result = await selectOwner(lucid, provider, { addressHex: addressHex(current.address), utxos: asCip30(all) }, payment(old.address).hash);
  assert.equal(result.address, old.address);
  assert.deepEqual(result.utxos.map(input => input.assets.lovelace), [7_000_000n, 5_000_000n]);
  assert.deepEqual(await lucid.wallet().getUtxos(), result.utxos);
});

test('saldo aparente, duplicado o de otra red no cuenta como fondeo de una sola dirección', async () => {
  const first = account({ lovelace: 12_000_000n });
  const second = account({ lovelace: 12_000_000n });
  const stake = payment(account({}).address);
  first.address = credentialToAddress('Preprod', payment(first.address), stake);
  second.address = credentialToAddress('Preprod', payment(second.address), stake);
  const provider = new Emulator([first, second]);
  const [one] = await provider.getUtxos(first.address);
  const [two] = await provider.getUtxos(second.address);
  const lucid = await Lucid(provider, 'Preprod');
  const connected = addressHex(first.address);
  const mainnet = credentialToAddress('Mainnet', payment(first.address));

  for (const utxos of [
    asCip30([one, one, two]),
    asCip30([{ ...one, txHash: 'a1'.repeat(32), assets: { lovelace: 25_000_000n } }]),
    asCip30([{ ...one, assets: { lovelace: 25_000_000n } }])
  ]) await assert.rejects(selectOwner(lucid, provider, { addressHex: connected, utxos }), /18 tADA/);
  await assert.rejects(selectOwner(lucid, provider, { addressHex: addressHex(mainnet), utxos: asCip30([one]) }), /Preprod/);
  await assert.rejects(selectOwner(lucid, provider, { addressHex: connected, utxos: ['ab'] }), /invalid CIP-30 output/);
  assert.equal(lucid.wallet(), undefined);
});

test('solo el testigo correcto se copia y el datum de la transacción original se conserva', async () => {
  const owner = account({ lovelace: 24_000_000n });
  const other = account({});
  const provider = new Emulator([owner]);
  const lucid = await Lucid(provider, 'Preprod');
  lucid.selectWallet.fromAddress(owner.address, await provider.getUtxos(owner.address));
  const prepared = await lucid.newTx().pay.ToAddress(other.address, { lovelace: 5_000_000n }).complete();
  const tx = prepared.toTransaction();
  const original = tx.witness_set();
  original.set_plutus_datums(datums('01'));
  const cbor = CML.Transaction.new(tx.body(), original, true, tx.auxiliary_data()).to_cbor_hex();
  const hash = prepared.toHash();
  const quote = { cbor, owner: owner.address };
  assert.throws(() => assembleOwner(quote, hash, witness(other.privateKey, hash)), /signature does not match/);
  assert.throws(() => assembleOwner(quote, hash, witness(owner.privateKey, 'b2'.repeat(32))), /signature does not match/);
  assert.throws(() => assembleOwner(quote, 'b2'.repeat(32), witness(owner.privateKey, hash)), /transaction body changed/);
  const signed = CML.Transaction.from_cbor_hex(assembleOwner(quote, hash, witness(owner.privateKey, hash, '02')));
  assert.equal(CML.hash_transaction(signed.body()).to_hex(), hash);
  assert.equal(signed.witness_set().plutus_datums().get(0).to_cbor_hex(), '01');
  assert.equal(signed.witness_set().vkeywitnesses().len(), 1);
});
