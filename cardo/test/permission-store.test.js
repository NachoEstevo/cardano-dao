import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { openPermissionStore } from '../src/permission-store.js';

const input = {
  cardToken: 'card', merchantId: 'editor', totalMonths: 3, maxCents: 2000,
  firstPaidAt: '2026-01-31T10:00:00Z'
};
const request = {
  cardToken: 'card', merchantId: 'editor', at: '2026-02-28T10:00:00Z',
  amountCents: 2000, currency: 'USD', id: 'first'
};

function temporaryDatabase(t) {
  const directory = mkdtempSync(join(tmpdir(), 'kado-permissions-'));
  const filename = join(directory, 'permissions.sqlite');
  t.after(() => {
    rmSync(filename, { force: true });
    // Do not recursively remove unexpected contents.
    rmdirSync(directory);
  });
  return filename;
}

test('cada par tarjeta y comercio tiene su propio permiso, sin compartir memoria entre stores', t => {
  const store = openPermissionStore();
  const other = openPermissionStore();
  t.after(() => { store.close(); other.close(); });
  store.create(input);
  store.create({ ...input, cardToken: 'second' });
  store.create({ ...input, merchantId: 'music' });
  assert.equal(other.get('card', 'editor'), null);
  assert.throws(() => other.authorize(request), /Permission not found/);
  store.setStatus('card', 'editor', 'SUSPENDED');
  assert.equal(store.authorize(request).reason, 'SUSPENDED');
  assert.equal(store.authorize({ ...request, merchantId: 'music' }).approved, true);
  assert.equal(store.authorize({ ...request, cardToken: 'second' }).approved, true);
});

test('el reinicio y los reintentos conservan reservas, decisiones y liquidaciones', t => {
  const filename = temporaryDatabase(t);
  const original = openPermissionStore(filename);
  try {
    original.create(input);
    assert.equal(original.authorize(request).approved, true);
  } finally {
    original.close();
  }
  const store = openPermissionStore(filename);
  try {
    const restored = store.create(input);
    assert.equal(restored.attempts.length, 1);
    assert.ok(Object.isFrozen(restored.attempts[0]));
    assert.deepEqual(store.authorize(request).state, restored);
    assert.throws(() => store.create({ ...input, maxCents: 2100 }), /different terms/);
    assert.throws(() => store.authorize({ ...request, amountCents: 1 }));
    assert.deepEqual(store.get('card', 'editor'), restored);
    const resolution = { id: 'first', outcome: 'SETTLED' };
    const paid = store.resolve('card', 'editor', resolution);
    assert.deepEqual(store.resolve('card', 'editor', resolution), paid);
    assert.equal(store.authorize({ ...request, id: 'next' }).reason, 'CYCLE_PAID');
    store.setStatus('card', 'editor', 'REVOKED');
    assert.equal(store.create(input).status, 'REVOKED');
  } finally {
    store.close();
  }
});

test('dos conexiones concurrentes no reservan dos veces el mismo ciclo', { timeout: 15000 }, async t => {
  const filename = temporaryDatabase(t);
  const creator = openPermissionStore(filename);
  try { creator.create(input); } finally { creator.close(); }
  // Both workers open independent connections before the start signal.
  const workers = ['one', 'two'].map(id => new Worker(`
    const { workerData, parentPort } = require('node:worker_threads');
    import(workerData.module).then(({ openPermissionStore }) => {
      const store = openPermissionStore(workerData.filename);
      parentPort.once('message', () => {
        let reason;
        try { reason = store.authorize(workerData.request).reason; }
        finally { store.close(); }
        parentPort.postMessage(reason);
      });
      parentPort.postMessage('ready');
    });
  `, {
    eval: true,
    workerData: {
      filename, request: { ...request, id },
      module: new URL('../src/permission-store.js', import.meta.url).href
    }
  }));
  try {
    await Promise.all(workers.map(worker => once(worker, 'message')));
    const replies = workers.map(worker => once(worker, 'message'));
    for (const worker of workers) worker.postMessage('start');
    assert.deepEqual((await Promise.all(replies)).flat().sort(), ['APPROVED', 'CYCLE_RESERVED']);
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()));
  }
  const store = openPermissionStore(filename);
  try {
    const { attempts } = store.get('card', 'editor');
    assert.equal(attempts.length, 2);
    assert.equal(attempts.filter(a => a.outcome === 'RESERVED').length, 1);
  } finally {
    store.close();
  }
});
