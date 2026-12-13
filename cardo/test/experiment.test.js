import test from 'node:test';
import assert from 'node:assert/strict';
import { blockMerchant, experiment, ruleAt, verify } from '../src/experiment.js';
import { authorize, createPermission, resolveAuthorization, setStatus } from '../src/permissions.js';
import { sandbox } from '../src/lithic.js';

function authorization(declined = false) {
  const result = declined ? 'DECLINED' : 'APPROVED';
  const amount = { amount: 1000, currency: 'USD' };
  return {
    card_token: 'card', token: 'tx', status: declined ? 'DECLINED' : 'PENDING', result,
    merchant: { acceptor_id: 'editor', mcc: '5734', descriptor: 'KADO TEST' },
    events: [{
      type: 'AUTHORIZATION', result,
      amounts: { merchant: { ...amount }, cardholder: { ...amount } },
      detailed_results: [declined ? 'AUTH_RULE' : 'APPROVED'],
      rule_results: declined ? [{ auth_rule_token: 'own', result: 'AUTH_RULE' }] : []
    }]
  };
}

test('regla limitada a una tarjeta, un comercio y autorizaciones', () => {
  const rule = blockMerchant('card', 'editor');
  assert.deepEqual(rule.entities, { include: [{ type: 'CARD', token: 'card' }] });
  assert.equal(rule.event_stream, 'AUTHORIZATION');
  assert.equal(rule.parameters.action, 'DECLINE');
  assert.deepEqual(rule.parameters.conditions, [
    { attribute: 'MERCHANT_ID', operation: 'IS_ONE_OF', value: ['editor'] }
  ]);
});

test('admite los dos eventos observados sin decision_made_by', () => {
  verify(authorization(), 'card', 'editor');
  verify(authorization(true), 'card', 'editor', 'own');
});

test('el tope se aplica con AND al mismo comercio y admite exactamente el límite', () => {
  const rule = blockMerchant('card', 'editor', 2000);
  assert.deepEqual(rule.parameters.conditions, [
    { attribute: 'MERCHANT_ID', operation: 'IS_ONE_OF', value: ['editor'] },
    { attribute: 'TRANSACTION_AMOUNT', operation: 'IS_GREATER_THAN', value: 2000 }
  ]);
  for (const bad of [0, -1, 20.5, '2000']) assert.throws(() => blockMerchant('card', 'editor', bad));
});

test('la política de Lithic sigue el plazo, la reserva, la reversión y la suspensión', () => {
  const scope = { cardToken: 'card', merchantId: 'editor' };
  const input = { ...scope, firstPaidAt: '2026-01-31T12:00:00Z', totalMonths: 3, maxCents: 2000 };
  const permission = createPermission(input);
  const at = '2026-02-28T12:00:00Z';
  const block = blockMerchant('card', 'editor');
  const cap = blockMerchant('card', 'editor', 2000);
  assert.deepEqual(ruleAt(permission, input.firstPaidAt), block);
  assert.deepEqual(ruleAt(permission, at), cap);
  assert.deepEqual(ruleAt(permission, permission.expiresAt), block);
  assert.deepEqual(ruleAt(setStatus(permission, 'SUSPENDED'), at), block);
  assert.equal(ruleAt(createPermission({ ...input, maxCents: null }), at), null);
  const held = authorize(permission, { ...scope, id: 'x', at, amountCents: 2000, currency: 'USD' }).state;
  assert.deepEqual(ruleAt(held, at), block);
  assert.deepEqual(ruleAt(resolveAuthorization(held, { id: 'x', outcome: 'REVERSED' }), at), cap);
  assert.throws(() => ruleAt(held, input.firstPaidAt), /past policy/);
});

test('una aprobación con fallback o rechazo contradictorio no sirve como control', () => {
  const tx = authorization();
  tx.events[0].decision_made_by = 'ASA_FALLBACK_RULES';
  assert.throws(() => verify(tx, 'card', 'editor'));
  delete tx.events[0].decision_made_by;
  tx.events[0].rule_results.push({ result: 'AUTH_RULE' });
  assert.throws(() => verify(tx, 'card', 'editor'));
});

for (const [name, change] of Object.entries({
  'otra tarjeta': t => t.card_token = 'other',
  'otro comercio con mismo nombre': t => t.merchant.acceptor_id = 'music',
  'cambio de rubro': t => t.merchant.mcc = '5812',
  'otro importe': (_, e) => e.amounts.cardholder.amount++,
  'otra moneda': (_, e) => e.amounts.merchant.currency = 'ARS',
  'regla ajena': (_, e) => e.rule_results[0].auth_rule_token = 'other',
  'saldo insuficiente': (_, e) => e.detailed_results = ['INSUFFICIENT_FUNDS'],
  'más de una causa': (_, e) => e.detailed_results.push('CARD_INVALID'),
  'fallback de ASA': (_, e) => e.decision_made_by = 'ASA_FALLBACK_RULES',
  'evento duplicado': (t, e) => t.events.push(e),
  'aprobación contradictoria': (_, e) => e.result = 'APPROVED'
})) {
  test('descarta ' + name, () => {
    const tx = authorization(true);
    change(tx, tx.events[0]);
    assert.throws(() => verify(tx, 'card', 'editor', 'own'));
  });
}

test('una tarjeta inválida no pasa el control inicial', () => {
  const tx = authorization(true);
  tx.events[0].detailed_results = ['CARD_INVALID'];
  tx.events[0].rule_results = [];
  assert.throws(() => verify(tx, 'card', 'editor'), /Missing approval/);
});

for (const cause of ['CARD_INVALID', 'INSUFFICIENT_FUNDS', 'TIMEOUT']) {
  test('control inicial acotado ante ' + cause, async () => {
    const card = { token: 'card', state: 'OPEN', type: 'VIRTUAL', pan: 'test1234', last_four: '1234' };
    const sent = [];
    const delays = [];
    let checks = 0;
    let closed = false;
    const api = async (method, path, body) => {
      if (path === '/v1/cards') return card;
      if (path === '/v1/cards/card') {
        if (method === 'GET') { checks++; return card; }
        closed = body.state === 'CLOSED';
        return { ...card, state: body.state };
      }
      if (path === '/v1/simulate/authorize') {
        sent.push(body);
        if (cause === 'TIMEOUT') throw new Error('timeout');
        return { token: 'attempt-' + sent.length };
      }
      const tx = authorization(true);
      tx.token = 'attempt-' + sent.length;
      tx.merchant.acceptor_id = sent.at(-1).merchant_acceptor_id;
      tx.events[0].detailed_results = [cause];
      tx.events[0].rule_results = [];
      return tx;
    };
    await assert.rejects(experiment(api, () => {}, 'merchant', ms => delays.push(ms)),
      e => e.errors.length === 1 && e.errors[0].message === (cause === 'TIMEOUT' ? 'timeout' : 'Missing approval'));
    assert.deepEqual(delays, cause === 'CARD_INVALID' ? [15000] : []);
    assert.equal(sent.length, 1 + delays.length);
    assert.equal(checks, sent.length);
    assert.deepEqual(sent.at(-1), sent[0]);
    assert.equal(closed, true);
  });
}

test('sin clave se detiene antes de usar la red', () => {
  assert.throws(() => sandbox(''), /LITHIC_SANDBOX_API_KEY/);
});

test('si falta el PAN igual cierra exclusivamente la tarjeta recién creada', async () => {
  const calls = [];
  await assert.rejects(experiment(async (method, path, body) => {
    calls.push([method, path, body.state]);
    return { token: 'new', state: body.state };
  }, () => {}), AggregateError);
  assert.deepEqual(calls, [
    ['POST', '/v1/cards', 'OPEN'], ['PATCH', '/v1/cards/new', 'CLOSED']
  ]);
});

test('recupera una lectura fallida y anula el cargo sin repetir la autorización', async () => {
  const card = { token: 'card', state: 'OPEN', type: 'VIRTUAL', pan: 'test1234', last_four: '1234' };
  let reads = 0;
  const writes = [];
  const api = async (method, path, body) => {
    if (method !== 'GET') writes.push([method, path]);
    if (path === '/v1/cards') return card;
    if (path === '/v1/cards/card') return { ...card, state: body?.state ?? 'OPEN' };
    if (path === '/v1/simulate/authorize') return { token: 'tx' };
    if (path === '/v1/simulate/void') {
      assert.deepEqual(body, { token: 'tx' });
      return {};
    }
    assert.equal(path, '/v1/transactions/tx');
    if (++reads === 1) throw new Error('lectura interrumpida');
    if (reads === 2) return authorization();
    return { ...authorization(), status: 'VOIDED', amount: 0 };
  };
  await assert.rejects(experiment(api, () => {}), e =>
    e.errors.length === 1 && e.errors[0].message === 'lectura interrumpida');
  assert.equal(reads, 3);
  assert.deepEqual(writes, [
    ['POST', '/v1/cards'], ['POST', '/v1/simulate/authorize'],
    ['POST', '/v1/simulate/void'], ['PATCH', '/v1/cards/card']
  ]);
});
