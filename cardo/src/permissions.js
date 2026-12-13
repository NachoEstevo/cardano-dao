function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value))
    throw new TypeError('A UTC timestamp in ISO format is required');
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== value.slice(0, 19))
    throw new RangeError('Invalid date');
  return date.toISOString();
}

function positive(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError('A positive integer is required');
}

function identifier(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim() !== value)
    throw new TypeError('Invalid identifier');
}

// Each anniversary uses the original day. Jan 31 → Feb 28 → Mar 31.
function anniversary(start, months) {
  const date = new Date(start);
  date.setUTCMonth(start.getUTCMonth() + months + 1, 0);
  date.setUTCDate(Math.min(start.getUTCDate(), date.getUTCDate()));
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() > 9999)
    throw new RangeError('Term outside the supported calendar');
  return date.toISOString();
}

// Only create a permission once the first payment has settled.
export function createPermission({ cardToken, merchantId, firstPaidAt, totalMonths, maxCents = null }) {
  identifier(cardToken);
  identifier(merchantId);
  if (maxCents !== null) positive(maxCents);
  if (totalMonths !== null) positive(totalMonths);
  const start = timestamp(firstPaidAt);
  const expiresAt = totalMonths === null ? null : anniversary(new Date(start), totalMonths);
  return Object.freeze({
    cardToken, merchantId, firstPaidAt: start, totalMonths, maxCents, expiresAt,
    status: 'ACTIVE', attempts: Object.freeze([])
  });
}

// A finite plan includes the initial, already settled month. Never reserve that cycle.
export function renewalWindow(state, cycle) {
  positive(cycle);
  if (cycle < 2 || (state.totalMonths !== null && cycle > state.totalMonths))
    throw new RangeError('Cycle outside the permission');
  const start = new Date(state.firstPaidAt);
  return { start: anniversary(start, cycle - 1), end: anniversary(start, cycle) };
}

export function setStatus(state, status) {
  if (!['ACTIVE', 'SUSPENDED', 'REVOKED'].includes(status)) throw new Error('Invalid state');
  if (state.status === status) return state;
  if (state.status === 'REVOKED') throw new Error('Permiso revocado');
  return Object.freeze({ ...state, status });
}

export function permissionAt(state, at) {
  const now = timestamp(at);
  const start = new Date(state.firstPaidAt);
  const date = new Date(now);
  const months = (date.getUTCFullYear() - start.getUTCFullYear()) * 12 +
    date.getUTCMonth() - start.getUTCMonth();
  const cycle = now < state.firstPaidAt ? 0 : months + Number(now >= anniversary(start, months));
  const { expiresAt, totalMonths } = state;
  let status = state.status;
  if (status !== 'REVOKED') {
    if (expiresAt && now >= expiresAt) status = 'EXPIRED';
    else if (!cycle) status = 'NOT_STARTED';
  }

  const occupied = state.attempts.find(a => a.cycle === cycle &&
    (a.outcome === 'SETTLED' || a.outcome === 'RESERVED'));
  const paid = cycle === 1 || occupied?.outcome === 'SETTLED';
  const reserved = occupied?.outcome === 'RESERVED';
  const outOfOrder = state.attempts.some(a => a.at > now);
  const available = status === 'ACTIVE' && !paid && !reserved && !outOfOrder;
  let remaining = null;
  if (status === 'REVOKED' || status === 'EXPIRED') remaining = 0;
  else if (totalMonths !== null) remaining = totalMonths - Math.max(1, cycle - 1 + Number(paid));
  return { status, cycle, remaining, expiresAt, available, reserved, outOfOrder };
}

// Persist the returned snapshot atomically with the decision, serialized per permission.
export function authorize(state, { id, cardToken, merchantId, at, amountCents, currency }) {
  identifier(id);
  identifier(cardToken);
  identifier(merchantId);
  positive(amountCents);
  identifier(currency);
  const time = timestamp(at);
  if (cardToken !== state.cardToken || merchantId !== state.merchantId)
    return { state, approved: false, reason: 'OUT_OF_SCOPE' };
  const previous = state.attempts.find(a => a.id === id);
  if (previous) {
    if (previous.at !== time || previous.amountCents !== amountCents || previous.currency !== currency)
      throw new Error('This identifier was already used with different data');
    return { state, approved: previous.reason === 'APPROVED', reason: previous.reason };
  }

  const { cycle, status, available, reserved, outOfOrder } = permissionAt(state, time);
  let reason = 'APPROVED';
  if (outOfOrder) reason = 'OUT_OF_ORDER';
  else if (status !== 'ACTIVE') reason = status;
  else if (currency !== 'USD') reason = 'CURRENCY';
  else if (state.maxCents !== null && amountCents > state.maxCents) reason = 'PRICE_LIMIT';
  else if (!available) reason = reserved ? 'CYCLE_RESERVED' : 'CYCLE_PAID';

  const approved = reason === 'APPROVED';
  const entry = Object.freeze({
    id, at: time, cycle, amountCents, currency, reason, outcome: approved ? 'RESERVED' : 'DECLINED'
  });
  const attempts = Object.freeze([...state.attempts, entry]);
  return { state: Object.freeze({ ...state, attempts }), approved, reason };
}

// A late settlement belongs to its original authorization, including after expiry.
export function resolveAuthorization(state, { id, outcome }) {
  if (!['SETTLED', 'REVERSED', 'EXPIRED'].includes(outcome)) throw new Error('Invalid result');
  const entry = state.attempts.find(a => a.id === id);
  if (!entry) throw new Error('Unknown authorization');
  if (entry.outcome === outcome) return state;
  if (entry.outcome !== 'RESERVED') throw new Error('Authorization is not pending');
  const attempts = state.attempts.map(a => a === entry ? Object.freeze({ ...entry, outcome }) : a);
  return Object.freeze({ ...state, attempts: Object.freeze(attempts) });
}
