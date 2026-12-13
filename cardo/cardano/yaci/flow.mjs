import assert from 'node:assert/strict';
import { CML, coreToOutRef, validatorToAddress } from '@lucid-evolution/lucid';
import { action, closeOffer, cycle, funds, inline, key, listingFor, none, price, publish, twoCycles } from '../lab/payments.js';
import { connectYaci, json, network, topupLovelace, waitFor } from './network.js';

const ref = ({ txHash, outputIndex }) => `${txHash}#${outputIndex}`;
const refs = list => Array.from({ length: list?.len() ?? 0 }, (_, i) => ref(coreToOutRef(list.get(i))));
const total = utxos => utxos.reduce((sum, u) => sum + u.assets.lovelace, 0n);

function verifyWitness(tx, hash, wallet) {
  assert.equal(CML.hash_transaction(tx.body()).to_hex(), hash);
  assert.equal(tx.is_valid(), true);
  const witnesses = tx.witness_set();
  const keys = witnesses.vkeywitnesses();
  assert.equal(witnesses.bootstrap_witnesses()?.len() ?? 0, 0);
  assert.equal(keys?.len(), 1, 'Each step requires a single wallet signature');
  const witness = keys.get(0);
  assert.equal(witness.vkey().hash().to_hex(), key(wallet));
  assert.ok(witness.vkey().verify(Buffer.from(hash, 'hex'), witness.ed25519_signature()));
  const signers = tx.body().required_signers();
  if (signers) {
    assert.equal(signers.len(), 1);
    assert.equal(signers.get(0).to_hex(), key(wallet));
  }
}

async function run() {
  const { lucid, provider, topup, slotConfig, indexer } = await connectYaci();

  async function step(name, wallet, build) {
    try {
      lucid.selectWallet.fromPrivateKey(wallet.privateKey);
      const signed = await (await build().complete()).sign.withWallet().complete();
      const hash = signed.toHash();
      const tx = signed.toTransaction();
      verifyWitness(tx, hash, wallet);
      assert.equal(await signed.submit(), hash, 'Submitted hash must match the signed body hash');
      const row = await waitFor(name + ' ' + hash,
        () => json(indexer, '/txs/' + hash, { pending404: true }));
      assert.equal(row.hash, hash);
      assert.ok(Number.isSafeInteger(row.block_height) && row.block_height > 0 && Number.isSafeInteger(row.slot));
      assert.equal(row.invalid, false);
      const body = tx.body();
      assert.equal(BigInt(row.fees), body.fee());
      const indexedRefs = inputs => inputs.map(u => `${u.tx_hash}#${u.output_index}`).sort();
      assert.deepEqual(indexedRefs(row.inputs), refs(body.inputs()).sort());
      assert.deepEqual(indexedRefs(row.reference_inputs), refs(body.reference_inputs()).sort());
      console.log(`${name} block=${row.block_height} slot=${row.slot} tx=${hash}`);
      return { hash, slot: row.slot, body, fee: body.fee() };
    } catch (error) {
      throw new Error(`${name}: ${error.message}`);
    }
  }

  async function matching(address, hash) {
    return (await provider.getUtxos(address)).filter(u => u.txHash === hash);
  }

  async function remaining(address, hash, expected) {
    await waitFor(`live outputs of ${hash}`, async () => {
      const found = (await matching(address, hash)).map(ref).sort();
      return found.length === expected.length && expected.every((id, i) => found[i] === id);
    });
  }

  async function payment(address, hash) {
    await waitFor(`credit of ${price} lovelace in ${hash}`, async () =>
      (await matching(address, hash)).some(u => u.assets.lovelace === price && Object.keys(u.assets).length === 1));
  }

  const merchant = await topup();
  const owner = await topup();
  assert.notEqual(key(owner), key(merchant));
  assert.equal(price, 3_000_000n);

  const seed = merchant.utxos.find(u => u.assets.lovelace >= 10_000_000n);
  assert.ok(seed, 'The merchant needs an output of at least 10 ADA');
  const config = listingFor(seed, merchant, network);
  const vault = validatorToAddress(network, cycle);
  const issued = await step('publish', merchant, () => publish(lucid, seed, merchant, config));
  assert.ok(refs(issued.body.inputs()).includes(ref(seed)));
  const policy = CML.ScriptHash.from_hex(config.policy);
  const token = CML.AssetName.from_hex(config.unit.slice(config.policy.length));
  assert.equal(issued.body.mint()?.get(policy, token), 1n);
  const [offer, ...extraOffers] = await waitFor('oferta indexada', async () => {
    const found = await matching(config.listing, issued.hash);
    return found.length > 0 && found;
  });
  assert.equal(extraOffers.length, 0);
  assert.deepEqual(offer.assets, { lovelace: 4_000_000n, [config.unit]: 1n });
  assert.equal(offer.datum, inline([price, none, none]).value);

  const startSlot = issued.slot;
  const periodSlots = Math.ceil(300_000 / slotConfig.slotLength);
  const cutoffSlot = startSlot + periodSlots;
  const start = lucid.slotToUnixTime(startSlot);
  const period = periodSlots * slotConfig.slotLength;
  const cutoff = lucid.slotToUnixTime(cutoffSlot);
  const funded = await step('fund', owner, () => twoCycles(lucid, vault, owner, merchant, config.policy, start, period));
  const cycles = await waitFor('both funded cycles', async () => {
    const found = await matching(vault, funded.hash);
    return found.length >= 2 && found.sort((a, b) => a.outputIndex - b.outputIndex);
  });
  assert.equal(cycles.length, 2);
  const [current, future] = cycles;
  const cycleRefs = cycles.map(ref);
  const spentCycles = body => refs(body.inputs()).filter(id => cycleRefs.includes(id));
  for (const [i, output] of cycles.entries()) {
    assert.deepEqual(output.assets, { lovelace: 3_000_000n });
    assert.equal(output.datum, inline([
      key(owner), key(merchant), config.policy, price, BigInt(start + i * period), BigInt(start + (i + 1) * period)
    ]).value);
  }

  const cancelled = await step('recover future cycle', owner, () => lucid.newTx().collectFrom([future], action(1))
    .attach.SpendingValidator(cycle).addSignerKey(key(owner)).validTo(cutoff)
    .pay.ToAddress(owner.address, funds));
  assert.deepEqual(spentCycles(cancelled.body), [ref(future)]);
  assert.deepEqual(refs(cancelled.body.reference_inputs()), []);
  assert.equal(cancelled.body.ttl(), BigInt(cutoffSlot));
  assert.ok(cancelled.slot < cutoffSlot);
  await payment(owner.address, cancelled.hash);
  await remaining(vault, funded.hash, [ref(current)]);

  const paid = await step('collect current cycle', merchant, () => lucid.newTx().collectFrom([current], action(0))
    .readFrom([offer]).attach.SpendingValidator(cycle).addSignerKey(key(merchant)).validFrom(start).validTo(cutoff)
    .pay.ToAddress(merchant.address, funds));
  assert.deepEqual(spentCycles(paid.body), [ref(current)]);
  assert.deepEqual(refs(paid.body.reference_inputs()), [ref(offer)]);
  assert.ok(!refs(paid.body.inputs()).includes(ref(offer)));
  assert.equal(paid.body.validity_interval_start(), BigInt(startSlot));
  assert.equal(paid.body.ttl(), BigInt(cutoffSlot));
  assert.ok(paid.slot >= startSlot && paid.slot < cutoffSlot && paid.slot >= cancelled.slot);
  await payment(merchant.address, paid.hash);
  await remaining(vault, funded.hash, []);
  await remaining(config.listing, issued.hash, [ref(offer)]);

  const closed = await step('close offer', merchant, () => closeOffer(lucid, offer, merchant, config));
  assert.ok(refs(closed.body.inputs()).includes(ref(offer)));
  assert.equal(closed.body.mint()?.get(policy, token), -1n);
  await remaining(config.listing, issued.hash, []);

  const expected = [
    [owner, topupLovelace - price - funded.fee - cancelled.fee],
    [merchant, topupLovelace + price - issued.fee - paid.fee - closed.fee]
  ];
  for (const [wallet, balance] of expected) {
    await waitFor('final balance of ' + wallet.address, async () => {
      const utxos = await provider.getUtxos(wallet.address);
      return total(utxos) === balance && utxos.every(u => Object.keys(u.assets).length === 1);
    });
  }
  console.log(`Verified lovelace balances · holder=${expected[0][1]} merchant=${expected[1][1]}`);
}

run().catch(error => {
  console.error(String(error.message).replace(/(?:ed25519|ed25519e)_sk1\w+/g, '[redacted]').slice(0, 700));
  process.exitCode = 1;
});
