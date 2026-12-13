import { setTimeout as wait } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { createPermission, permissionAt } from './permissions.js';

const editor = 'KADOEDITOR00001';
const music = 'KADOMUSIC000001';
const purchase = {
  amount: 1000, descriptor: 'KADO TEST', mcc: '5734',
  billing_currency: 'USD', status: 'AUTHORIZATION'
};

export function blockMerchant(card, merchant, maxCents = null) {
  const conditions = [{ attribute: 'MERCHANT_ID', operation: 'IS_ONE_OF', value: [merchant] }];
  if (maxCents !== null) {
    check(Number.isSafeInteger(maxCents) && maxCents > 0, 'Invalid cap in cents');
    conditions.push({ attribute: 'TRANSACTION_AMOUNT', operation: 'IS_GREATER_THAN', value: maxCents });
  }
  return {
    name: 'Kado merchant test',
    entities: { include: [{ type: 'CARD', token: card }] },
    event_stream: 'AUTHORIZATION', type: 'CONDITIONAL_ACTION',
    parameters: { action: 'DECLINE', conditions }
  };
}

function check(ok, message) {
  if (!ok) throw new Error(message);
}

// Applies to all purchases at this MID. Only use for an explicitly selected direct merchant.
export function ruleAt(permission, at) {
  const { cardToken, merchantId, maxCents } = permission;
  const view = permissionAt(permission, at);
  check(!view.outOfOrder, 'Cannot apply a past policy');
  if (!view.available) return blockMerchant(cardToken, merchantId);
  return maxCents === null ? null : blockMerchant(cardToken, merchantId, maxCents);
}

function inspect(tx, card, mid, cents) {
  const events = tx.events.filter(e => e.type === 'AUTHORIZATION');
  check(tx.card_token === card && tx.merchant.acceptor_id.trim() === mid, 'Incorrect card or merchant');
  check(tx.merchant.descriptor.trim() === purchase.descriptor && tx.merchant.mcc === purchase.mcc,
    'Descriptor or merchant category changed');
  check(events.length === 1, 'Expected an authorization');
  const event = events[0];
  for (const side of ['merchant', 'cardholder']) {
    const amount = event.amounts[side];
    check(amount.amount === cents && amount.currency === 'USD', 'Incorrect amount or currency');
  }
  return event;
}

export function verify(tx, card, mid, expectedRule, cents = purchase.amount) {
  const event = inspect(tx, card, mid, cents);
  verifyDecision(tx, event, expectedRule);
}

function verifyDecision(tx, event, expectedRule) {
  if (!expectedRule) {
    check(tx.status === 'PENDING' && tx.result === 'APPROVED' && event.result === 'APPROVED' &&
      event.decision_made_by !== 'ASA_FALLBACK_RULES' &&
      event.rule_results.every(rule => rule.result === 'APPROVED') &&
      event.detailed_results.length === 1 && event.detailed_results[0] === 'APPROVED', 'Missing approval');
    return;
  }
  check(tx.status === 'DECLINED' && tx.result === 'DECLINED' && event.result === 'DECLINED' &&
    (event.decision_made_by == null || event.decision_made_by === 'CUSTOMER_RULES'),
    'Missing customer rule rejection');
  check(event.rule_results.length === 1 && event.rule_results[0].auth_rule_token === expectedRule &&
    event.rule_results[0].result === 'AUTH_RULE' && event.detailed_results.length === 1 &&
    event.detailed_results[0] === 'AUTH_RULE', 'Rejection not uniquely attributable to the Cardo rule');
}

async function transaction(api, token) {
  for (let i = 0; i < 5; i++) {
    try {
      const tx = await api('GET', '/v1/transactions/' + token);
      if (tx.events?.length) return tx;
    } catch (e) {
      if (e.status !== 404) throw e;
    }
    await wait(500);
  }
  throw new Error('Transaction without a verifiable event');
}

async function confirmReversals(api, card, pending) {
  if (!pending.length) return;
  // Lithic accepts a void before it shows up on the transaction.
  const remaining = new Set(pending);
  for (let i = 0; i < 12; i++) {
    for (const token of remaining) {
      const t = await api('GET', '/v1/transactions/' + token);
      if (t.card_token === card && t.token === token && t.status === 'VOIDED' && t.amount === 0)
        remaining.delete(token);
      else break;
    }
    if (!remaining.size) return;
    await wait(5000);
  }
  throw new Error('Some reversals remain unconfirmed. Review the sandbox before taking further action.');
}

export async function experiment(api, log = console.log, scenario = 'merchant', delay = wait) {
  check(['price', 'merchant', 'duration'].includes(scenario), 'Invalid scenario');
  const price = scenario === 'price';
  const duration = scenario === 'duration';
  const runId = randomUUID();
  const run = 'Kado-' + runId.slice(0, 8);
  log('Lithic Sandbox', scenario);
  const card = await api('POST', '/v1/cards', { type: 'VIRTUAL', state: 'OPEN', memo: run }, runId);
  const issuedAt = performance.now();
  check(card.token, 'Missing card token');
  const pending = [];
  const seen = new Set();
  let unread;
  let rule;
  let failure;
  async function attempt(phase, mid, cents, expectedRule) {
    const age = Math.round(performance.now() - issuedAt);
    const { token } = await api('POST', '/v1/simulate/authorize', {
      ...purchase, amount: cents, pan: card.pan, merchant_acceptor_id: mid
    });
    check(token && !seen.has(token), 'Expected a unique transaction token');
    seen.add(token);
    unread = token;
    log(phase, mid, cents, 'queued at', age, 'ms', expectedRule ? 'expected DECLINED' : 'expected APPROVED');
    const tx = await transaction(api, token);
    check(tx.token === token && tx.card_token === card.token, 'Unrelated transaction');
    if (tx.status === 'PENDING') pending.push(token);
    unread = undefined;
    const e = inspect(tx, card.token, mid, cents);
    log('  Lithic', tx.status, tx.result, e?.detailed_results,
      e?.rule_results.some(r => rule?.token && r.auth_rule_token === rule.token) ? 'Cardo rule' : '');
    if (seen.size === 1 && tx.status === 'DECLINED' && tx.result === 'DECLINED' &&
        e.result === 'DECLINED' && e.detailed_results.length === 1 &&
        e.detailed_results[0] === 'CARD_INVALID' && e.rule_results.length === 0) {
      log('Initial CARD_INVALID. Checking again in 15 seconds.');
      await delay(15000);
      await checkCard();
      return attempt('delayed check', mid, cents);
    }
    verifyDecision(tx, e, expectedRule);
  }
  async function checkCard() {
    check(card.pan && card.state === 'OPEN', 'An open virtual sandbox card is required');
    // A creation response alone does not establish that the card is usable.
    const issued = await api('GET', '/v1/cards/' + card.token);
    check(issued.token === card.token && issued.state === 'OPEN' && issued.type === 'VIRTUAL' &&
      issued.last_four === card.pan.slice(-4), 'Card does not match the issuance');
  }
  try {
    await checkCard();
    const control = price ? 2100 : duration ? 2000 : purchase.amount;
    await attempt('before', editor, control);
    await attempt('before', music, control);
    // For the duration experiment the first settlement and calendar are local fixtures.
    const permission = duration && createPermission({
      cardToken: card.token, merchantId: editor, firstPaidAt: '2026-01-31T12:00:00Z',
      totalMonths: 3, maxCents: 2000
    });
    const policy = duration ? ruleAt(permission, '2026-04-30T11:59:59Z')
      : blockMerchant(card.token, editor, price ? 2000 : null);
    check(policy, 'Initial policy missing');
    rule = await api('POST', '/v2/auth_rules', policy);
    check(rule.token && rule.entities?.include?.length === 1 &&
      rule.entities.include[0].type === 'CARD' && rule.entities.include[0].token === card.token,
      'Unexpected rule scope');
    const path = '/v2/auth_rules/' + rule.token;
    await api('POST', path + '/promote');
    check((await api('GET', path)).state === 'ACTIVE', 'The rule is inactive');
    if (duration) {
      await attempt('month 3', editor, 2100, rule.token);
      await attempt('month 3', editor, 2000);
      const expired = ruleAt(permission, permission.expiresAt);
      await api('POST', path + '/draft', { parameters: expired.parameters });
      await api('POST', path + '/promote');
      const active = await api('GET', path);
      check(active.state === 'ACTIVE' && !active.draft_version, 'Term change unconfirmed');
      await attempt('expired', editor, 2000, rule.token);
      await attempt('expired', music, 2000);
    } else if (price) {
      await attempt('active', editor, 2000);
      await attempt('active', editor, 2001, rule.token);
      await attempt('active', editor, 2100, rule.token);
      await attempt('active', music, 2100);
      await attempt('active', editor, 2000);
    } else {
      await attempt('active', music, control);
      await attempt('active', editor, control, rule.token);
      await attempt('active', music, control);
    }
    await api('PATCH', path, { state: 'INACTIVE' });
    check((await api('GET', path)).state === 'INACTIVE', 'Rule was not disabled');
    await attempt('after', editor, control);
  } catch (error) {
    failure = error;
  }
  const errors = [];
  async function cleanup(action) {
    try { await action(); } catch (e) { errors.push(e); }
  }
  if (rule?.token) await cleanup(() => api('DELETE', '/v2/auth_rules/' + rule.token));
  if (unread) await cleanup(async () => {
    const tx = await transaction(api, unread);
    check(tx.token === unread && tx.card_token === card.token, 'Could not reconcile the authorization');
    if (tx.status === 'PENDING') pending.push(unread);
  });
  for (const token of pending) await cleanup(() => api('POST', '/v1/simulate/void', { token }));
  await cleanup(async () => {
    const closed = await api('PATCH', '/v1/cards/' + card.token, { state: 'CLOSED' });
    check(closed.state === 'CLOSED' && closed.token === card.token, 'Card closure unconfirmed');
  });
  await cleanup(() => confirmReversals(api, card.token, pending));
  if (failure) errors.unshift(failure);
  if (errors.length) throw new AggregateError(errors, run);
  log('OK ·', seen.size, 'attempts,', pending.length, 'reversals confirmed and card closed.');
}
