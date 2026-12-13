import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { sharedHandler } from '../cardano/shared/http.js';
import { createRail } from '../cardano/shared/rail.js';
import { createUnified, loadUnified } from '../src/unified.js';

async function client(t, load = loadUnified) {
  const sessions = new Set();
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const origin = 'http://127.0.0.1:' + port;
  const handler = sharedHandler(port, 'emulator', async (...args) => {
    const session = await load(...args);
    if (session) sessions.add(session);
    return session;
  }, '/api/account');
  server.on('request', (req, res) => handler(req, res).catch(error => res.destroy(error)));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    for (const session of sessions) session.close();
  });
  return async data => {
    const response = await fetch(origin + '/api/account', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(data)
    });
    return { status: response.status, body: await response.json() };
  };
}

const position = state => [state.bookCents, state.heldCents, state.availableCents, state.treasury];
const request = ({ id, revision }, action, fields) => ({ id, revision, action, ...fields });

async function accepted(send, data) {
  const response = await send(data);
  assert.equal(response.status, 200);
  return response.body;
}

test('two holds protect the same balance and settle once in one confirmed clearing payment', async t => {
  const send = await client(t);
  let state = await accepted(send, { action: 'open' });
  assert.deepEqual(position(state), [11_800, 0, 11_800, 11_800]);
  assert.equal(state.receipts.length, 2);
  state = await accepted(send, request(state, 'plan:chatgpt', { months: 3, cap: 2_000 }));
  state = await accepted(send, request(state, 'advance'));
  assert.deepEqual(position(state), [11_800, 3_200, 8_600, 11_800]);
  assert.deepEqual(state.pending.map(({ merchant, amount }) => [merchant, amount]).sort(), [
    ['chatgpt', 2_000], ['spotify', 1_200]
  ]);
  assert.equal(state.receipts.length, 2);

  state = await accepted(send, request(state, 'direct', { amount: 100 }));
  assert.deepEqual(position(state), [11_700, 3_200, 8_500, 11_700]);
  assert.equal(state.history[0].hash, state.receipts.at(-1).hash);
  state = await accepted(send, request(state, 'withdraw', { amount: 8_500 }));
  assert.deepEqual(position(state), [3_200, 3_200, 0, 3_200]);
  for (const kind of ['withdraw', 'direct']) {
    assert.equal((await send(request(state, kind, { amount: 1 }))).status, 422);
  }
  assert.deepEqual(await accepted(send, { action: 'open', id: state.id }), state);

  const settle = request(state, 'settle');
  const settled = await accepted(send, settle);
  assert.deepEqual(position(settled), [0, 0, 0, 0]);
  assert.deepEqual(settled.pending, []);
  assert.equal(settled.receipts.length, state.receipts.length + 1);
  const receipt = settled.receipts.at(-1);
  assert.match(receipt.hash, /^[0-9a-f]{64}$/);
  assert.ok(receipt.block > state.receipts.at(-1).block && receipt.feeLovelace > 0);
  const cleared = settled.history.slice(0, 2);
  assert.deepEqual(cleared.map(({ merchant, amount }) => [merchant, amount]).sort(), [
    ['chatgpt', 2_000], ['spotify', 1_200]
  ]);
  assert.ok(cleared.every(event => event.kind === 'card' && event.hash === receipt.hash));
  assert.equal((await send(settle)).status, 409);
  assert.equal((await send(request(settled, 'settle'))).status, 422);
  assert.deepEqual(await accepted(send, { action: 'open', id: state.id }), settled);
});

test('releasing restores availability without a transfer and an expired plan cannot hold another cycle', async t => {
  const rail = await createRail();
  const session = await createUnified('release-and-expiry', rail);
  t.after(() => session.close());
  async function act(action, fields) {
    await session.act(request(session.snapshot(), action, fields));
    return session.snapshot();
  }

  await act('plan:chatgpt', { months: 2, cap: 2_000 });
  const held = await act('advance');
  const authorization = held.pending.find(auth => auth.merchant === 'chatgpt');
  assert.equal(authorization.amount, 2_000);
  assert.ok(!held.actions.includes('advance'));
  const release = 'release:' + authorization.ref;
  const released = await act(release);
  assert.deepEqual(position(released), [11_800, 1_200, 10_600, 11_800]);
  assert.equal(await rail.balance(), 11_800);
  assert.deepEqual(released.receipts, held.receipts);
  assert.deepEqual(released.pending.map(({ merchant }) => merchant), ['spotify']);
  const event = released.history[0];
  assert.equal(event.kind, 'released');
  assert.equal(event.merchant, 'chatgpt');
  assert.equal(event.amount, 2_000);
  await assert.rejects(act(release), { publicMessage: 'Action unavailable.' });

  await act('settle');
  const next = await act('advance');
  const plan = next.subscriptions.find(subscription => subscription.id === 'chatgpt');
  assert.equal(plan.status, 'EXPIRED');
  assert.equal(plan.remaining, 0);
  assert.deepEqual(next.pending.map(({ merchant, amount }) => [merchant, amount]), [['spotify', 1_200]]);
  assert.deepEqual(position(next), [10_600, 1_200, 9_400, 10_600]);
  assert.ok(next.history.some(item => item.kind === 'declined' && item.merchant === 'chatgpt' && item.reason === 'EXPIRED'));
});

test('overlapping requests and a stale revision can debit the treasury only once', { timeout: 10_000 }, async t => {
  const rail = await createRail();
  const entered = Promise.withResolvers();
  const proceed = Promise.withResolvers();
  const wrapped = { ...rail, async transfer(kind, amount) {
    if (kind === 'withdraw') {
      entered.resolve();
      await proceed.promise;
    }
    return rail.transfer(kind, amount);
  } };
  const send = await client(t, (_network, id) => createUnified(id, wrapped));
  const state = await accepted(send, { action: 'open' });
  const withdraw = request(state, 'withdraw', { amount: 7_000 });
  const first = send(withdraw);
  let overlap;
  try {
    await Promise.race([entered.promise, first.then(() => assert.fail('The withdrawal returned before reaching the rail'))]);
    overlap = await send(request(state, 'direct', { amount: 7_000 }));
  } finally {
    proceed.resolve();
  }
  const { status, body } = await first;
  assert.equal(overlap.status, 409);
  assert.equal(status, 200);
  assert.equal(body.revision, state.revision + 1);
  assert.equal(body.receipts.length, state.receipts.length + 1);
  assert.deepEqual(position(body), [4_800, 0, 4_800, 4_800]);
  assert.equal((await send(withdraw)).status, 409);
  assert.equal((await send(request(body, 'direct', { amount: 7_000 }))).status, 422);
  assert.equal(await rail.balance(), 4_800);
});

test('an accepted transfer with a lost response freezes the session and prevents any replay', async t => {
  const rail = await createRail();
  const calls = [];
  const wrapped = { ...rail, async transfer(kind, amount) {
    const receipt = await rail.transfer(kind, amount);
    calls.push({ kind, amount });
    if (kind === 'withdraw') throw new Error('synthetic transport detail');
    return receipt;
  } };
  const send = await client(t, (_network, id) => createUnified(id, wrapped));
  const state = await accepted(send, { action: 'open' });
  const withdraw = request(state, 'withdraw', { amount: 300 });
  const lost = await send(withdraw);
  assert.equal(lost.status, 500);
  assert.doesNotMatch(lost.body.error, /synthetic transport detail/);
  assert.equal(await rail.balance(), 11_500);

  const frozen = await accepted(send, { action: 'open', id: state.id });
  assert.equal(frozen.frozen, true);
  assert.equal(frozen.treasury, null);
  assert.equal(frozen.availableCents, 0);
  assert.deepEqual(frozen.actions, []);
  assert.equal(frozen.revision, state.revision + 1);
  assert.deepEqual(frozen.receipts, state.receipts);
  assert.equal((await send(withdraw)).status, 409);
  assert.equal((await send(request(frozen, 'withdraw', { amount: 300 }))).status, 422);
  assert.equal((await send(request(frozen, 'deposit', { amount: 300 }))).status, 422);
  assert.deepEqual(calls.filter(call => call.kind === 'withdraw'), [{ kind: 'withdraw', amount: 300 }]);
  assert.equal(await rail.balance(), 11_500);
});

test('a clearing batch pays less in emulator fees than the same two separate transfers', async t => {
  async function measure(amounts) {
    const rail = await createRail();
    const deposit = await rail.transfer('deposit', 15_000);
    let previousBlock = deposit.block;
    let total = 0;
    const hashes = new Set();
    for (const amount of amounts) {
      const { feeLovelace, hash, block } = await rail.transfer('settle', amount);
      assert.ok(block > previousBlock && feeLovelace > 0);
      previousBlock = block;
      hashes.add(hash);
      total += feeLovelace;
    }
    assert.equal(hashes.size, amounts.length);
    assert.equal(await rail.balance(), 11_800);
    return total;
  }

  const batch = [3_200];
  const separate = [2_000, 1_200];
  const paired = [];
  const distinct = [];
  for (let i = 0; i < 5; i++) {
    const [first, second] = i % 2 ? [separate, batch] : [batch, separate];
    const firstFee = await measure(first);
    const secondFee = await measure(second);
    const [batchFee, separateFee] = i % 2 ? [secondFee, firstFee] : [firstFee, secondFee];
    assert.ok(batchFee < separateFee);
    paired.push(batchFee);
    distinct.push(separateFee);
  }
  t.diagnostic(`Fee-only emulator benchmark, 5 paired runs (lovelace). Batch, 1 tx: ${paired.join(', ')}. Separate, 2 tx: ${distinct.join(', ')}.`);
});
