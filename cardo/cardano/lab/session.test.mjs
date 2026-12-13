import assert from 'node:assert/strict';
import test from 'node:test';
import { createSession } from './session.js';

const txHash = /^[0-9a-f]{64}$/;
const statuses = snapshot => snapshot.cycles.map(cycle => cycle.status);

test('una firma fondea dos ciclos, se cancela el futuro y se cobra el vigente', async () => {
  const session = await createSession();
  assert.deepEqual(session.snapshot(), {
    stage: 'ready',
    price: 3_000_000,
    offerPrice: 3_000_000,
    cycles: [
      { index: 1, status: 'available', amount: 3_000_000 },
      { index: 2, status: 'available', amount: 3_000_000 }
    ],
    events: [],
    actions: ['fund']
  });

  const funded = await session.act('fund');
  assert.equal(funded.stage, 'funded');
  assert.deepEqual(statuses(funded), ['available', 'future']);
  assert.deepEqual(funded.events.map(event => event.kind), ['published', 'funded']);
  assert.match(funded.events[1].hash, txHash);

  const cancelled = await session.act('cancel');
  assert.deepEqual(statuses(cancelled), ['available', 'cancelled']);
  assert.equal(cancelled.events.at(-1).kind, 'cancelled');
  assert.match(cancelled.events.at(-1).hash, txHash);

  const paid = await session.act('collect');
  assert.equal(paid.stage, 'finished');
  assert.deepEqual(statuses(paid), ['paid', 'cancelled']);
  assert.equal(paid.events.at(-1).kind, 'paid');
  assert.match(paid.events.at(-1).hash, txHash);
  assert.deepEqual(paid.actions, []);
});

test('el intento de desviar un cobro no consume la reserva vigente', async () => {
  const session = await createSession();
  const funded = await session.act('fund');
  const redirected = await session.act('redirect');

  assert.deepEqual(redirected.cycles, funded.cycles);
  assert.deepEqual(redirected.actions, funded.actions);
  assert.deepEqual(redirected.events.at(-1), {
    kind: 'rejected',
    reason: 'The payment must go to the merchant address authorized in the reserve.'
  });

  const paid = await session.act('collect');
  assert.deepEqual(statuses(paid), ['paid', 'future']);
  assert.match(paid.events.at(-1).hash, txHash);
});

test('la tarifa aplicada bloquea el siguiente cobro y permite recuperar la reserva al vencer', async () => {
  const session = await createSession();
  await session.act('fund');
  await session.act('collect');

  const raised = await session.act('raise');
  assert.equal(raised.price, 3_000_000);
  assert.equal(raised.offerPrice, 3_000_001);
  assert.deepEqual(raised.cycles, [
    { index: 1, status: 'paid', amount: 3_000_000 },
    { index: 2, status: 'future', amount: 3_000_000 }
  ]);
  const [proposal, application] = raised.events.slice(-2);
  assert.equal(proposal.kind, 'price-proposed');
  assert.equal(application.kind, 'price-raised');
  assert.match(proposal.hash, txHash);
  assert.match(application.hash, txHash);
  assert.notEqual(proposal.hash, application.hash);

  const advanced = await session.act('advance');
  assert.deepEqual(statuses(advanced), ['paid', 'locked']);
  assert.ok(advanced.actions.includes('collect'));
  assert.ok(!advanced.actions.includes('refund'));
  const rejected = await session.act('collect');
  assert.deepEqual(rejected.cycles, advanced.cycles);
  assert.deepEqual(rejected.events.at(-1), {
    kind: 'rejected',
    reason: 'The current price differs from the amount authorized for this cycle.'
  });

  const expired = await session.act('advance');
  assert.deepEqual(statuses(expired), ['paid', 'expired']);
  assert.deepEqual(expired.actions, ['refund']);
  const refunded = await session.act('refund');
  assert.equal(refunded.stage, 'finished');
  assert.deepEqual(statuses(refunded), ['paid', 'refunded']);
  assert.equal(refunded.events.at(-1).kind, 'refunded');
  assert.match(refunded.events.at(-1).hash, txHash);
});

test('una solicitud duplicada no vuelve a fondear y las acciones inválidas no cambian el estado', async () => {
  const [session, other] = await Promise.all([createSession(), createSession()]);
  const ready = session.snapshot();
  await assert.rejects(session.act('collect'), RangeError);
  await assert.rejects(session.act('unknown'), RangeError);
  assert.deepEqual(session.snapshot(), ready);

  const first = session.act('fund');
  const retry = assert.rejects(session.act('fund'), RangeError);
  const next = session.act('cancel');
  await Promise.all([first, retry, next]);
  assert.deepEqual(session.snapshot().events.map(event => event.kind), ['published', 'funded', 'cancelled']);
  assert.deepEqual(other.snapshot(), ready);
});
