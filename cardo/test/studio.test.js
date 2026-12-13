import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';

function buy(studio, totalMonths, maxCents = 2000) {
  studio.act({ type: 'checkout', id: 'cursor' });
  return studio.act({ type: 'configure', id: 'cursor', totalMonths, maxCents });
}

const advance = { type: 'advance' };
const topup = { type: 'topup', amountCents: 10000 };
const cursor = view => view.subscriptions.find(item => item.id === 'cursor');
const latest = (view, id) => view.events.find(e => e.merchantId === id);

test('el checkout debita una vez y detecta el precio del comercio, sin confiar en campos de pantalla', () => {
  const studio = createStudio();
  const initial = studio.snapshot();
  assert.equal(initial.date, '2026-12-03');
  assert.equal(initial.balanceCents, 26400);
  assert.equal(initial.spentCents, 3600);
  assert.deepEqual(initial.offers.map(offer => offer.id), ['cursor', 'linear', 'dropbox']);
  assert.throws(() => studio.act({ type: 'checkout', id: 'unknown' }));
  const action = { type: 'checkout', id: 'cursor', priceCents: 1, totalMonths: 3 };
  const pending = studio.act(action);
  assert.equal(pending.balanceCents, 24400);
  assert.equal(pending.spentCents, 5600);
  assert.equal(pending.offers.length, 2);
  assert.deepEqual(cursor(pending), {
    id: 'cursor', name: 'Cursor', priceCents: 2000, maxCents: null, totalMonths: null,
    remaining: null, status: 'PENDING', nextDate: null
  });
  assert.equal(pending.events[0].reason, 'SETTLED');
  assert.throws(() => studio.act(action));
  assert.throws(() => studio.act(advance));
  assert.throws(() => studio.act({ type: 'configure', id: 'cursor', totalMonths: 2, maxCents: 1 }));
  assert.throws(() => studio.act({ type: 'configure', id: 'cursor', totalMonths: 3, maxCents: 0 }));
  assert.deepEqual(studio.snapshot(), pending);
});

test('tres meses incluyen la compra inicial, dos renovaciones y el primer rechazo al vencer', () => {
  const studio = createStudio();
  const initial = buy(studio, 3);
  assert.equal(cursor(initial).remaining, 2);
  assert.equal(cursor(initial).nextDate, '2027-01-03');
  const january = studio.act(advance);
  assert.equal(cursor(january).remaining, 1);
  assert.equal(january.spentCents, 5600);
  const february = studio.act(advance);
  assert.equal(cursor(february).remaining, 0);
  assert.equal(cursor(february).status, 'ACTIVE');
  const march = studio.act(advance);
  assert.equal(march.date, '2027-03-03');
  assert.equal(march.balanceCents, 9600);
  assert.equal(march.spentCents, 3600);
  assert.equal(march.blockedCents, 2000);
  assert.equal(cursor(march).status, 'EXPIRED');
  assert.equal(cursor(march).nextDate, null);
  assert.equal(latest(march, 'cursor').reason, 'EXPIRED');
  assert.equal(latest(march, 'spotify').reason, 'SETTLED');
  assert.throws(() => studio.act({ type: 'resume', id: 'cursor' }));
  const april = studio.act(advance);
  assert.equal(april.blockedCents, 2000);
  assert.equal(latest(april, 'cursor').date, march.date);
});

test('el plazo empieza el día de la compra, aunque el reloj ya avanzó', () => {
  const studio = createStudio();
  studio.act(advance);
  assert.equal(cursor(buy(studio, 1)).remaining, 0);
  const next = studio.act(advance);
  assert.equal(latest(next, 'cursor').date, '2027-02-03');
  assert.equal(latest(next, 'cursor').reason, 'EXPIRED');
});

test('la pausa y el límite de precio afectan únicamente al comercio seleccionado', () => {
  const studio = createStudio();
  buy(studio, null);
  studio.act({ type: 'price', id: 'cursor', priceCents: 2001 });
  studio.act({ type: 'pause', id: 'spotify' });
  const paused = studio.act(advance);
  assert.equal(latest(paused, 'cursor').reason, 'PRICE_LIMIT');
  assert.equal(latest(paused, 'spotify').reason, 'SUSPENDED');
  assert.equal(paused.blockedCents, 2801);
  assert.equal(paused.spentCents, 2800);
  assert.equal(cursor(paused).maxCents, 2000);
  studio.act({ type: 'price', id: 'cursor', priceCents: 2000 });
  studio.act({ type: 'resume', id: 'spotify' });
  const resumed = studio.act(advance);
  assert.equal(resumed.spentCents, 5600);
  assert.equal(resumed.blockedCents, 2801);
  assert.equal(cursor(resumed).remaining, null);
  assert.equal(latest(resumed, 'cursor').reason, 'SETTLED');
});

test('una recarga ficticia permite seguir después de un rechazo por falta de fondos', () => {
  const studio = createStudio();
  buy(studio, null, null);
  studio.act({ type: 'price', id: 'cursor', priceCents: 25000 });
  const insufficient = studio.act(advance);
  assert.equal(latest(insufficient, 'cursor').reason, 'INSUFFICIENT_FUNDS');
  assert.equal(insufficient.balanceCents, 20800);
  assert.equal(insufficient.blockedCents, 0);
  assert.throws(() => studio.act({ ...topup, amountCents: -1 }));
  const funded = studio.act(topup);
  assert.equal(funded.balanceCents, 30800);
  assert.equal(funded.spentCents, 3600);
  const next = studio.act(advance);
  assert.equal(next.balanceCents, 2200);
  assert.equal(latest(next, 'cursor').reason, 'SETTLED');
});

test('un checkout sin saldo no genera un permiso fantasma y admite un intento posterior', () => {
  const studio = createStudio();
  for (let i = 0; i < 7; i++) studio.act(advance);
  const declined = studio.act({ type: 'checkout', id: 'cursor' });
  assert.equal(declined.balanceCents, 1200);
  assert.equal(cursor(declined), undefined);
  assert.equal(declined.offers.length, 3);
  assert.equal(declined.events[0].reason, 'INSUFFICIENT_FUNDS');
  studio.act(topup);
  assert.equal(cursor(buy(studio, 6)).remaining, 5);
});

test('las vistas se pueden modificar sin contaminar la demo, otras sesiones ni el reinicio', () => {
  const studio = createStudio();
  const initial = studio.snapshot();
  const copy = studio.snapshot();
  copy.offers[0].priceCents = 0;
  copy.events[0].amountCents = -100;
  copy.subscriptions[0].status = 'EXPIRED';
  assert.deepEqual(studio.snapshot(), initial);
  buy(studio, 3);
  assert.deepEqual(createStudio().snapshot(), initial);
  assert.deepEqual(studio.act({ type: 'reset' }), initial);
  studio.close();
  assert.throws(() => studio.act(advance));
  assert.throws(() => studio.snapshot());
});
