import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { asaServer } from '../src/asa.js';
import { clearAndReconcile } from '../src/asa-clearing.js';
import { openPermissionStore } from '../src/permission-store.js';
import { createReserveBridge } from '../src/reserve-bridge.js';

const scope = { cardToken: 'fixture-card', merchantId: 'editor' };
const reference = { ...scope, token: 'purchase', authorizationToken: 'auth-event' };
const boundary = Date.parse('2026-03-31T12:00:00Z');
const commitment = {
  start: Date.parse('2026-02-28T12:00:00Z'), authEnd: boundary,
  deadline: boundary + 86400000, checkedAt: boundary - 120000, depth: 3
};
const reserve = {
  ...scope, commitment, txHash: 'a'.repeat(64), outputIndex: 3, mandate: 'b'.repeat(64),
  amountCents: 2000, lovelace: 3000000n, cycle: 2
};
const usd = amount => ({ amount, currency: 'USD' });

// Only ASA crosses HTTP (loopback). The mock provides Lithic's dual-message
// transaction shape, including distinct authorization and clearing event IDs.
function transaction() {
  const debit = { result: 'APPROVED', effective_polarity: 'DEBIT' };
  const amounts = { merchant: usd(2000), cardholder: usd(2000) };
  return {
    token: reference.token, card_token: scope.cardToken, merchant: { acceptor_id: scope.merchantId },
    status: 'SETTLED', result: 'APPROVED', amounts: { settlement: usd(-2000), hold: usd(0) },
    events: [
      { ...debit, type: 'AUTHORIZATION', token: reference.authorizationToken, amounts },
      { ...debit, type: 'CLEARING', token: 'clear-event', amounts: { ...amounts, settlement: usd(2000) } }
    ]
  };
}

async function fixture(t, snapshot = commitment) {
  const store = openPermissionStore();
  t.after(() => store.close());
  store.create({ ...scope, firstPaidAt: '2026-01-31T12:00:00Z', totalMonths: 3, maxCents: 2000 });
  const bridge = createReserveBridge(store);
  bridge.confirm({ ...reserve, commitment: snapshot });
  const key = randomBytes(32);
  const decisions = new Map();
  let now = boundary - 1000;
  const clock = () => new Date(now).toISOString();
  const server = asaServer({
    path: '/callback', secret: 'whsec_' + key.toString('base64'),
    currentCard: () => scope.cardToken, store: bridge, clock, decisions
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });

  async function send(token = reference.token, amount = 2000) {
    const body = JSON.stringify({
      event_type: 'card_authorization.approval_request', status: 'AUTHORIZATION', token,
      card: { token: scope.cardToken }, merchant: { acceptor_id: scope.merchantId },
      amount, amounts: { cardholder: usd(amount), merchant: usd(amount) }
    });
    const id = randomUUID();
    const stamp = Math.floor(Date.now() / 1000);
    const mac = createHmac('sha256', key).update([id, stamp, body].join('.')).digest('base64');
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/callback', {
      method: 'POST', body, headers: {
        'webhook-id': id, 'webhook-timestamp': String(stamp), 'webhook-signature': 'v1,' + mac
      }
    });
    assert.equal(res.status, 200);
    const { result } = await res.json();
    return [result, decisions.get(token).reason];
  }

  let posts = 0;
  const api = async (method, path, body) => {
    if (method === 'POST') {
      assert.equal(++posts, 1);
      assert.equal(path, '/v1/simulate/clearing');
      assert.deepEqual(body, { token: reference.token, amount: reserve.amountCents });
      return {};
    }
    assert.equal(method, 'GET');
    assert.equal(path, '/v1/transactions/' + reference.token);
    assert.equal(posts, 1);
    return transaction();
  };
  return {
    send, store, bridge, advance: value => { now = value; },
    clear: () => clearAndReconcile(api, bridge, reference, clock),
    replay: () => bridge.reconcile({
      ...scope, id: reference.token, amountCents: reserve.amountCents,
      currency: 'USD', at: clock(), outcome: 'SETTLED'
    })
  };
}

test('ASA vincula la cotización exacta, deduplica y conserva el compromiso tras revocar y cambiar de mes', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.send('cheaper', 1999), ['UNAUTHORIZED_MERCHANT', 'QUOTE_MISMATCH']);
  assert.deepEqual(await f.send('expensive', 2001), ['VELOCITY_EXCEEDED', 'PRICE_LIMIT']);
  assert.deepEqual(await f.send(), ['APPROVED', 'APPROVED']);
  assert.deepEqual(await f.send('another'), ['VELOCITY_EXCEEDED', 'CYCLE_RESERVED']);
  f.store.setStatus(scope.cardToken, scope.merchantId, 'REVOKED');
  f.advance(boundary + 10000);
  assert.deepEqual(await f.send('new-cycle'), ['UNAUTHORIZED_MERCHANT', 'REVOKED']);
  assert.deepEqual(await f.send(), ['APPROVED', 'APPROVED']);
  const { order, token, clearingToken } = await f.clear();
  assert.equal(token, reference.token);
  assert.equal(clearingToken, 'clear-event');
  assert.deepEqual(order, { ...reserve, id: reference.token });
  assert.deepEqual(f.replay(), { reason: 'DUPLICATE', order: null });
});

test('ASA rechaza una confirmación con antigüedad superior a 120 segundos', async t => {
  const f = await fixture(t, { ...commitment, checkedAt: boundary - 121001 });
  assert.deepEqual(await f.send(), ['UNAUTHORIZED_MERCHANT', 'NO_RESERVE']);
  assert.equal(f.store.get(scope.cardToken, scope.merchantId).attempts.length, 0);
});

test('una reversión libera el cupo pero no permite reutilizar la salida comprometida', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.send(), ['APPROVED', 'APPROVED']);
  const reversal = f.bridge.reconcile({
    ...scope, id: reference.token, amountCents: 2000, currency: 'USD',
    at: new Date(boundary - 500).toISOString(), outcome: 'REVERSED'
  });
  assert.deepEqual(reversal, { reason: 'REVERSED', order: null });
  f.advance(boundary - 400);
  f.bridge.confirm(reserve);
  assert.deepEqual(await f.send('same-output'), ['UNAUTHORIZED_MERCHANT', 'NO_RESERVE']);
  assert.deepEqual(f.replay(), { reason: 'REVIEW', order: null });
});

for (const reason of ['vencimiento exacto', 'salida invalidada']) {
  test('la liquidación no libera la reserva ante ' + reason, async t => {
    const f = await fixture(t);
    assert.deepEqual(await f.send(), ['APPROVED', 'APPROVED']);
    if (reason === 'vencimiento exacto') f.advance(commitment.deadline);
    else f.bridge.invalidate(reserve.txHash, reserve.outputIndex);
    await assert.rejects(f.clear(), /REVIEW/);
    assert.deepEqual(f.replay(), { reason: 'DUPLICATE', order: null });
  });
}
