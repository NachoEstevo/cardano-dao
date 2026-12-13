import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { clearAndReconcile, settledEvent, recoverClearing } from '../src/asa-clearing.js';
import { openPermissionStore } from '../src/permission-store.js';
import { createReserveBridge } from '../src/reserve-bridge.js';
import { runClearing } from '../src/asa-run.js';
import { openCardAccountStore } from '../src/card-account.js';
import { cardAuthorizer } from '../src/card-asa.js';

const scope = { cardToken: 'card', merchantId: 'editor' };
const reference = { ...scope, token: 'transaction', authorizationToken: 'auth' };
const now = () => '2026-02-28T12:00:00Z';
const usd = amount => ({ amount, currency: 'USD' });

function settled() {
  return {
    token: reference.token, card_token: scope.cardToken, merchant: { acceptor_id: scope.merchantId },
    status: 'SETTLED', result: 'APPROVED', amounts: { settlement: usd(-2000), hold: usd(0) },
    events: [
      { token: 'cleared', type: 'CLEARING', result: 'APPROVED', effective_polarity: 'DEBIT',
        amounts: { settlement: usd(2000), cardholder: usd(2000), merchant: usd(2000) } },
      { token: 'auth', type: 'AUTHORIZATION', result: 'APPROVED', effective_polarity: 'DEBIT',
        amounts: { settlement: null, cardholder: usd(2000), merchant: usd(2000) } }
    ]
  };
}

test('la liquidación completa se refleja una sola vez en el saldo de tarjeta', t => {
  const ledger = openCardAccountStore();
  t.after(() => ledger.close());
  ledger.createAccount({ accountId: 'demo', cardToken: scope.cardToken, openingCents: 3000 });
  ledger.createPermission({ ...scope, firstPaidAt: '2026-01-31T12:00:00Z', totalMonths: 3, maxCents: 2000 });
  const adapter = cardAuthorizer(ledger, 'demo');
  adapter.authorize({ ...scope, id: reference.token, amountCents: 2000, currency: 'USD', at: now() });
  assert.throws(() => adapter.settle({ ...settled(), card_token: 'otra' }, reference, now()), /unique evidence/);
  const first = adapter.settle(settled(), reference, now());
  assert.equal(first.coveredCents, 2000);
  assert.deepEqual(adapter.settle(settled(), reference, '2026-03-01T00:00:00Z'), first);
  const replacement = settled();
  replacement.events[0].token = 'otra-presentacion';
  assert.throws(() => adapter.settle(replacement, reference, '2026-03-01T00:00:00Z'));
  assert.equal(ledger.getAccount('demo').heldCents, 0);
  assert.equal(ledger.getAccount('demo').bookCents, 1000);
});

test('reconoce una liquidación guardada con el identificador anterior', t => {
  const ledger = openCardAccountStore();
  t.after(() => ledger.close());
  ledger.createAccount({ accountId: 'demo', cardToken: scope.cardToken, openingCents: 3000 });
  ledger.createPermission({ ...scope, firstPaidAt: '2026-01-31T12:00:00Z', totalMonths: 3, maxCents: 2000 });
  ledger.authorize({ ...scope, id: reference.token, amountCents: 2000, currency: 'USD', at: now() });
  const saved = ledger.reconcile({ accountId: 'demo', id: 'cleared', authorizationId: reference.token,
    merchantId: scope.merchantId, amountCents: 2000, at: now(), kind: 'CLEARING' });
  const adapter = cardAuthorizer(ledger, 'demo');
  assert.deepEqual(adapter.settle(settled(), reference, '2026-03-01T00:00:00Z'), saved);
  assert.equal(ledger.getAccount('demo').bookCents, 1000);
});

test('una misma referencia de presentación no se aplica a dos transacciones', t => {
  const ledger = openCardAccountStore();
  t.after(() => ledger.close());
  ledger.createAccount({ accountId: 'demo', cardToken: scope.cardToken, openingCents: 5000 });
  ledger.createPermission({ ...scope, firstPaidAt: '2026-01-31T12:00:00Z', totalMonths: 3, maxCents: 2000 });
  const adapter = cardAuthorizer(ledger, 'demo');
  adapter.authorize({ ...scope, id: reference.token, amountCents: 2000, currency: 'USD', at: now() });
  adapter.settle(settled(), reference, now());
  const nextAt = '2026-03-31T12:00:00Z';
  adapter.authorize({ ...scope, id: 'next', amountCents: 2000, currency: 'USD', at: nextAt });
  const clearing = { ...settled(), token: 'next' };
  clearing.events[1].token = 'next-auth';
  assert.throws(() => adapter.settle(clearing, { ...reference, token: 'next', authorizationToken: 'next-auth' }, nextAt));
  const { bookCents, heldCents } = ledger.getAccount('demo');
  assert.deepEqual({ bookCents, heldCents }, { bookCents: 3000, heldCents: 2000 });
});

test('la conciliación de una presentación concurrente aplica un solo débito', { timeout: 15000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'kado-asa-clearing-'));
  const filename = join(directory, 'account.sqlite');
  t.after(() => {
    rmSync(filename, { force: true });
    rmdirSync(directory);
  });
  const ledger = openCardAccountStore(filename);
  try {
    ledger.createAccount({ accountId: 'demo', cardToken: scope.cardToken, openingCents: 3000 });
    ledger.createPermission({ ...scope, firstPaidAt: '2026-01-31T12:00:00Z', totalMonths: 3, maxCents: 2000 });
    ledger.authorize({ ...scope, id: reference.token, amountCents: 2000, currency: 'USD', at: now() });
  } finally {
    ledger.close();
  }
  const gate = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const workers = ['cleared', 'cleared', 'different'].map((token, i) => {
    const tx = settled();
    tx.events[0].token = token;
    return new Worker(`
      const { workerData, parentPort } = require('node:worker_threads');
      Promise.all(workerData.modules.map(path => import(path))).then(([{ openCardAccountStore }, { cardAuthorizer }]) => {
        const account = openCardAccountStore(workerData.filename);
        try {
          const flag = new Int32Array(workerData.gate);
          const adapter = cardAuthorizer(account, 'demo');
          parentPort.postMessage('ready');
          Atomics.wait(flag, 0, 0);
          try { parentPort.postMessage({ result: adapter.settle(workerData.tx, workerData.reference, workerData.at) }); }
          catch (error) { parentPort.postMessage({ error: error.message }); }
        } finally {
          account.close();
        }
      });
    `, { eval: true, workerData: { filename, tx, reference, gate: gate.buffer, at: `2026-02-28T12:00:0${i + 1}Z`,
      modules: ['../src/card-account.js', '../src/card-asa.js'].map(path => new URL(path, import.meta.url).href) } });
  });
  try {
    await Promise.all(workers.map(worker => once(worker, 'message')));
    const replies = workers.map(worker => once(worker, 'message'));
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0, workers.length);
    const responses = (await Promise.all(replies)).flat();
    const restored = openCardAccountStore(filename);
    try {
      const { bookCents, heldCents, events } = restored.getAccount('demo');
      assert.equal(bookCents, 1000);
      assert.equal(heldCents, 0);
      assert.equal(events.length, 1);
      for (const [i, token] of ['cleared', 'cleared', 'different'].entries()) {
        if (token === events[0].event.sourceEventId) assert.deepEqual(responses[i], { result: events[0].result });
        else assert.match(responses[i].error, /already used with different data/);
      }
    } finally {
      restored.close();
    }
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()));
  }
});

function fixture(t) {
  const store = openPermissionStore();
  t.after(() => store.close());
  const bridge = createReserveBridge(store);
  store.create({ ...scope, totalMonths: 3, maxCents: 2000, firstPaidAt: '2026-01-31T12:00:00Z' });
  bridge.confirm({ ...scope, cycle: 2, amountCents: 2000, lovelace: 3000000n,
    txHash: 'a'.repeat(64), outputIndex: 1, mandate: 'b'.repeat(64) });
  const request = { ...scope, currency: 'USD', amountCents: 2000, at: now(), id: reference.token };
  assert.equal(bridge.authorize({ ...request, amountCents: 2001, id: 'expensive' }).reason, 'PRICE_LIMIT');
  assert.equal(bridge.authorize(request).reason, 'APPROVED');
  assert.equal(bridge.authorize({ ...request, id: 'second' }).reason, 'CYCLE_RESERVED');
  return bridge;
}

test('importar el ejecutor ASA no inicia el CLI y rechaza un puente incompleto', async () => {
  await assert.rejects(runClearing({}), /reserve record/);
});

test('tras un corte, reconstruye la misma orden por GET y nunca reabre un intento revertido o vencido',async t=>{
  const store=openPermissionStore();
  t.after(()=>store.close());
  store.create({...scope,totalMonths:2,maxCents:2000,firstPaidAt:'2026-01-31T12:00:00Z'});
  const start=Date.parse(now());
  const reserve={...scope,cycle:2,amountCents:2000,txHash:'a'.repeat(64),outputIndex:0,
    commitment:{start,authEnd:start+5000,deadline:start+10000,depth:3,checkedAt:start}};
  const api=async method=>{assert.equal(method,'GET');return settled();};
  const resume=(time,record=reserve)=>recoverClearing(api,store,reference,record,()=>time);
  await assert.rejects(resume(start),/Manual reconciliation required/);
  const req={...scope,id:reference.token,currency:'USD',amountCents:2000,at:now()};
  store.authorize(req);
  await assert.rejects(resume(start+10000),/Manual reconciliation required/);
  await assert.rejects(resume(start+5000,{...reserve,cycle:3}),/Manual reconciliation required/);
  await assert.rejects(recoverClearing(async()=>({...settled(),status:'PENDING'}),store,reference,reserve),/[Ss]ettlement/);
  assert.equal(store.get(scope.cardToken,scope.merchantId).attempts[0].outcome,'RESERVED');
  const reversed={...req,id:'reversed'};
  const another=openPermissionStore();
  t.after(()=>another.close());
  another.create({...scope,totalMonths:2,maxCents:2000,firstPaidAt:'2026-01-31T12:00:00Z'});
  another.authorize(reversed);
  another.resolve(scope.cardToken,scope.merchantId,{id:reversed.id,outcome:'REVERSED'});
  await assert.rejects(recoverClearing(async()=>({...settled(),token:reversed.id}),another,
    {...reference,token:reversed.id},reserve,()=>start+5001),/Manual reconciliation required/);
  const order=await resume(start+5001);
  assert.deepEqual(order.order,{...reserve,id:reference.token});
  assert.deepEqual(await resume(start+5002),order);
});

test('un POST de clearing incierto se confirma por lectura sin repetirlo y ordena una sola vez', async t => {
  const bridge = fixture(t);
  let posts = 0;
  let gets = 0;
  const api = async (method, path, body) => {
    if (method === 'POST') {
      posts++;
      assert.equal(path, '/v1/simulate/clearing');
      assert.deepEqual(body, { token: reference.token, amount: 2000 });
      throw new Error('Respuesta perdida');
    }
    assert.equal(path, '/v1/transactions/transaction');
    if (++gets === 1) throw new Error('Lectura interrumpida');
    if (gets === 2) return { ...settled(), status: 'PENDING' };
    return settled();
  };
  const result = await clearAndReconcile(api, bridge, reference, now, async () => {});
  assert.equal(posts, 1);
  assert.equal(gets, 3);
  assert.equal(result.order.outputIndex, 1);
  assert.equal(result.order.id, result.token);
  assert.equal(result.clearingToken, 'cleared');
  assert.equal(bridge.reconcile({ ...scope, id: result.token, at: now(), outcome: 'SETTLED',
    amountCents: 2000, currency: 'USD' }).reason, 'DUPLICATE');
});

test('la liquidación fuera del ciclo no emite una orden', async t => {
  const bridge = fixture(t);
  await assert.rejects(clearAndReconcile(async () => settled(), bridge, reference,
    () => '2026-03-31T12:00:00Z'), /REVIEW/);
});

for (const [name, change] of Object.entries({
  'otra transacción': tx => tx.token = 'other',
  'otra autorización': tx => tx.events[1].token = 'other',
  'otra tarjeta': tx => tx.card_token = 'other',
  'otro comercio': tx => tx.merchant.acceptor_id = 'other',
  'monto parcial': tx => tx.events[0].amounts.settlement.amount = 1000,
  'moneda ajena': tx => tx.events[0].amounts.merchant.currency = 'EUR',
  'saldo retenido': tx => tx.amounts.hold.amount = 1,
  'abono': tx => tx.events[0].effective_polarity = 'CREDIT',
  'segundo clearing': tx => tx.events.push(tx.events[0]),
  'evento sin token': tx => delete tx.events[0].token,
  'importe acumulado distinto': tx => tx.amounts.settlement.amount = -4000
})) {
  test('no concilia ' + name, () => {
    const tx = settled();
    change(tx);
    assert.throws(() => settledEvent(tx, reference), /[Ss]ettlement/);
  });
}
