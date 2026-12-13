import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { asaServer } from '../src/asa.js';
import { openPermissionStore } from '../src/permission-store.js';
import { createReserveBridge } from '../src/reserve-bridge.js';
import { cardAuthorizer } from '../src/card-asa.js';
import { openCardAccountStore } from '../src/card-account.js';

async function setup(t, withReserve = false, ledger) {
  const key = randomBytes(32);
  const secret = 'whsec_' + key.toString('base64');
  const store = openPermissionStore();
  const decisions = new Map();
  const scope = { cardToken: 'test', merchantId: 'editor' };
  store.create({ ...scope, firstPaidAt: '2026-01-31T12:00:00Z', totalMonths: 3, maxCents: 2000 });
  let now = '2026-02-28T12:00:00Z';
  const authorizer = ledger ? cardAuthorizer(ledger, 'demo') : withReserve ? createReserveBridge(store) : store;
  const server = asaServer({ path: '/hook', secret, currentCard: () => scope.cardToken,
    store: authorizer, clock: () => now, decisions });
  t.after(() => { server.close(); server.closeAllConnections(); store.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  async function send(token, cents, { delta = 0, tamper = false, path = '/hook', card = 'test', mid = 'editor' } = {}) {
    const amount = { amount: cents, currency: 'USD' };
    const raw = JSON.stringify({
      token, status: 'AUTHORIZATION', event_type: 'card_authorization.approval_request',
      card: { token: card }, merchant: { acceptor_id: mid }, amount: cents,
      amounts: { merchant: amount, cardholder: amount }
    });
    const stamp = Math.floor(Date.now() / 1000) + delta;
    const signature = createHmac('sha256', key).update('msg.' + stamp + '.' + raw).digest('base64');
    const res = await fetch('http://127.0.0.1:' + server.address().port + path, {
      method: 'POST', body: tamper ? raw + ' ' : raw, headers: {
        'webhook-id': 'msg', 'webhook-timestamp': String(stamp),
        'webhook-signature': 'v1,old v1,' + signature
      }
    });
    return res.ok ? (await res.json()).result : res.status;
  }
  return { send, decisions, scope, authorizer, advance: at => { now = at; } };
}

test('ASA verifica la firma y retiene solo el importe autorizado entre dos comercios', async t => {
  const ledger = openCardAccountStore();
  t.after(() => ledger.close());
  ledger.createAccount({ accountId: 'demo', cardToken: 'test', openingCents: 3000 });
  for (const merchantId of ['editor', 'music']) ledger.createPermission({
    cardToken: 'test', merchantId, firstPaidAt: '2026-01-31T12:00:00Z', totalMonths: 3, maxCents: 2000
  });
  const { send, decisions, advance } = await setup(t, false, ledger);
  assert.equal(await send('bad', 2000, { tamper: true }), 401);
  assert.equal(await send('a', 2001), 'VELOCITY_EXCEEDED');
  assert.equal(await send('b', 2000), 'APPROVED');
  assert.equal(await send('c', 2000), 'VELOCITY_EXCEEDED');
  assert.equal(await send('d', 2000, { mid: 'music' }), 'INSUFFICIENT_FUNDS');
  assert.equal(decisions.get('d').reason, 'INSUFFICIENT_FUNDS');
  assert.equal(await send('e', 1000, { mid: 'music' }), 'APPROVED');
  decisions.clear();
  advance('2026-03-31T12:00:00Z');
  assert.equal(await send('b', 2000), 'APPROVED');
  assert.equal(await send('b', 1800), 400);
  const account = ledger.getAccount('demo');
  assert.equal(account.availableCents, 0);
  assert.equal(account.heldCents, 3000);
  assert.equal(account.authorizations.length, 5);
});

test('ASA usa la reserva confirmada fuera del webhook y no ordena cobrar hasta la liquidación', async t => {
  const { send, decisions, scope, authorizer } = await setup(t, true);
  assert.equal(await send('before', 2000), 'UNAUTHORIZED_MERCHANT');
  assert.equal(decisions.get('before').reason, 'NO_RESERVE');
  const reserve = { ...scope, cycle: 2, txHash: 'a'.repeat(64), outputIndex: 0,
    mandate: 'b'.repeat(64), amountCents: 2000, lovelace: 3000000n };
  authorizer.confirm(reserve);
  assert.equal(await send('before', 2000), 'UNAUTHORIZED_MERCHANT');
  assert.equal(await send('purchase', 2000), 'APPROVED');
  assert.equal(await send('purchase', 2000), 'APPROVED');
  assert.equal(await send('duplicate', 2000), 'VELOCITY_EXCEEDED');
  const event = { ...scope, id: 'purchase', outcome: 'SETTLED', amountCents: 2000,
    currency: 'USD', at: '2026-02-28T12:10:00Z' };
  assert.deepEqual(authorizer.reconcile(event).order, { ...reserve, id: 'purchase' });
  assert.equal(authorizer.reconcile(event).order, null);
});

test('ASA restringe ruta, firma, antigüedad y tarjeta sin ocupar cupo', async t => {
  const { send, decisions } = await setup(t);
  assert.equal(await send('a', 2000, { path: '/' }), 404);
  assert.equal(await send('b', 2000, { tamper: true }), 401);
  assert.equal(await send('c', 2000, { delta: -305 }), 401);
  assert.equal(await send('d', 2000, { delta: 305 }), 401);
  assert.equal(await send('e', 2000, { card: 'other' }), 422);
  assert.equal(decisions.size, 0);
  assert.equal(await send('f', 2000), 'APPROVED');
});

test('ASA responde con un rechazo explícito a un comercio desconocido de la tarjeta de prueba',async t=>{
  const {send}=await setup(t);
  assert.equal(await send('other',2000,{mid:'unknown'}),'UNAUTHORIZED_MERCHANT');
  assert.equal(await send('zero',0),'UNAUTHORIZED_MERCHANT');
  assert.equal(await send('ok',2000),'APPROVED');
});

test('ASA conserva el primer rechazo si el permiso del comercio se crea antes de la reentrega', async t => {
  const { send, authorizer, scope } = await setup(t);
  const merchantId = 'music';
  const first = await send('decision-original', 2000, { mid: merchantId });
  assert.equal(first, 'UNAUTHORIZED_MERCHANT');
  authorizer.create({ ...scope, merchantId, firstPaidAt: '2026-01-31T12:00:00Z', totalMonths: 3, maxCents: 2000 });
  assert.equal(await send('decision-original', 2000, { mid: merchantId }), first);
  assert.equal(authorizer.get(scope.cardToken, merchantId).attempts.length, 0);
  assert.equal(await send('decision-nueva', 2000, { mid: merchantId }), 'APPROVED');
});

test('ASA conserva una reserva por ciclo y reconoce reenvíos posteriores', async t => {
  const { send, decisions, advance } = await setup(t);
  assert.equal(await send('a', 2001), 'VELOCITY_EXCEEDED');
  assert.equal(decisions.get('a').reason, 'PRICE_LIMIT');
  assert.equal(await send('b', 2000), 'APPROVED');
  assert.equal(await send('c', 2000), 'VELOCITY_EXCEEDED');
  assert.equal(decisions.get('c').reason, 'CYCLE_RESERVED');
  advance('2026-03-31T12:00:00Z');
  assert.equal(await send('b', 2000), 'APPROVED');
  assert.equal(await send('b', 1900), 400);
  assert.equal(await send('d', 2000), 'APPROVED');
  advance('2026-04-30T12:00:00Z');
  assert.equal(await send('e', 2000), 'UNAUTHORIZED_MERCHANT');
  assert.equal(decisions.get('e').reason, 'EXPIRED');
});
