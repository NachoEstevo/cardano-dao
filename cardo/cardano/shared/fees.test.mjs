import assert from 'node:assert/strict';
import test from 'node:test';
import { Emulator, Lucid, generateEmulatorAccountFromPrivateKey, validatorToScriptHash } from '@lucid-evolution/lucid';
import { action, key, listingFor, publish } from '../lab/payments.js';
import { authorize, capture, close, open, protocolFor, readAccount, reclaim, revoke, withdraw } from './protocol.js';
import { addScriptReferenceOutput, publishScriptReference, recoverScriptReference, useScriptReference } from './fees.js';

const network = 'Custom';
const ada = 1_000_000n;
const initialFunds = { lovelace: 150n * ada };
const collateral = { lovelace: 10n * ada };
const rejected = /failed script execution Spend\[\d+\]/i;
const poolUses = ['withdraw', 'authorizeA', 'authorizeB', 'revoke', 'close'];
const holdUses = ['capture', 'reclaim'];

async function trial(wallets, referenceMode, checkNegatives = false) {
  const [owner, merchantA, merchantB, sponsor] = wallets;
  const chain = new Emulator(wallets.flatMap(wallet => [wallet, { address: wallet.address, assets: collateral }]));
  chain.time = Date.parse('2026-12-06T12:00:00Z');
  const lucid = await Lucid(chain, network);
  const select = wallet => lucid.selectWallet.fromPrivateKey(wallet.privateKey);
  const fee = {};
  const bytes = {};

  async function submit(name, built, reference) {
    const tx = await (await built.complete()).sign.withWallet().complete();
    const hash = tx.toHash();
    const ledger = tx.toTransaction();
    fee[name] = Number(ledger.body().fee());
    bytes[name] = tx.toCBOR().length / 2;
    if (reference) {
      const refs = ledger.body().reference_inputs();
      assert.ok(Array.from({ length: refs.len() }, (_, i) => refs.get(i)).some(input =>
        input.transaction_id().to_hex() === reference.txHash && Number(input.index()) === reference.outputIndex));
      assert.equal(ledger.witness_set().plutus_v3_scripts()?.len() ?? 0, 0, 'The inline witness must be absent');
    } else if ([...poolUses, ...holdUses].includes(name)) {
      assert.equal(ledger.witness_set().plutus_v3_scripts()?.len(), 1, 'Baseline must contain its script');
    }
    assert.equal(await tx.submit(), hash);
    chain.awaitBlock();
    return hash;
  }

  async function publishedOffer(merchant, name) {
    select(merchant);
    const [seed] = await lucid.wallet().getUtxos();
    const listing = listingFor(seed, merchant, network);
    await submit(name, publish(lucid, seed, merchant, listing));
    return { merchant, policy: listing.policy, offer: await lucid.utxoByUnit(listing.unit) };
  }

  async function outputAt(address, hash, fields) {
    const matches = (await lucid.utxosAt(address)).filter(utxo => utxo.txHash === hash && fields(utxo));
    assert.equal(matches.length, 1);
    return matches[0];
  }

  const offers = [await publishedOffer(merchantA, 'offerA'), await publishedOffer(merchantB, 'offerB')];
  select(owner);
  const seed = (await lucid.wallet().getUtxos()).find(utxo => utxo.assets.lovelace === initialFunds.lovelace);
  const protocol = protocolFor(seed, owner, network);
  async function findReference(wallet, script, hash) {
    return outputAt(wallet.address, hash, utxo => utxo.scriptRef && validatorToScriptHash(utxo.scriptRef) === validatorToScriptHash(script));
  }

  let holdRef;
  let accountRef;
  if (referenceMode) {
    select(sponsor);
    const hash = await submit('holdPublish', publishScriptReference(lucid, protocol.pendingValidator, sponsor.address));
    holdRef = await findReference(sponsor, protocol.pendingValidator, hash);
  } else chain.awaitBlock();

  const start = chain.now();
  const windows = Array.from({ length: 3 }, (_, i) => ({ start: start + i * 300_000, end: start + (i + 1) * 300_000 }));
  const range = { validFrom: windows[0].start, validTo: windows[0].end };
  select(owner);
  const opening = open(lucid, protocol, { seed, owner, permits: offers.map(offer => ({ ...offer, windows })), balance: 8n * ada });
  const opened = await submit('open', referenceMode ? addScriptReferenceOutput(opening, protocol.accountValidator, owner.address) : opening);
  if (referenceMode) accountRef = await findReference(owner, protocol.accountValidator, opened);

  const current = () => lucid.utxoByUnit(protocol.unit);
  const withRef = (builder, script, reference) => reference ? useScriptReference(builder, script, reference) : builder;
  const pool = (name, builder) => submit(name, withRef(builder, protocol.accountValidator, accountRef), accountRef);
  const hold = (name, builder) => submit(name, withRef(builder, protocol.pendingValidator, holdRef), holdRef);
  const withdrawn = await pool('withdraw', withdraw(lucid, protocol, { account: await current(), amount: 2n * ada, recipient: owner.address }));
  await outputAt(owner.address, withdrawn, utxo => utxo.assets.lovelace === 2n * ada);

  select(merchantA);
  const authA = await pool('authorizeA', authorize(lucid, protocol, { account: await current(), permitIndex: 0, periodIndex: 0, offer: offers[0].offer, ...range }));
  const pendingA = await outputAt(protocol.pendingAddress, authA, utxo => utxo.assets.lovelace === 3n * ada);
  select(owner);
  await pool('revoke', revoke(lucid, protocol, { account: await current(), permitIndex: 0 }));
  assert.equal(readAccount(await current()).permits[0].revoked, true);
  select(merchantB);
  const authB = await pool('authorizeB', authorize(lucid, protocol, { account: await current(), permitIndex: 1, periodIndex: 0, offer: offers[1].offer, ...range }));
  const pendingB = await outputAt(protocol.pendingAddress, authB, utxo => utxo.assets.lovelace === 3n * ada);
  assert.equal(readAccount(await current()).balance, 0n);

  select(merchantA);
  if (checkNegatives) {
    assert.throws(() => useScriptReference(lucid.newTx(), protocol.pendingValidator, accountRef), TypeError);
    assert.throws(() => useScriptReference(lucid.newTx(), protocol.pendingValidator, pendingA), TypeError);
    const redirected = capture(lucid, protocol, { pending: pendingA, recipient: owner.address, ...range });
    await assert.rejects(useScriptReference(redirected, protocol.pendingValidator, holdRef).complete(), rejected);
    const batch = lucid.newTx().collectFrom([pendingA], action(0, 0n)).collectFrom([pendingB], action(0, 1n))
      .addSignerKey(key(merchantA)).addSignerKey(key(merchantB)).validFrom(range.validFrom).validTo(range.validTo)
      .pay.ToAddress(merchantA.address, { lovelace: 3n * ada }).pay.ToAddress(merchantB.address, { lovelace: 3n * ada });
    await assert.rejects(useScriptReference(batch, protocol.pendingValidator, holdRef).complete(), rejected);
    assert.equal((await lucid.utxosAt(protocol.pendingAddress)).length, 2);
  }
  const captured = await hold('capture', capture(lucid, protocol, { pending: pendingA, ...range }));
  await outputAt(merchantA.address, captured, utxo => utxo.assets.lovelace === 3n * ada);

  select(owner);
  const closed = await pool('close', close(lucid, protocol, { account: await current(), recipient: owner.address }));
  await outputAt(owner.address, closed, utxo => utxo.assets.lovelace === 3_500_000n);
  assert.deepEqual(await lucid.utxosAt(protocol.accountAddress), []);
  chain.awaitSlot((windows[0].end - chain.now()) / 1000);
  const reclaimed = await hold('reclaim', reclaim(lucid, protocol, { pending: pendingB, recipient: owner.address, validFrom: windows[0].end }));
  await outputAt(owner.address, reclaimed, utxo => utxo.assets.lovelace === 3n * ada);
  assert.deepEqual(await lucid.utxosAt(protocol.pendingAddress), []);

  if (referenceMode) {
    const recoveredPool = await submit('poolRecovery', recoverScriptReference(lucid, accountRef));
    await outputAt(owner.address, recoveredPool, utxo => utxo.assets.lovelace === accountRef.assets.lovelace - BigInt(fee.poolRecovery));
    select(sponsor);
    const recoveredHold = await submit('holdRecovery', recoverScriptReference(lucid, holdRef));
    await outputAt(sponsor.address, recoveredHold, utxo => utxo.assets.lovelace === holdRef.assets.lovelace - BigInt(fee.holdRecovery));
  }
  return { fee, bytes, poolDeposit: Number(accountRef?.assets.lovelace ?? 0n), holdDeposit: Number(holdRef?.assets.lovelace ?? 0n) };
}

const median = values => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
const sum = values => values.reduce((result, value) => result + value, 0);

test('reference scripts lower signed transaction fees without changing settlement', async () => {
  const pairs = [];
  for (let i = 0; i < 5; i++) {
    const wallets = Array.from({ length: 4 }, () => generateEmulatorAccountFromPrivateKey(initialFunds));
    pairs.push({ baseline: await trial(wallets, false), reference: await trial(wallets, true, i === 0) });
  }
  const comparisons = [...poolUses, ...holdUses].map(operation => {
    const savings = pairs.map(({ baseline, reference }) => baseline.fee[operation] - reference.fee[operation]);
    assert.ok(Math.min(...savings) > 0, `${operation} must save fees on every pair`);
    return {
      operation,
      inlineFee: median(pairs.map(({ baseline }) => baseline.fee[operation])),
      referenceFee: median(pairs.map(({ reference }) => reference.fee[operation])),
      saving: median(savings), savingRange: [Math.min(...savings), Math.max(...savings)],
      inlineBytes: median(pairs.map(({ baseline }) => baseline.bytes[operation])),
      referenceBytes: median(pairs.map(({ reference }) => reference.bytes[operation]))
    };
  });
  const poolCost = median(pairs.map(({ baseline, reference }) => reference.fee.open - baseline.fee.open + reference.fee.poolRecovery));
  const holdCost = median(pairs.map(({ reference }) => reference.fee.holdPublish + reference.fee.holdRecovery));
  const totalSaving = group => sum(comparisons.filter(item => group.includes(item.operation)).map(item => item.saving));
  console.log(JSON.stringify({
    pairs: pairs.length, comparisons, poolCost, holdCost,
    poolNetSaving: totalSaving(poolUses) - poolCost, holdNetSavingForTwoUses: totalSaving(holdUses) - holdCost,
    poolDeposit: median(pairs.map(({ reference }) => reference.poolDeposit)),
    holdDeposit: median(pairs.map(({ reference }) => reference.holdDeposit)),
    poolSetup: median(pairs.map(({ baseline, reference }) => reference.fee.open - baseline.fee.open)),
    poolRecovery: median(pairs.map(({ reference }) => reference.fee.poolRecovery)),
    holdPublish: median(pairs.map(({ reference }) => reference.fee.holdPublish)),
    holdRecovery: median(pairs.map(({ reference }) => reference.fee.holdRecovery))
  }, null, 2));
  assert.ok(totalSaving(poolUses) > poolCost, 'Five pool spends must cover deployment and recovery fees');
});
