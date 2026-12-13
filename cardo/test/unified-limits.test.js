import assert from 'node:assert/strict';
import test from 'node:test';
import { createUnified } from '../src/unified.js';

async function start(t) {
  let treasury = 0;
  const transfers = [];
  const rail = {
    async transfer(kind, amount) {
      assert.ok(['deposit', 'withdraw', 'settle', 'direct'].includes(kind));
      treasury += kind === 'deposit' ? amount : -amount;
      assert.ok(treasury >= 0);
      transfers.push({ kind, amount });
      const block = transfers.length;
      return { block, hash: block.toString(16).padStart(64, '0'), feeLovelace: 180_000 };
    },
    async balance() { return treasury; }
  };
  const session = await createUnified('limits-test', rail);
  t.after(() => session.close());
  return {
    snapshot: session.snapshot,
    transfers,
    async act(action, fields = {}) {
      await session.act({ ...fields, action, revision: session.snapshot().revision });
      return session.snapshot();
    }
  };
}

const subscription = (state, id) => state.subscriptions.find(item => item.id === id);

for (const [id, price, other, otherPrice] of [
  ['chatgpt', 2_000, 'spotify', 1_200],
  ['spotify', 1_200, 'chatgpt', 2_000]
]) {
  test(`editing ${id} preserves the authorized amount and changes only future payments`, async t => {
    const { act, transfers } = await start(t);
    await act('plan:chatgpt', { months: 4, cap: 2_000 });
    const authorized = await act('advance');
    assert.equal(authorized.heldCents, 3_200);
    assert.equal(authorized.pending.find(payment => payment.merchant === id).amount, price);

    const edited = await act('edit:' + id, { months: 4, cap: price + 100 });
    assert.equal(subscription(edited, id).cap, price + 100);
    assert.deepEqual(edited.pending, authorized.pending);
    assert.equal(edited.availableCents, 8_600);

    await act('pause:' + id);
    const paused = await act('edit:' + id, { months: 3, cap: price - 1 });
    const plan = subscription(paused, id);
    assert.equal(plan.status, 'SUSPENDED');
    assert.equal(plan.months, 3);
    assert.equal(plan.cap, price - 1);
    assert.equal(plan.reserved, true);
    assert.deepEqual(paused.pending, authorized.pending);
    assert.equal(paused.heldCents, 3_200);
    assert.equal(paused.treasury, 11_800);
    assert.equal(transfers.length, 2);

    const settled = await act('settle');
    assert.deepEqual(transfers.at(-1), { kind: 'settle', amount: 3_200 });
    assert.equal(settled.bookCents, 8_600);
    assert.equal(settled.treasury, 8_600);
    assert.equal(settled.heldCents, 0);
    assert.equal(subscription(settled, id).paid, 2);
    assert.equal(subscription(settled, id).status, 'SUSPENDED');
    const receipt = settled.history.find(event => event.merchant === id && event.kind === 'card');
    assert.equal(receipt.amount, price);
    assert.equal(receipt.hash, settled.receipts.at(-1).hash);

    await act('resume:' + id);
    const modified = await act('edit:' + id, { months: null, cap: price - 2 });
    assert.equal(subscription(modified, id).paid, 2);
    assert.equal(subscription(modified, id).months, null);
    assert.equal(subscription(modified, id).cap, price - 2);
    assert.deepEqual(modified.pending, []);
    assert.deepEqual(modified.history, settled.history);
    assert.deepEqual(modified.receipts, settled.receipts);
    assert.equal(modified.bookCents, settled.bookCents);
    assert.equal(transfers.length, 3);

    const next = await act('advance');
    assert.deepEqual(next.pending.map(({ merchant, amount }) => ({ merchant, amount })), [{ merchant: other, amount: otherPrice }]);
    assert.ok(next.history.some(event => event.kind === 'declined' && event.merchant === id &&
      event.amount === price && event.reason === 'PRICE_LIMIT'));
    assert.equal(subscription(next, other).cap, otherPrice);
  });
}

test('at revision 250 an account can settle or release holds and withdraw its remaining balance', async t => {
  const { act, snapshot, transfers } = await start(t);
  await act('plan:chatgpt', { months: 4, cap: 2_000 });
  await act('advance');
  for (let revision = 2; revision < 249; revision++) {
    await act('edit:chatgpt', { months: 4, cap: 2_000 + revision % 2 });
  }
  const before = snapshot();
  assert.equal(before.revision, 249);
  assert.equal(before.retiring, false);
  assert.ok(before.actions.includes('edit:spotify'));
  const retired = await act('edit:spotify', { months: null, cap: 1_300 });
  assert.equal(retired.revision, 250);
  assert.equal(retired.retiring, true);
  assert.equal(retired.frozen, false);
  assert.deepEqual(retired.pending, before.pending);
  assert.deepEqual(new Set(retired.actions), new Set(['withdraw', 'settle', ...retired.pending.map(p => 'release:' + p.ref)]));
  assert.equal(transfers.length, 2);

  for (const blocked of ['deposit', 'direct', 'edit:chatgpt', 'edit:spotify', 'pause:spotify', 'advance']) {
    await assert.rejects(act(blocked, { amount: 1, months: 4, cap: 2_000 }), { publicMessage: 'Action unavailable.' });
  }
  assert.deepEqual(snapshot(), retired);
  assert.equal(transfers.length, 2);

  const spotify = retired.pending.find(payment => payment.merchant === 'spotify');
  const released = await act('release:' + spotify.ref);
  assert.equal(released.availableCents, 9_800);
  assert.equal(released.heldCents, 2_000);
  assert.equal(transfers.length, 2);
  const settled = await act('settle');
  assert.deepEqual(settled.pending, []);
  assert.equal(settled.availableCents, 9_800);
  assert.deepEqual(transfers.at(-1), { kind: 'settle', amount: 2_000 });
  const empty = await act('withdraw', { amount: 9_800 });
  assert.deepEqual([empty.bookCents, empty.heldCents, empty.availableCents, empty.treasury], [0, 0, 0, 0]);
  assert.equal(empty.retiring, true);
  assert.equal(empty.frozen, false);
  assert.deepEqual(transfers.at(-1), { kind: 'withdraw', amount: 9_800 });
});
