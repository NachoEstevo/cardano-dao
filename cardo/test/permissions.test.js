import assert from 'node:assert/strict';
import test from 'node:test';
import {
  authorize, createPermission, permissionAt, renewalWindow, resolveAuthorization, setStatus
} from '../src/permissions.js';

const scope = { cardToken: 'card', merchantId: 'editor' };
const january = '2026-01-31T12:30:00Z';
const february = '2026-02-28T12:30:00Z';
const march = '2026-03-31T12:30:00Z';
const april = '2026-04-30T12:30:00Z';
const create = options => createPermission({
  ...scope, firstPaidAt: january, totalMonths: 3, maxCents: 2000, ...options
});
const attempt = (state, changes) => authorize(state, {
  ...scope, id: 'feb', currency: 'USD', at: february, amountCents: 2000, ...changes
});

test('las reservas comparten los límites UTC del permiso y excluyen el primer pago', () => {
  const state = create();
  assert.throws(() => renewalWindow(state, 1), RangeError);
  assert.throws(() => renewalWindow(state, 4), RangeError);
  const iso = time => new Date(time).toISOString();
  assert.deepEqual(renewalWindow(state, 2), { start: iso(february), end: iso(march) });
  assert.deepEqual(renewalWindow(state, 3), { start: iso(march), end: iso(april) });
});

test('solo este mes incluye el primer pago y no admite otra autorización', () => {
  const state = create({ totalMonths: 1 });
  assert.equal(permissionAt(state, january).remaining, 0);
  assert.equal(attempt(state, { at: january }).reason, 'CYCLE_PAID');
  assert.equal(attempt(state).reason, 'EXPIRED');
});

test('tres meses respetan la hora UTC, el último día de febrero y el ancla de marzo', () => {
  const state = create();
  assert.equal(permissionAt(state, january).remaining, 2);
  assert.equal(permissionAt(state, '2026-01-31T12:29:59.999Z').status, 'NOT_STARTED');
  assert.equal(permissionAt(state, '2026-02-28T12:29:59.999Z').available, false);
  assert.equal(permissionAt(state, february).cycle, 2);
  assert.equal(permissionAt(state, '2026-03-30T12:30:00Z').cycle, 2);
  assert.equal(permissionAt(state, march).cycle, 3);
  assert.equal(permissionAt(state, '2026-04-30T12:29:59.999Z').available, true);
  assert.equal(permissionAt(state, april).status, 'EXPIRED');
  assert.equal(attempt(state, { at: april }).approved, false);
});

test('sin plazo ni precio máximo admite una renovación por ciclo, también en año bisiesto', () => {
  const state = create({ firstPaidAt: '2027-12-31T00:00:00Z', totalMonths: null, maxCents: null });
  assert.equal(permissionAt(state, '2028-02-28T23:59:59Z').cycle, 2);
  assert.equal(permissionAt(state, '2028-02-29T00:00:00Z').cycle, 3);
  const at = '2039-12-31T00:00:00Z';
  const view = permissionAt(state, at);
  assert.equal(view.expiresAt, null);
  assert.equal(view.remaining, null);
  const reserved = attempt(state, { at, amountCents: 30000 });
  assert.equal(reserved.approved, true);
  assert.equal(attempt(reserved.state, { at, id: 'other' }).reason, 'CYCLE_RESERVED');
});

test('no traslada una renovación omitida al mes siguiente', () => {
  const state = create();
  assert.equal(permissionAt(state, march).remaining, 1);
  const held = attempt(state, { id: 'mar', at: march }).state;
  const settled = resolveAuthorization(held, { id: 'mar', outcome: 'SETTLED' });
  assert.equal(permissionAt(settled, march).remaining, 0);
  assert.equal(attempt(settled, { id: 'again', at: march }).reason, 'CYCLE_PAID');
});

test('mismo monto, otro comercio o tarjeta quedan fuera del permiso sin cambiarlo', () => {
  const state = create();
  for (const change of [{ merchantId: 'music' }, { cardToken: 'other' }]) {
    const result = attempt(state, change);
    assert.equal(result.reason, 'OUT_OF_SCOPE');
    assert.equal(result.state, state);
  }
});

test('un centavo de exceso o una moneda diferente no ocupan el cupo', () => {
  const expensive = attempt(create(), { id: 'price', amountCents: 2001 });
  assert.equal(expensive.reason, 'PRICE_LIMIT');
  const foreign = attempt(expensive.state, { id: 'ars', currency: 'ARS' });
  assert.equal(foreign.reason, 'CURRENCY');
  assert.equal(attempt(foreign.state).approved, true);
});

test('dos intentos distintos se serializan sobre el último estado y solo el primero reserva', () => {
  const state = create();
  const first = attempt(state);
  assert.equal(first.approved, true);
  assert.equal(permissionAt(first.state, february).remaining, 2);
  assert.equal(permissionAt(first.state, february).available, false);
  const second = attempt(first.state, { id: 'simultaneous' });
  assert.equal(second.reason, 'CYCLE_RESERVED');
  const paid = resolveAuthorization(second.state, { id: 'feb', outcome: 'SETTLED' });
  assert.equal(permissionAt(paid, february).remaining, 1);
  assert.equal(permissionAt(paid, march).available, true);
  assert.equal(state.attempts.length, 0);
  assert.equal(first.state.attempts[0].outcome, 'RESERVED');
  assert.throws(() => { paid.attempts[0].outcome = 'REVERSED'; }, TypeError);
});

for (const outcome of ['REVERSED', 'EXPIRED']) {
  test(outcome + ' libera la reserva, un duplicado no afecta el nuevo intento', () => {
    const held = attempt(create()).state;
    const released = resolveAuthorization(held, { id: 'feb', outcome });
    assert.equal(permissionAt(released, february).available, true);
    assert.equal(attempt(released).state, released);
    const retry = attempt(released, { id: 'retry' });
    assert.equal(retry.approved, true);
    assert.equal(resolveAuthorization(retry.state, { id: 'feb', outcome }), retry.state);
    assert.equal(permissionAt(retry.state, february).reserved, true);
    assert.throws(() => resolveAuthorization(retry.state, { id: 'feb', outcome: 'SETTLED' }));
  });
}

test('las decisiones se reproducen y el mismo ID con importe o fecha distintos es un conflicto', () => {
  const held = attempt(create()).state;
  const settled = resolveAuthorization(held, { id: 'feb', outcome: 'SETTLED' });
  assert.equal(resolveAuthorization(settled, { id: 'feb', outcome: 'SETTLED' }), settled);
  assert.equal(attempt(settled, { at: '2026-02-28T12:30:00.000Z' }).state, settled);
  assert.throws(() => attempt(settled, { amountCents: 1900 }));
  assert.throws(() => attempt(settled, { at: march }));
  assert.throws(() => resolveAuthorization(settled, { id: 'feb', outcome: 'REVERSED' }));
});

test('eventos fuera de orden no reabren meses y la liquidación tardía afecta el ciclo original', () => {
  const first = attempt(create()).state;
  const second = attempt(first, { at: march, id: 'mar' }).state;
  const old = attempt(second, { id: 'old' });
  assert.equal(old.reason, 'OUT_OF_ORDER');
  const expired = attempt(old.state, { at: april, id: 'apr' });
  const late = resolveAuthorization(expired.state, { id: 'feb', outcome: 'SETTLED' });
  assert.equal(late.attempts[1].outcome, 'RESERVED');
  assert.equal(permissionAt(late, april).remaining, 0);
  assert.throws(() => resolveAuthorization(late, { id: 'old', outcome: 'SETTLED' }));
  assert.throws(() => resolveAuthorization(late, { id: 'unknown', outcome: 'SETTLED' }));
});

test('suspender no extiende el calendario y revocar es irreversible', () => {
  const paused = setStatus(create(), 'SUSPENDED');
  const denied = attempt(paused);
  assert.equal(denied.reason, 'SUSPENDED');
  const resumed = setStatus(denied.state, 'ACTIVE');
  assert.equal(attempt(resumed).reason, 'SUSPENDED');
  assert.equal(attempt(resumed, { id: 'new' }).approved, true);
  assert.equal(permissionAt(resumed, april).status, 'EXPIRED');
  const revoked = setStatus(resumed, 'REVOKED');
  assert.equal(attempt(revoked, { id: 'new' }).reason, 'REVOKED');
  assert.equal(permissionAt(revoked, march).remaining, 0);
  assert.throws(() => setStatus(revoked, 'ACTIVE'));
});

test('fechas imposibles, importes inválidos y plazos ambiguos se rechazan explícitamente', () => {
  for (const firstPaidAt of ['2026-02-30T00:00:00Z', '2026-01-31', '2026-01-31T00:00:00'])
    assert.throws(() => create({ firstPaidAt }));
  for (const value of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '3', NaN]) {
    assert.throws(() => create({ totalMonths: value }));
    assert.throws(() => create({ maxCents: value }));
    assert.throws(() => attempt(create(), { amountCents: value }));
  }
  assert.throws(() => create({ totalMonths: undefined }));
  assert.throws(() => attempt(create(), { id: '' }));
});
