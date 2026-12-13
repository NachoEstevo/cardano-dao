import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { cardDemoHandler } from '../src/card-demo.js';

async function httpDemo(t) {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.on('request', cardDemoHandler(port));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + port;
  return async (body, headers = {}) => {
    const response = await fetch(origin + '/api/card-demo', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() };
  };
}

test('one card handles the first payment, renewals, and settlement', async t => {
  const http = await httpDemo(t);
  const start = await http({ action: 'open' });
  assert.equal(start.status, 200);
  const { id } = start.body;
  const act = async (action, fields) => {
    const response = await http({ id, action, operation: action, month: 2, ...fields });
    assert.equal(response.status, 200);
    return response.body;
  };
  assert.equal(start.body.stage, 'purchase');
  assert.equal(start.body.balances.availableCents, 10000);
  const paid = await act('purchase');
  assert.equal(paid.stage, 'choose');
  assert.equal(paid.balances.availableCents, 8000);
  const permitted = await act('permit', { totalMonths: 3 });
  assert.equal(permitted.stage, 'renewals');
  assert.equal(permitted.balances.availableCents, 8000);
  assert.equal(permitted.activity.at(-1).renewals, 2);
  assert.equal((await act('spend')).balances.availableCents, 1500);
  const editor = await act('editor');
  assert.equal(editor.activity.at(-1).reason, 'INSUFFICIENT_FUNDS');
  assert.equal(editor.balances.availableCents, 1500);
  const music = await act('music');
  assert.equal(music.activity.at(-1).approved, true);
  assert.equal(music.balances.availableCents, 500);
  assert.equal(music.balances.heldCents, 1000);
  const increase = await act('raise');
  assert.equal(increase.activity.at(-1).reason, 'PRICE_LIMIT');
  assert.equal(increase.balances.availableCents, 500);
  const liquidation = { authorizationId: music.pending[0].authorizationId };
  const settled = await act('settle', liquidation);
  assert.deepEqual(settled.pending, []);
  assert.equal(settled.balances.bookCents, 500);
  assert.equal(settled.balances.heldCents, 0);
  assert.deepEqual((await act('settle', liquidation)), settled);
  assert.deepEqual((await http({ action: 'open', id })).body, settled);
});

test('a one-month permission blocks renewals and sessions are independent', async t => {
  const http = await httpDemo(t);
  const { body: { id } } = await http({ action: 'open' });
  assert.equal((await http({ action: 'permit', id, operation: 'plan', totalMonths: 1 })).status, 409);
  await http({ action: 'purchase', id, operation: 'primero' });
  const set = await http({ action: 'permit', id, operation: 'plan', totalMonths: 1 });
  assert.equal(set.body.activity.at(-1).renewals, 0);
  assert.equal((await http({ action: 'permit', id, operation: 'plan', totalMonths: 3 })).status, 409);
  const renewal = await http({ action: 'editor', id, operation: 'proximo', month: 2 });
  assert.equal(renewal.body.activity.at(-1).reason, 'EXPIRED');
  const other = await http({ action: 'open' });
  assert.notEqual(other.body.id, id);
  assert.equal(other.body.stage, 'purchase');
  assert.equal(other.body.balances.availableCents, 10000);
  assert.deepEqual(await http({ action: 'open', id: 'vencida' }), {
    status: 410, body: { error: 'This demo session expired. Start a new one.' }
  });
  assert.equal((await http({ action: 'open' }, { Origin: 'https://example.com' })).status, 403);
});

test('two renewals settle and month four is blocked even with sufficient funds', async t => {
  const http = await httpDemo(t);
  const { body: initial } = await http({ action: 'open' });
  let state = initial;
  const act = async (action, operation, options) => {
    const response = await http({ id: initial.id, action, operation, month: state.month, ...options });
    assert.equal(response.status, 200);
    state = response.body;
    return state;
  };
  await act('purchase', 'pago');
  await act('permit', 'permiso', { totalMonths: 3 });
  await act('spend', 'gasto');
  await act('topup', 'recarga');
  for (const month of [2, 3]) {
    assert.equal(state.month, month);
    const approved = await act('editor', 'editor-' + month);
    assert.equal(approved.activity.at(-1).approved, true);
    assert.equal(approved.pending[0].cycle, month);
    await act('settle', 'liq-' + month, { authorizationId: approved.pending[0].authorizationId });
    await act('advance', 'advance-' + month);
  }
  assert.equal(state.month, 4);
  assert.equal(state.balances.availableCents, 2500);
  const stale = await http({ id: initial.id, action: 'editor', operation: 'vista-vieja', month: 3 });
  assert.equal(stale.status, 409);
  const rejected = await act('editor', 'editor-4');
  assert.equal(rejected.activity.at(-1).reason, 'EXPIRED');
  assert.equal(rejected.balances.availableCents, 2500);
});

test('stopping future charges preserves an approved payment and other merchant permissions', async t => {
  const http = await httpDemo(t);
  const { body: { id } } = await http({ action: 'open' });
  const act = async (action, operation, options) => {
    const response = await http({ id, action, operation, month: 2, ...options });
    assert.equal(response.status, 200);
    return response.body;
  };
  await act('purchase', 'pago');
  await act('permit', 'permiso', { totalMonths: 3 });
  const previous = await act('editor', 'original');
  assert.equal(previous.activity.at(-1).approved, true);
  const stopped = await act('stop', 'stop');
  assert.equal(stopped.plan.status, 'REVOKED');
  assert.equal(stopped.balances.heldCents, 2000);
  await act('advance', 'siguiente');
  const newEditor = await act('editor', 'nuevo', { month: 3 });
  assert.equal(newEditor.activity.at(-1).reason, 'REVOKED');
  const settled = await act('settle', 'liquidado', { month: 3, authorizationId: previous.pending[0].authorizationId });
  assert.deepEqual(settled.pending, []);
  assert.equal(settled.balances.availableCents, 6000);
  assert.equal((await act('music', 'musica', { month: 3 })).activity.at(-1).approved, true);
});
