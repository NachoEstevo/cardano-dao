import assert from 'node:assert/strict';
import { connectYaci, json, waitFor } from './network.js';
import { settlementRail } from '../shared/rail.js';
import { createUnified } from '../../src/unified.js';

const { lucid, provider, indexer, topup } = await connectYaci();
const rail = settlementRail({
  lucid, provider, external: await topup([202]), treasury: await topup([2]),
  clearing: await topup([2]), merchant: await topup([2]), fees: await topup([20]),
  confirm(hash) {
    return waitFor('unified payment confirmation', async () => {
      const tx = await json(indexer, '/txs/' + hash, { pending404: true });
      if (!tx) return;
      assert.equal(tx.hash, hash);
      assert.equal(tx.invalid, false);
      return tx.block_height;
    });
  }
});
const session = await createUnified('devnet', rail);
async function step(action, fields, expected) {
  await session.act({ action, revision: session.snapshot().revision, ...fields });
  const { availableCents, heldCents, bookCents, receipts } = session.snapshot();
  assert.deepEqual([availableCents, heldCents, bookCents, await rail.balance(), receipts.length], expected);
  console.log('Account', action, expected, 'block', receipts.at(-1).block, 'fee', receipts.at(-1).feeLovelace);
}
try {
  await step('plan:chatgpt', { months: 3, cap: 2000 }, [11800, 0, 11800, 11800, 2]);
  await step('advance', {}, [8600, 3200, 11800, 11800, 2]);
  await assert.rejects(session.act({ action: 'withdraw', amount: 8601, revision: 2 }), /exceeds available/);
  await step('settle', {}, [8600, 0, 8600, 8600, 3]);
  await step('direct', { amount: 1000 }, [7600, 0, 7600, 7600, 4]);
  await step('withdraw', { amount: 7600 }, [0, 0, 0, 0, 5]);
  console.log('Unified account verified on Yaci');
} finally { session.close(); }
