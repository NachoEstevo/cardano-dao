import assert from 'node:assert/strict';
import test from 'node:test';
import { CML } from '@lucid-evolution/lucid';
import { connect } from './network.js';
import { loadSession } from './session.js';
import { expired, reachedSlot, spentInputs } from './settlement.js';

test('el reloj local no habilita recuperar si el último bloque todavía está 40 slots atrás', async () => {
  const { lucid, now } = await connect('emulator');
  const end = now() + 60000;
  const slot = lucid.unixTimeToSlot(end);
  assert.equal(await reachedSlot(lucid, end, async () => [{ abs_slot: slot - 40 }]), false);
  assert.equal(await reachedSlot(lucid, end, async () => []), false);
  assert.equal(await reachedSlot(lucid, end, async () => [{ abs_slot: slot }]), true);
});

async function start() {
  const connection = await connect('emulator');
  const session = await loadSession('emulator', 'fixture', { create: true, connection });
  const act = action => session.act({ action });
  await act('create');
  return { ...session, act, connection, request: session.act };
}

test('los dos comercios compiten por el disponible, sin reservar cuotas futuras', async () => {
  const { snapshot, act } = await start();
  assert.equal(snapshot().floor, 3500000);
  assert.equal(snapshot().free, 8000000);
  assert.equal(snapshot().locked, 0);
  assert.deepEqual(snapshot().permits.map(permit => permit.name), ['Studio Pro', 'Music']);
  await act('withdraw');
  await act('withdraw');
  await act('authorize:0');
  assert.equal(snapshot().free, 1000000);
  await assert.rejects(act('authorize:1'), /unavailable/);
  await act('revoke:0');
  await act('redirect:0-0');
  assert.match(snapshot().events.at(-1).reason, /local evaluation/);
  await act('capture:0-0');
  await act('close');
  assert.equal(snapshot().paid, 3000000);
  assert.equal(snapshot().returned, 5000000);
  assert.deepEqual(snapshot().actions, []);
  assert.doesNotMatch(JSON.stringify(snapshot()), /privateKey|ed25519|cbor|witness/);
});

test('una pantalla vieja no autoriza otro período y los pendientes sobreviven al cierre', async () => {
  const { snapshot, act, request, connection } = await start();
  const { revision } = snapshot();
  connection.advance(300000);
  await assert.rejects(request({ action: 'authorize:0', revision }), /period changed/);
  await act('authorize:0');
  await act('revoke:0');
  await act('advance');
  await assert.rejects(act('authorize:0'), /unavailable/);
  await assert.rejects(act('capture:0-1'), /unavailable/);
  await act('authorize:1');
  await act('close');
  assert.equal(snapshot().recovery.holds.length, 2);
  await act('capture:1-2');
  await act('reclaim:0-1');
  assert.deepEqual(snapshot().recovery.holds, []);
  assert.equal(snapshot().returned, 5000000);
  assert.equal(snapshot().paid, 3000000);
});

test('una respuesta perdida deja un hash único hasta conciliar la misma transacción', async () => {
  const { connection, act, snapshot } = await start();
  const submit = connection.submit;
  connection.submit = async cbor => {
    await submit(cbor);
    throw Error('respuesta perdida');
  };
  await assert.rejects(act('authorize:0'), /respuesta perdida/);
  const hash = snapshot().pendingHash;
  assert.ok(hash);
  assert.deepEqual(snapshot().actions, ['confirm']);
  await assert.rejects(act('authorize:1'), /unavailable/);
  await act('confirm');
  await act('confirm');
  assert.equal(snapshot().events.filter(e => e.hash === hash).length, 1);
  assert.equal(snapshot().locked, 3000000);
  assert.equal(snapshot().free, 5000000);
});

test('una consulta ausente no prueba vencimiento ni un gasto ajeno prueba pago', async () => {
  const { lucid, owner, merchants, now } = await connect('emulator');
  lucid.selectWallet.fromPrivateKey(owner.privateKey);
  const expiresAt = now() + 60000;
  const tx = await lucid.newTx().pay.ToAddress(merchants[0].address, { lovelace: 3000000n }).validTo(expiresAt).complete();
  const intent = { hash: tx.toHash(), cbor: tx.toCBOR(), expiresAt };
  const slot = Number(CML.Transaction.from_cbor_hex(intent.cbor).body().ttl());
  const tip = { abs_slot: slot - 1, block_time: expiresAt / 1000 };
  let is_spent = false;
  let present = false;
  const read = async (endpoint, body) => {
    if (endpoint === 'tip') return [tip];
    if (endpoint === 'tx_cbor') return present ? [{ tx_hash: intent.hash }] : [];
    return body._utxo_refs.map(item => {
      const [tx_hash, index] = item.split('#');
      return { tx_hash, tx_index: Number(index), is_spent };
    });
  };
  assert.equal(await expired(intent, expiresAt, read), false);
  tip.abs_slot++;
  assert.equal(await expired(intent, expiresAt, read), 'expired');
  is_spent = true;
  assert.equal(await expired(intent, expiresAt, read), false);
  tip.abs_slot += 60;
  assert.equal(await expired(intent, expiresAt, read), 'conflict');
  present = true;
  assert.equal(await expired(intent, expiresAt, read), false);
  await assert.rejects(spentInputs(['missing#0'], async () => []), /did not return a complete spend status/);
});
