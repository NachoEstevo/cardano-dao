import assert from 'node:assert/strict';
import test from 'node:test';
import { CML, Emulator, coreToTxOutput } from '@lucid-evolution/lucid';
import { createRail } from './rail.js';

test('all transfer kinds move exact principal in signed transactions with fees funded separately', async t => {
  const submit = Emulator.prototype.submitTx;
  const transactions = new Map();
  t.mock.method(Emulator.prototype, 'submitTx', async function (cbor) {
    const hash = await submit.call(this, cbor);
    transactions.set(hash, CML.Transaction.from_cbor_hex(cbor));
    return hash;
  });

  const rail = await createRail();
  assert.equal(await rail.balance(), 0);
  const kinds = ['deposit', 'withdraw', 'settle', 'direct'];
  const amounts = [1_001, 150, 850, 1];
  const balances = [1_001, 851, 1, 0];
  const accounts = {};
  const feeChanges = [];
  for (const [i, kind] of kinds.entries()) {
    const receipt = await rail.transfer(kind, amounts[i]);
    assert.match(receipt.hash, /^[0-9a-f]{64}$/);
    assert.equal(receipt.block, i + 1);
    assert.ok(Number.isSafeInteger(receipt.feeLovelace) && receipt.feeLovelace > 0);
    assert.equal(await rail.balance(), balances[i]);

    const tx = transactions.get(receipt.hash);
    const body = tx.body();
    assert.equal(CML.hash_transaction(body).to_hex(), receipt.hash);
    assert.equal(body.fee(), BigInt(receipt.feeLovelace));
    assert.equal(body.inputs().len(), 3);
    assert.equal(tx.witness_set().vkeywitnesses().len(), 3);
    assert.equal(body.outputs().len(), 3);
    const [source, destination, feeChange] = [0, 1, 2].map(index => coreToTxOutput(body.outputs().get(index)));
    if (kind === 'deposit') {
      accounts.external = source.address;
      accounts.treasury = destination.address;
      accounts.fees = feeChange.address;
      assert.equal(destination.assets.lovelace, 12_010_000n);
    } else {
      assert.equal(source.address, accounts.treasury);
      assert.equal(source.assets.lovelace, 2_000_000n + BigInt(balances[i]) * 10_000n);
      if (kind === 'withdraw') assert.equal(destination.address, accounts.external);
      else {
        accounts[kind] = destination.address;
        assert.equal(destination.assets.lovelace, 2_000_000n + BigInt(amounts[i]) * 10_000n);
      }
    }
    assert.equal(feeChange.address, accounts.fees);
    const previous = feeChanges.at(-1) ?? 5_000_000_000n;
    assert.equal(feeChange.assets.lovelace, previous - body.fee());
    feeChanges.push(feeChange.assets.lovelace);
  }
  assert.equal(new Set(Object.values(accounts)).size, 5);
});

test('unsafe inputs and unfunded deposits or debits cannot modify balances', async () => {
  const rail = await createRail();
  for (const invalid of [undefined, 0, -1, 1.5, '10', 1n, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(rail.transfer('deposit', invalid), /positive integer/);
  }
  await assert.rejects(rail.transfer('__proto__', 1), /Unknown/);
  await assert.rejects(rail.transfer('deposit', Number.MAX_SAFE_INTEGER), /Insufficient/);
  await assert.rejects(rail.transfer('withdraw', 1), /Insufficient/);
  assert.equal(await rail.balance(), 0);
  await rail.transfer('deposit', 2);
  assert.equal(await rail.balance(), 2);
});

test('competing debits share one confirmed balance and later transfers can proceed', async () => {
  const rail = await createRail();
  await rail.transfer('deposit', 5);
  const results = await Promise.allSettled([rail.transfer('direct', 4), rail.transfer('settle', 4)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.match(results.find(result => result.status === 'rejected').reason.message, /Insufficient/);
  assert.equal(await rail.balance(), 1);
  const withdrawal = rail.transfer('withdraw', 1);
  assert.equal(await rail.balance(), 0);
  assert.equal((await withdrawal).block, 3);
});
