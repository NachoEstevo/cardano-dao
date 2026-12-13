import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { openCardAccountStore } from '../src/card-account.js';

const accountId = 'titular';
const cardToken = 'tarjeta';
const firstPaidAt = '2026-01-31T10:00:00Z';
const at = '2026-02-28T10:00:00Z';
const after = '2026-03-01T10:00:00Z';
const editor = { id: 'editor-1', cardToken, merchantId: 'editor', at, amountCents: 2000, currency: 'USD' };
const music = { ...editor, id: 'musica-1', merchantId: 'musica' };
const news = { accountId, authorizationId: editor.id, merchantId: editor.merchantId, at: after };

function initialize(store, openingCents) {
  store.createAccount({ accountId, cardToken, openingCents });
  for (const merchantId of ['editor', 'musica'])
    store.createPermission({ cardToken, merchantId, firstPaidAt, totalMonths: 3, maxCents: 2000 });
}

function inMemory(t, openingCents = 8000) {
  const store = openCardAccountStore();
  t.after(() => store.close());
  initialize(store, openingCents);
  return store;
}

function amounts(store, expected) {
  const { bookCents, heldCents, availableCents, exposureCents } = store.getAccount(accountId);
  assert.deepEqual({ bookCents, heldCents, availableCents, exposureCents }, expected);
}

function temporaryDatabase(t) {
  const directory = mkdtempSync(join(tmpdir(), 'kado-card-account-'));
  const filename = join(directory, 'account.sqlite');
  t.after(() => {
    rmSync(filename, { force: true });
    rmdirSync(directory);
  });
  return filename;
}

test('los permisos no inmovilizan dinero y cada decisión respeta el mismo saldo', t => {
  const store = inMemory(t);
  amounts(store, { bookCents: 8000, heldCents: 0, availableCents: 8000, exposureCents: 0 });
  assert.equal(store.authorize({ ...editor, id: 'inicial', at: firstPaidAt }).reason, 'CYCLE_PAID');
  assert.equal(store.authorize({ ...editor, id: 'precio', amountCents: 2001 }).reason, 'PRICE_LIMIT');
  assert.deepEqual(store.moveFunds({ accountId, id: 'gasto', kind: 'DEBIT', amountCents: 6500 }),
    { applied: true, reason: 'DEBIT' });
  const declined = store.authorize(editor);
  assert.deepEqual(declined, { approved: false, reason: 'INSUFFICIENT_FUNDS', cycle: 2, policyVersion: 1 });
  amounts(store, { bookCents: 1500, heldCents: 0, availableCents: 1500, exposureCents: 0 });
  store.moveFunds({ accountId, id: 'recarga', kind: 'CREDIT', amountCents: 1000 });
  assert.deepEqual(store.authorize(editor), declined);
  assert.equal(store.authorize({ ...editor, id: 'nuevo' }).approved, true);
  assert.equal(store.authorize(music).reason, 'INSUFFICIENT_FUNDS');
  assert.equal(store.authorize({ ...music, id: 'abril', at: '2026-04-30T10:00:00Z' }).reason, 'EXPIRED');
  assert.equal(store.moveFunds({ accountId, id: 'otro-gasto', kind: 'DEBIT', amountCents: 501 }).applied, false);
  amounts(store, { bookCents: 2500, heldCents: 2000, availableCents: 500, exposureCents: 0 });
});

test('revocar impide nuevas autorizaciones del comercio y conserva las retenciones existentes', t => {
  const store = inMemory(t);
  const authorized = store.authorize(editor);
  assert.equal(authorized.approved, true);
  assert.equal(store.setPermissionStatus(cardToken, 'editor', 'REVOKED').version, 2);
  assert.equal(store.setPermissionStatus(cardToken, 'editor', 'REVOKED').version, 2);
  const denied = store.authorize({ ...editor, id: 'siguiente', at: '2026-03-31T10:00:00Z' });
  assert.deepEqual(denied, { approved: false, reason: 'REVOKED', cycle: 3, policyVersion: 2 });
  assert.deepEqual(store.authorize(editor), authorized);
  assert.equal(store.authorize(music).approved, true);
  const paid = store.reconcile({ ...news, id: 'clearing', kind: 'CLEARING', amountCents: 2000 });
  assert.equal(paid.coveredCents, 2000);
  assert.equal(paid.uncoveredCents, 0);
  amounts(store, { bookCents: 6000, heldCents: 2000, availableCents: 4000, exposureCents: 0 });
});

test('liquidaciones parciales consumen la retención y el cierre libera el remanente una sola vez', t => {
  const store = inMemory(t);
  store.authorize(editor);
  const partial = { ...news, id: 'parcial', kind: 'CLEARING', amountCents: 600, final: false };
  const first = store.reconcile(partial);
  assert.deepEqual(first, { debitedCents: 600, coveredCents: 600, releasedCents: 0, uncoveredCents: 0,
    overAuthorizedCents: 0, unmatched: false, afterRelease: false, outOfOrder: false });
  amounts(store, { bookCents: 7400, heldCents: 1400, availableCents: 6000, exposureCents: 0 });
  assert.deepEqual(store.reconcile(partial), first);
  assert.throws(() => store.reconcile({ ...partial, amountCents: 601 }));
  const final = store.reconcile({ ...partial, id: 'final', amountCents: 900, final: true });
  assert.equal(final.releasedCents, 500);
  assert.equal(final.uncoveredCents, 0);
  assert.equal(store.reconcile({ ...news, id: 'vencimiento-posterior', kind: 'EXPIRED' }).releasedCents, 0);
  assert.equal(store.authorize({ ...editor, id: 'doble-cobro' }).reason, 'CYCLE_PAID');
  amounts(store, { bookCents: 6500, heldCents: 0, availableCents: 6500, exposureCents: 0 });
});

for (const kind of ['REVERSED', 'EXPIRED']) {
  test(`${kind} devuelve saldo y una presentación tardía o mayor muestra el faltante`, t => {
    const store = inMemory(t, 2500);
    store.authorize(editor);
    const release = { ...news, id: 'liberar', kind };
    assert.equal(store.reconcile(release).releasedCents, 2000);
    assert.equal(store.reconcile(release).releasedCents, 2000);
    assert.equal(store.reconcile({ ...release, id: 'otro-aviso' }).releasedCents, 0);
    assert.equal(store.authorize({ ...editor, id: 'otro-intento', at: after }).reason, 'CYCLE_USED');
    store.moveFunds({ accountId, id: 'gasto', kind: 'DEBIT', amountCents: 1500 });
    const clearing = { ...news, id: 'tardio', kind: 'CLEARING', amountCents: 2300 };
    const result = store.reconcile(clearing);
    assert.equal(result.afterRelease, true);
    assert.equal(result.uncoveredCents, 2300);
    assert.equal(result.overAuthorizedCents, 300);
    assert.deepEqual(store.reconcile(clearing), result);
    amounts(store, { bookCents: -1300, heldCents: 0, availableCents: 0, exposureCents: 1300 });
    assert.equal(store.authorize({ ...music, id: 'en-exposicion', at: after }).reason, 'INSUFFICIENT_FUNDS');
    store.moveFunds({ accountId, id: 'regularizacion', kind: 'CREDIT', amountCents: 1500 });
    amounts(store, { bookCents: 200, heldCents: 0, availableCents: 200, exposureCents: 0 });
  });
}

test('una presentación sin autorización se contabiliza y bloquea una autorización tardía del mismo ID', t => {
  const store = inMemory(t, 1500);
  const clearing = { ...news, id: 'forzado', kind: 'CLEARING', amountCents: 2500 };
  const result = store.reconcile(clearing);
  assert.equal(result.unmatched, true);
  assert.equal(result.uncoveredCents, 2500);
  assert.equal(store.authorize(editor).reason, 'ALREADY_RESOLVED');
  assert.deepEqual(store.reconcile(clearing), result);
  assert.throws(() => store.reconcile({ ...clearing, id: 'otro', merchantId: 'musica' }));
  amounts(store, { bookCents: -1000, heldCents: 0, availableCents: 0, exposureCents: 1000 });
});

test('diferencia de clearing con retención activa no usa dinero comprometido sin registrar exposición', t => {
  const store = inMemory(t, 4000);
  store.authorize(editor);
  store.authorize(music);
  const result = store.reconcile({ ...news, id: 'ajuste', kind: 'CLEARING', amountCents: 2500 });
  assert.equal(result.coveredCents, 2000);
  assert.equal(result.overAuthorizedCents, 500);
  assert.equal(result.uncoveredCents, 500);
  amounts(store, { bookCents: 1500, heldCents: 2000, availableCents: 0, exposureCents: 500 });
});

test('ignora una liberación anterior a la autorización y conserva el importe al reintentar', t => {
  const store = inMemory(t);
  store.authorize(editor);
  const result = store.reconcile({ ...news, id: 'atrasado', kind: 'EXPIRED', at: firstPaidAt });
  assert.deepEqual(result, { releasedCents: 0, unmatched: false, outOfOrder: true });
  assert.equal(store.reconcile({ ...news, id: 'vigente', kind: 'REVERSED' }).releasedCents, 2000);
  assert.deepEqual(store.reconcile({ ...news, id: 'atrasado', kind: 'EXPIRED', at: firstPaidAt }), result);
  amounts(store, { bookCents: 8000, heldCents: 0, availableCents: 8000, exposureCents: 0 });
});

test('persiste decisiones y eventos y rechaza reutilizar un identificador con otros datos', t => {
  const filename = temporaryDatabase(t);
  const original = openCardAccountStore(filename);
  try {
    initialize(original, 5000);
    original.authorize(editor);
    original.reconcile({ ...news, id: 'clearing', kind: 'CLEARING', amountCents: 2500 });
  } finally {
    original.close();
  }
  const restored = openCardAccountStore(filename);
  try {
    initialize(restored, 5000);
    assert.equal(restored.authorize(editor).approved, true);
    assert.throws(() => restored.authorize({ ...music, id: editor.id }));
    assert.throws(() => restored.reconcile({ ...news, id: 'clearing', kind: 'CLEARING', amountCents: 2501 }));
    assert.equal(restored.reconcile({ ...news, id: 'clearing', kind: 'CLEARING', amountCents: 2500 }).debitedCents, 2500);
    assert.deepEqual(restored.getAccount(accountId).events.map(item => item.event.id), ['clearing']);
    amounts(restored, { bookCents: 2500, heldCents: 0, availableCents: 2500, exposureCents: 0 });
  } finally {
    restored.close();
  }
});

test('dos conexiones independientes compiten por los mismos fondos entre comercios', { timeout: 15000 }, async t => {
  const filename = temporaryDatabase(t);
  const original = openCardAccountStore(filename);
  try { initialize(original, 3500); } finally { original.close(); }

  const gate = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const workers = [editor, music].map(request => new Worker(`
    const { workerData, parentPort } = require('node:worker_threads');
    import(workerData.module).then(({ openCardAccountStore }) => {
      const store = openCardAccountStore(workerData.filename);
      try {
        const flag = new Int32Array(workerData.gate);
        parentPort.postMessage('ready');
        Atomics.wait(flag, 0, 0);
        parentPort.postMessage(store.authorize(workerData.request).reason);
      } finally {
        store.close();
      }
    });
  `, { eval: true, workerData: { filename, request, gate: gate.buffer,
    module: new URL('../src/card-account.js', import.meta.url).href } }));

  try {
    assert.deepEqual((await Promise.all(workers.map(worker => once(worker, 'message')))).flat(), ['ready', 'ready']);
    const replies = workers.map(worker => once(worker, 'message'));
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0, workers.length);
    assert.deepEqual((await Promise.all(replies)).flat().sort(), ['APPROVED', 'INSUFFICIENT_FUNDS']);
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()));
  }

  const store = openCardAccountStore(filename);
  try {
    const { authorizations } = store.getAccount(accountId);
    assert.equal(authorizations.length, 2);
    assert.equal(authorizations.filter(entry => entry.holdCents === 2000).length, 1);
    amounts(store, { bookCents: 3500, heldCents: 2000, availableCents: 1500, exposureCents: 0 });
  } finally {
    store.close();
  }
});
