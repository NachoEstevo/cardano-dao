import assert from 'node:assert/strict';
import test from 'node:test';
import { Blockfrost, Koios, PROTOCOL_PARAMETERS_DEFAULT, generatePrivateKey } from '@lucid-evolution/lucid';
import { connect } from './network.js';

const missing = '01'.repeat(32);

function env(t, name, value) {
  const previous = process.env[name];
  process.env[name] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

async function signedPayment({ lucid, owner, merchants }) {
  lucid.selectWallet.fromPrivateKey(owner.privateKey);
  const tx = await lucid.newTx().pay.ToAddress(merchants[0].address, { lovelace: 3_000_000n }).complete();
  return tx.sign.withWallet().complete();
}

test('el adaptador del emulador confirma gastos y conserva las salidas con el reloj alineado', async () => {
  const net = await connect('emulator');
  const { lucid, owner, merchants } = net;
  const wallets = [owner, ...merchants];
  assert.equal(new Set(wallets.map(w => w.address)).size, 3);
  for (const wallet of wallets) {
    assert.deepEqual(wallet.utxos.map(u => u.assets.lovelace), [100_000_000n, 10_000_000n]);
  }
  assert.equal(net.now() % 1_000, 0);
  assert.equal(lucid.slotToUnixTime(lucid.unixTimeToSlot(net.now())), net.now());
  const before = net.now();
  net.advance(1_001);
  assert.equal(net.now(), before + 2_000);
  assert.throws(() => net.advance(-1), RangeError);

  const signed = await signedPayment(net);
  const hash = signed.toHash();
  assert.equal(await net.confirmed(hash), null);
  assert.deepEqual(await net.outputs(hash), []);
  assert.equal(await net.submit(signed.toCBOR()), hash);
  assert.deepEqual(await net.confirmed(hash), { block: 1 });
  const outputs = await net.outputs(hash);
  assert.ok(outputs.every(o => o.txHash === hash));
  assert.ok(outputs.some(o => o.address === merchants[0].address && o.assets.lovelace === 3_000_000n));
  await assert.rejects(net.confirmed('../no-es-un-hash'), RangeError);
});

test('Yaci fondea dos salidas por cuenta y deriva el reloj y la confirmación del indexador', async t => {
  env(t, 'INDEXER_URL', 'http://127.0.0.1:18180/api/v1');
  env(t, 'YACI_ADMIN_URL', 'http://127.0.0.1:18100');
  const genesis = '2026-12-06T15:00:00Z';
  const txHash = '02'.repeat(32);
  const funding = new Map();
  let slot = 14;
  t.mock.method(Blockfrost.prototype, 'getProtocolParameters', async () => PROTOCOL_PARAMETERS_DEFAULT);
  t.mock.method(Blockfrost.prototype, 'getUtxos', async address => [...funding.get(address)].reverse());
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/genesis/shelley')) return Response.json({ networkId: 'Testnet', systemStart: genesis, slotLength: 1 });
    if (url.endsWith('/addresses/topup')) {
      const { address, adaAmount } = JSON.parse(options.body);
      const utxos = funding.get(address) ?? [];
      utxos.push({ txHash, outputIndex: utxos.length, address, assets: { lovelace: BigInt(adaAmount) * 1_000_000n } });
      funding.set(address, utxos);
      return Response.json({ status: true });
    }
    if (url.endsWith('/blocks/latest')) return Response.json({ slot });
    if (url.endsWith(`/txs/${missing}`)) return Response.json({}, { status: 404 });
    assert.ok(url.endsWith(`/txs/${txHash}`));
    return Response.json({ hash: txHash, invalid: false, block_height: 12, outputs: [{
      output_index: 1, address: [...funding.keys()][0], inline_datum: '00',
      amount: [{ unit: 'lovelace', quantity: '5000000' }]
    }] });
  });

  const net = await connect('yaci');
  assert.equal(funding.size, 3);
  for (const account of [net.owner, ...net.merchants]) {
    assert.deepEqual(account.utxos.map(u => u.assets.lovelace), [100_000_000n, 10_000_000n]);
  }
  assert.equal(net.now(), Date.parse(genesis) + 14_000);
  slot = 21;
  await net.refresh();
  assert.equal(net.now(), net.lucid.slotToUnixTime(slot));
  assert.equal(await net.confirmed(missing), null);
  assert.deepEqual(await net.confirmed(txHash), { block: 12 });
  const [output] = await net.outputs(txHash);
  assert.equal(output.outputIndex, 1);
  assert.equal(output.assets.lovelace, 5_000_000n);
  assert.equal(output.datum, '00');
});

test('Preprod valida las dos cuentas antes de consultar el proveedor', async t => {
  const first = 'KADO_LAB_MERCHANT_KEY';
  const second = 'KADO_SHARED_SECOND_KEY';
  const key = generatePrivateKey();
  t.mock.method(Koios.prototype, 'getProtocolParameters', async () => assert.fail('No debe consultar Koios'));
  env(t, first, key);
  env(t, second, 'clave inválida de prueba');
  await assert.rejects(connect('preprod'), error => error.message.includes(second) && !error.message.includes('clave inválida'));
  process.env[second] = key;
  await assert.rejects(connect('preprod'), /separate accounts/);
});

test('Preprod confirma por CBOR y filtra los fondos disponibles sin cargar la clave del titular', async t => {
  const local = await connect('emulator');
  const signed = await signedPayment(local);
  const hash = signed.toHash();
  const cbor = signed.toCBOR();
  env(t, 'KADO_LAB_MERCHANT_KEY', local.merchants[0].privateKey);
  env(t, 'KADO_SHARED_SECOND_KEY', local.merchants[1].privateKey);
  env(t, 'KOIOS_PREPROD_API_KEY', 'test-credential');
  t.mock.method(Koios.prototype, 'getProtocolParameters', async () => PROTOCOL_PARAMETERS_DEFAULT);
  t.mock.method(Koios.prototype, 'getUtxos', async address => [
    { address, assets: { lovelace: 12_000_000n } },
    { address, assets: { lovelace: 2_000_000n, token: 1n } },
    { address, assets: { lovelace: 3_000_000n }, datum: '00' }
  ]);
  let returnedHash = hash;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://preprod.koios.rest/api/v1/tx_cbor');
    assert.equal(options.headers.Authorization, 'Bearer test-credential');
    assert.equal(options.redirect, 'error');
    const { _tx_hashes: [requested] } = JSON.parse(options.body);
    return Response.json(requested === returnedHash ? [{ tx_hash: requested, block_height: 101, cbor }] : []);
  });

  const net = await connect('preprod');
  assert.equal(net.owner, null);
  assert.deepEqual(net.merchants.map(m => m.address), local.merchants.map(m => m.address));
  assert.deepEqual(net.merchants.map(m => m.utxos.map(u => u.assets.lovelace)), [[12_000_000n], [12_000_000n]]);
  assert.equal(net.now() % 1_000, 0);
  assert.throws(() => net.advance(1_000), /emulator/);
  assert.equal(await net.confirmed(missing), null);
  assert.deepEqual(await net.confirmed(hash), { block: 101 });
  assert.ok((await net.outputs(hash)).some(o => o.address === local.merchants[0].address && o.assets.lovelace === 3_000_000n));
  returnedHash = missing;
  await assert.rejects(net.confirmed(missing), /hash mismatch/);
});
