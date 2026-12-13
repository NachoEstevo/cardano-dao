import { authorize as preview, permissionAt } from './permissions.js';

const hash = /^[0-9a-f]{64}$/;
const cycleKey = (card, merchant, cycle) => JSON.stringify([card, merchant, cycle]);
const noOrder = reason => ({ reason, order: null });
const refOf = ({ txHash, outputIndex }) => txHash + '#' + outputIndex;

function snapshot(value) {
  if (value === undefined) return undefined; // Legacy reserves are not precommitted.
  const { start, authEnd, deadline, checkedAt, depth } = value ?? {};
  if (![start, authEnd, deadline, checkedAt, depth].every(Number.isSafeInteger) ||
      start >= authEnd || authEnd >= deadline || checkedAt < start || depth < 3)
    throw new Error('Invalid commitment confirmation');
  return Object.freeze({ start, authEnd, deadline, checkedAt, depth });
}

function covers(commitment, at) {
  if (!commitment) return true;
  const { checkedAt, authEnd } = commitment;
  return checkedAt <= at && at < authEnd && at - checkedAt <= 120_000;
}

// Single-process rehearsal. A trusted indexer must first check script, datum,
// owner/operator, cycle bounds, depth, unspent value and the signed plan.
// No chain query, transaction signing or USD conversion in the ASA path.
export function createReserveBridge(store) {
  const cycles = new Map();
  const outputs = new Set();
  const mandates = new Map();
  const decisions = new Map();
  const invalidated = new Set();

  function confirm({ cardToken, merchantId, cycle, txHash, outputIndex, mandate, amountCents, lovelace, commitment }) {
    const permission = store.get(cardToken, merchantId);
    if (!permission || permission.status === 'REVOKED' ||
        !Number.isSafeInteger(cycle) || cycle < 2 || cycle > (permission.totalMonths ?? Infinity) ||
        typeof txHash !== 'string' || !hash.test(txHash) || typeof mandate !== 'string' || !hash.test(mandate) ||
        !Number.isSafeInteger(outputIndex) || outputIndex < 0 ||
        !Number.isSafeInteger(amountCents) || amountCents < 1 || amountCents > (permission.maxCents ?? Infinity) ||
        typeof lovelace !== 'bigint' || lovelace < 1n)
      throw new Error('Reserve incompatible with this permission');

    const scope = JSON.stringify([cardToken, merchantId]);
    const key = cycleKey(cardToken, merchantId, cycle);
    const ref = txHash + '#' + outputIndex;
    const registered = cycles.get(key);
    const next = snapshot(commitment);
    if (registered && registered.txHash === txHash && registered.outputIndex === outputIndex &&
        registered.mandate === mandate && registered.amountCents === amountCents &&
        registered.lovelace === lovelace) {
      const previous = registered.commitment;
      if (!previous && !next) return registered;
      if (!previous || !next || previous.start !== next.start || previous.authEnd !== next.authEnd ||
          previous.deadline !== next.deadline || next.checkedAt < previous.checkedAt)
        throw new Error('Commitment changed or update is stale');
      const refreshed = Object.freeze({ ...registered, commitment: next });
      cycles.set(key, refreshed);
      return refreshed;
    }
    if (registered || outputs.has(ref) || (mandates.has(mandate) && mandates.get(mandate) !== scope))
      throw new Error('Cycle, output or mandate already linked');

    const reserve = Object.freeze({ cardToken, merchantId, cycle, txHash, outputIndex, mandate, amountCents,
      lovelace, ...(next && { commitment: next }) });
    cycles.set(key, reserve);
    outputs.add(ref);
    mandates.set(mandate, scope);
    return reserve;
  }

  function invalidate(txHash, outputIndex) {
    const ref = txHash + '#' + outputIndex;
    if (!outputs.has(ref)) throw new Error('Salida desconocida');
    invalidated.add(ref);
  }

  function authorize(request) {
    const { cardToken, merchantId, id, amountCents, currency, at } = request;
    const state = store.get(cardToken, merchantId);
    if (!state) throw new Error('Permission not found');
    const prior = decisions.get(id);
    if (prior) {
      if (prior.cardToken !== cardToken || prior.merchantId !== merchantId || prior.amountCents !== amountCents ||
          prior.currency !== currency || prior.at !== at) throw new Error('Intento contradictorio');
      return { state, approved: prior.approved, reason: prior.reason };
    }
    // Do not associate a historical approval with a newly attached output.
    if (state.attempts.some(a => a.id === id)) throw new Error('Original authorization link missing');
    const view = permissionAt(state, at);
    const reserve = cycles.get(cycleKey(cardToken, merchantId, view.cycle));
    // V2 is single-use even if a reversal frees the permission's ordinary
    // monthly slot. Read its history so a bridge restart cannot reopen it.
    const released = reserve?.commitment && state.attempts.some(a => a.cycle === view.cycle &&
      (a.outcome === 'REVERSED' || a.outcome === 'EXPIRED'));
    const covered = reserve && !released && !invalidated.has(refOf(reserve)) &&
      covers(reserve.commitment, Date.parse(at));
    let result;
    if (!covered || amountCents !== reserve.amountCents) {
      const eligibility = preview(state, request);
      // Don't call store.authorize without coverage, even if a concurrent
      // reversal frees a previously unavailable slot after the preview.
      const reason = !eligibility.approved ? eligibility.reason : covered ? 'QUOTE_MISMATCH' : 'NO_RESERVE';
      result = { state, approved: false, reason };
    } else result = store.authorize(request);
    decisions.set(id, { cardToken, merchantId, amountCents, currency, at, reserve,
      approved: result.approved, reason: result.reason });
    return result;
  }

  // Only accept normalized events from an authenticated clearing source.
  // 'at' is trusted processing time, not the potentially backdated posting date.
  function reconcile({ cardToken, merchantId, id, outcome, amountCents, currency, at }) {
    const decision = decisions.get(id);
    if (!decision?.approved || decision.cardToken !== cardToken || decision.merchantId !== merchantId)
      return noOrder('UNMATCHED');
    if (amountCents !== decision.amountCents || currency !== decision.currency ||
        !['SETTLED', 'REVERSED', 'EXPIRED'].includes(outcome)) return noOrder('REVIEW');
    const state = store.get(cardToken, merchantId);
    const entry = state.attempts.find(a => a.id === id);
    if (entry?.outcome === outcome) return noOrder('DUPLICATE');
    if (entry?.outcome !== 'RESERVED') return noOrder('REVIEW');
    const view = permissionAt(state, at);
    if (Date.parse(at) < Date.parse(entry.at)) return noOrder('REVIEW');
    store.resolve(cardToken, merchantId, { id, outcome });
    const { reserve } = decision;
    if (outcome !== 'SETTLED') return noOrder(outcome);
    if (invalidated.has(refOf(reserve))) return noOrder('REVIEW');
    // V2 protects already-approved purchases through their clearing deadline.
    // Cancellation stops new approvals, not settlement of the original cycle.
    if (reserve.commitment) {
      if (Date.parse(at) >= reserve.commitment.deadline) return noOrder('REVIEW');
    } else if (view.cycle !== reserve.cycle || view.status !== 'ACTIVE' || view.outOfOrder)
      return noOrder('REVIEW');
    return { reason: 'COLLECT', order: Object.freeze({ ...reserve, id }) };
  }

  return { get: store.get, confirm, invalidate, authorize, reconcile };
}
