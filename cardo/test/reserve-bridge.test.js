import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPermissionStore } from '../src/permission-store.js';
import { createReserveBridge } from '../src/reserve-bridge.js';

const scope = { cardToken: 'card', merchantId: 'editor' };
const feb = '2026-02-28T12:00:00Z';
const mar = '2026-03-31T12:00:00Z';
const reserve = { ...scope, txHash: 'a'.repeat(64), outputIndex: 0, mandate: 'b'.repeat(64),
  cycle: 2, amountCents: 2000, lovelace: 3000000n };
const request = { ...scope, id: 'auth', amountCents: 2000, currency: 'USD', at: feb };
const settlement = { ...request, outcome: 'SETTLED' };

function setup(t) {
  const store = openPermissionStore();
  t.after(() => store.close());
  store.create({ ...scope, firstPaidAt: '2026-01-31T12:00:00Z', totalMonths: 3, maxCents: 2000 });
  const bridge = createReserveBridge(store);
  return { store, bridge };
}

test('una reserva previamente confirmada da una sola orden tras la liquidación íntegra', t => {
  const { bridge } = setup(t);
  assert.equal(bridge.authorize(request).reason, 'NO_RESERVE');
  assert.deepEqual(bridge.confirm(reserve), reserve);
  assert.equal(bridge.authorize(request).reason, 'NO_RESERVE');
  assert.equal(bridge.authorize({ ...request, id: 'lower', amountCents: 1900 }).reason, 'QUOTE_MISMATCH');
  assert.equal(bridge.authorize({ ...request, id: 'higher', amountCents: 2001 }).reason, 'PRICE_LIMIT');
  const charge = { ...request, id: 'paid' };
  assert.equal(bridge.authorize(charge).approved, true);
  assert.equal(bridge.authorize(charge).approved, true);
  assert.equal(bridge.authorize({ ...request, id: 'again' }).reason, 'CYCLE_RESERVED');
  assert.throws(() => bridge.authorize({ ...charge, amountCents: 1999 }));
  const event = { ...settlement, id: 'paid' };
  assert.deepEqual(bridge.reconcile(event), { reason: 'COLLECT', order: { ...reserve, id: 'paid' } });
  assert.deepEqual(bridge.reconcile(event), { reason: 'DUPLICATE', order: null });
  assert.equal(bridge.authorize({ ...request, id: 'again2' }).reason, 'CYCLE_PAID');
});

test('no se puede duplicar una salida, sustituir el ciclo ni reasignar el mandato', t => {
  const { bridge, store } = setup(t);
  store.create({ ...scope, merchantId: 'music', firstPaidAt: '2026-01-31T12:00:00Z', totalMonths: null });
  bridge.confirm(reserve);
  assert.deepEqual(bridge.confirm({ ...reserve }), reserve);
  for (const change of [
    { cycle: 3 }, { outputIndex: 1 }, { lovelace: 3000001n },
    { merchantId: 'music', outputIndex: 2 }, { merchantId: 'music', mandate: 'd'.repeat(64) },
    { cycle: 1 }, { cycle: 4 }, { txHash: 'bad' }, { amountCents: 2001 }
  ]) assert.throws(() => bridge.confirm({ ...reserve, ...change }));
});

test('un reembolso de la reserva confirmado por el índice impide autorizar y liquidar', t => {
  const { bridge } = setup(t);
  bridge.confirm(reserve);
  bridge.authorize(request);
  bridge.invalidate(reserve.txHash, reserve.outputIndex);
  assert.deepEqual(bridge.reconcile(settlement), { reason: 'REVIEW', order: null });
  const next = { ...reserve, cycle: 3, outputIndex: 1 };
  bridge.confirm(next);
  bridge.invalidate(next.txHash, next.outputIndex);
  bridge.confirm(next);
  assert.equal(bridge.authorize({ ...request, id: 'mar', at: mar }).reason, 'NO_RESERVE');
});

test('los eventos sin correspondencia o ajustes parciales no emiten órdenes', t => {
  const { bridge } = setup(t);
  bridge.confirm(reserve);
  bridge.authorize(request);
  for (const change of [
    { id: 'not-mine' }, { merchantId: 'music' }, { cardToken: 'other' },
    { amountCents: 1999 }, { currency: 'ARS' }, { at: '2026-02-28T11:59:59Z' }, { outcome: 'UNKNOWN' }
  ]) assert.equal(bridge.reconcile({ ...settlement, ...change }).order, null);
  assert.equal(bridge.get(scope.cardToken, scope.merchantId).attempts[0].outcome, 'RESERVED');
});

for (const outcome of ['REVERSED', 'EXPIRED']) {
  test(outcome + ' libera la reserva sin orden y descarta una liquidación contradictoria', t => {
    const { bridge } = setup(t);
    bridge.confirm(reserve);
    bridge.authorize(request);
    assert.deepEqual(bridge.reconcile({ ...settlement, outcome }), { reason: outcome, order: null });
    assert.equal(bridge.reconcile(settlement).order, null);
    assert.equal(bridge.authorize({ ...request, id: 'retry' }).approved, true);
  });
}

test('una liquidación tardía no consume la reserva del mes siguiente', t => {
  const { bridge } = setup(t);
  bridge.confirm(reserve);
  bridge.confirm({ ...reserve, cycle: 3, outputIndex: 1 });
  bridge.authorize(request);
  assert.deepEqual(bridge.reconcile({ ...settlement, at: mar }), { reason: 'REVIEW', order: null });
  const next = { ...request, id: 'second', at: mar };
  assert.equal(bridge.authorize(next).approved, true);
  assert.equal(bridge.reconcile({ ...next, outcome: 'SETTLED' }).order.outputIndex, 1);
});

test('una nueva instancia sin la vinculación histórica no reutiliza aprobaciones', t => {
  const { store, bridge } = setup(t);
  bridge.confirm(reserve);
  bridge.authorize(request);
  const restarted = createReserveBridge(store);
  restarted.confirm({ ...reserve, outputIndex: 2 });
  assert.throws(() => restarted.authorize(request));
  assert.equal(restarted.reconcile(settlement).order, null);
});

const start = Date.parse(feb);
const authEnd = Date.parse(mar);
const deadline = authEnd + 86_400_000;
const iso = ms => new Date(ms).toISOString();
const committed = changes => ({
  ...reserve, commitment: { start, authEnd, deadline, checkedAt: start, depth: 3, ...changes }
});

test('V2 exige una ventana válida y tres bloques sin degradación silenciosa a V1', t => {
  const { bridge } = setup(t);
  assert.throws(() => bridge.confirm({ ...reserve, commitment: null }));
  for (const change of [
    { start: authEnd }, { authEnd: start }, { deadline: authEnd }, { checkedAt: start - 1 },
    { depth: 2 }, { depth: 3.5 }, { start: String(start) }, { authEnd: undefined },
    { checkedAt: Infinity }, { deadline: Number.MAX_SAFE_INTEGER + 1 }
  ]) assert.throws(() => bridge.confirm(committed(change)));
  bridge.confirm(committed());
  assert.throws(() => bridge.confirm(reserve));
  assert.throws(() => bridge.confirm(committed({ deadline: deadline + 10 })));
  assert.throws(() => bridge.confirm(committed({ start: start - 1 })));
  assert.throws(() => bridge.confirm(committed({ authEnd: authEnd + 1 })));
  assert.equal(bridge.authorize(request).approved, true);
});

test('V2 deniega observaciones futuras o de más de 120 s y permite actualizar sin alterar el plan', t => {
  const { bridge } = setup(t);
  const terms = committed({ checkedAt: start + 1 });
  bridge.confirm(terms);
  terms.commitment.checkedAt = start;
  assert.equal(bridge.authorize(request).reason, 'NO_RESERVE');
  const stale = { ...request, at: iso(start + 120_002), id: 'stale' };
  assert.equal(bridge.authorize(stale).reason, 'NO_RESERVE');
  assert.equal(bridge.get(scope.cardToken, scope.merchantId).attempts.length, 0);
  bridge.confirm(committed({ checkedAt: start + 2, depth: 5 }));
  assert.throws(() => bridge.confirm(committed({ checkedAt: start + 1 })));
  assert.equal(bridge.authorize(stale).reason, 'NO_RESERVE');
  assert.equal(bridge.authorize({ ...stale, id: 'fresh' }).approved, true);
});

test('el cierre de autorizaciones es exclusivo incluso dentro del mismo ciclo', t => {
  const { bridge } = setup(t);
  bridge.confirm(committed({ authEnd: start + 2000 }));
  assert.equal(bridge.authorize({ ...request, at: iso(start + 2000) }).reason, 'NO_RESERVE');
});

for (const outcome of ['REVERSED', 'EXPIRED']) {
  test('V2 no reutiliza la reserva tras ' + outcome + ' aunque el índice la refresque', t => {
    const { bridge, store } = setup(t);
    bridge.confirm(committed());
    assert.equal(bridge.authorize(request).approved, true);
    const event = { ...settlement, outcome };
    assert.deepEqual(bridge.reconcile(event), { reason: outcome, order: null });
    assert.equal(bridge.reconcile(event).reason, 'DUPLICATE');
    assert.equal(bridge.reconcile(settlement).order, null);
    bridge.confirm(committed({ checkedAt: start + 1000 }));
    assert.equal(bridge.authorize({ ...request, id: 'retry', at: iso(start + 1001) }).reason, 'NO_RESERVE');
    const restarted = createReserveBridge(store);
    restarted.confirm(committed({ checkedAt: start + 1000 }));
    assert.equal(restarted.authorize({ ...request, id: 'fresh', at: iso(start + 1002) }).reason, 'NO_RESERVE');
  });
}

test('una actualización no resucita una salida invalidada ni desacopla la aprobación', t => {
  const { bridge } = setup(t);
  bridge.confirm(committed());
  bridge.authorize(request);
  bridge.confirm(committed({ checkedAt: start + 1000 }));
  bridge.invalidate(reserve.txHash, reserve.outputIndex);
  bridge.confirm(committed({ checkedAt: start + 2000 }));
  assert.equal(bridge.reconcile({ ...settlement, at: iso(start + 3000) }).reason, 'REVIEW');
});

test('se liquida el compromiso original hasta el último ms aun tras revocar e iniciar otro ciclo', t => {
  const { bridge, store } = setup(t);
  const original = committed();
  bridge.confirm(original);
  bridge.authorize(request);
  bridge.confirm(committed({ checkedAt: start + 1000, depth: 5 }));
  store.setStatus(scope.cardToken, scope.merchantId, 'REVOKED');
  assert.equal(bridge.authorize({ ...request, id: 'other', at: mar }).reason, 'REVOKED');
  const event = { ...settlement, at: iso(deadline - 1) };
  assert.deepEqual(bridge.reconcile(event), { reason: 'COLLECT', order: { ...original, id: request.id } });
  assert.equal(bridge.reconcile(event).reason, 'DUPLICATE');
});

test('al llegar al deadline de V2 el cargo queda para revisión sin tocar el ciclo siguiente', t => {
  const { bridge } = setup(t);
  bridge.confirm(committed());
  bridge.confirm({ ...reserve, cycle: 3, outputIndex: 1 });
  bridge.authorize(request);
  const next = { ...request, at: mar, id: 'mar' };
  assert.equal(bridge.authorize(next).approved, true);
  assert.deepEqual(bridge.reconcile({ ...settlement, at: iso(deadline) }), { reason: 'REVIEW', order: null });
  assert.equal(bridge.reconcile({ ...next, outcome: 'SETTLED' }).order.outputIndex, 1);
});
