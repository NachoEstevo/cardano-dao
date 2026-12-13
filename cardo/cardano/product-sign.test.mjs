import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CML, Emulator, Lucid, generateEmulatorAccountFromPrivateKey as account, getAddressDetails
} from '@lucid-evolution/lucid';
import { connect, prepare, signOnce } from '../web/checkout.js';
import { createWalletApi } from './wallet-api.js';
import { committedVault, matches, useTx } from './committed.js';
import { planTerms } from './plan.js';
import { verifyOnPreprod, verifySignatures } from './verify-signatures.js';

test('checkout · una firma CIP-30 fondea dos renovaciones que se cobran sin el titular', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-03T14:00:00Z') });
  const owner = account({ lovelace: 30_000_000n });
  const operator = account({ lovelace: 50_000_000n });
  const attestor = account({});
  const provider = new Emulator([owner, operator]);
  const roles = { owner: owner.address, operator: operator.address, attestor: attestor.address };
  const backend = createWalletApi({ provider, ...roles, now: () => provider.now() });
  const send = (path, body) => backend('/api/wallet/' + path, body);

  // Only the emulated extension can produce the holder's witness.
  const calls = [];
  const collections = [];
  let funding;
  const wallet = await connect({ enable: async () => ({
    getNetworkId: async () => 0,
    getNetworkMagic: async () => 1,
    getChangeAddress: async () => CML.Address.from_bech32(owner.address).to_hex(),
    signTx: async (cbor, partial) => {
      const hash = CML.hash_transaction(CML.Transaction.from_cbor_hex(cbor).body());
      calls.push(['signTx', hash.to_hex(), partial]);
      const keys = CML.VkeywitnessList.new();
      keys.add(CML.make_vkey_witness(hash, CML.PrivateKey.from_bech32(owner.privateKey)));
      const witnesses = CML.TransactionWitnessSet.new();
      witnesses.set_vkeywitnesses(keys);
      return witnesses.to_cbor_hex();
    },
    submitTx: async signed => {
      calls.push(['submitTx']);
      funding = { cbor: signed, hash: CML.hash_transaction(CML.Transaction.from_cbor_hex(signed).body()).to_hex() };
      return provider.submitTx(signed);
    }
  }) });

  const request = { action: 'plan', merchantId: 'cursor', amountCents: 2000,
    totalMonths: 3, purchaseId: 'ab'.repeat(16) };
  const quote = await prepare(wallet, request, send);
  const remember = hash => calls.push(['remember', hash]);
  assert.equal(await signOnce(wallet, quote, false, remember, send, () => calls.push(['requested'])), true);
  provider.awaitBlock();
  const expectedCalls = [['requested'], ['signTx', quote.hash, true], ['remember', quote.hash], ['submitTx']];
  assert.deepEqual(calls, expectedCalls);
  assert.equal(quote.amount, '6000000');
  assert.deepEqual(quote.cycles.map(c => c.cycle), [2, 3]);

  const terms = planTerms({ ...request, ...roles, start: quote.start });
  const locked = await provider.getUtxos(committedVault);
  assert.equal(locked.length, 2);
  const inputs = quote.cycles.map(({ outputIndex }, i) => {
    const input = locked.find(u => u.txHash === quote.hash && u.outputIndex === outputIndex);
    assert.ok(input && matches(input, terms[i]));
    return input;
  });

  const lucid = await Lucid(provider, 'Custom');
  lucid.selectWallet.fromPrivateKey(operator.privateKey);
  // The operator supplies its own fees and collateral for each collection.
  const split = await lucid.newTx().pay.ToAddress(operator.address, { lovelace: 8_000_000n }).complete();
  await (await split.sign.withWallet().complete()).submit();
  provider.awaitBlock();
  const keyHash = a => getAddressDetails(a.address).paymentCredential.hash;
  for (const [i, cycle] of terms.entries()) {
    if (provider.now() < cycle.start) provider.awaitSlot((cycle.start - provider.now()) / 1000);
    const tx = await useTx(lucid, inputs[i], cycle, 'Collect', provider.now(), cycle.deadline).complete();
    const signed = await tx.sign.withWallet().sign.withPrivateKey(attestor.privateKey).complete();
    const keys = CML.Transaction.from_cbor_hex(signed.toCBOR()).witness_set().vkeywitnesses();
    const signers = Array.from({ length: keys.len() }, (_, j) => keys.get(j).vkey().hash().to_hex());
    assert.deepEqual(signers.sort(), [keyHash(operator), keyHash(attestor)].sort());
    const hash = await signed.submit();
    collections.push({ hash, cbor: signed.toCBOR() });
    provider.awaitBlock();
    const outputs = await provider.getUtxos(operator.address);
    assert.equal(outputs.filter(u => u.txHash === hash && u.assets.lovelace === 3_000_000n).length, 1);
    const remaining = await provider.getUtxos(committedVault);
    assert.deepEqual(remaining.map(u => u.outputIndex), inputs.slice(i + 1).map(u => u.outputIndex));
    assert.deepEqual(calls, expectedCalls);
  }
  const proof = verifySignatures(funding, collections);
  assert.equal(proof.ownerSignatures, 1);
  assert.deepEqual(proof.renewals.map(c => c.ownerSignatures), [0, 0]);
  assert.throws(() => verifySignatures(funding, collections.toReversed()), /Incorrect renewal output/);
  assert.throws(() => verifySignatures(funding, collections.slice(1)), /A renewal remains unverified/);
  assert.throws(() => verifySignatures({ ...funding, hash: 'aa'.repeat(32) }, collections), /hash/);
  const rows = [funding, ...collections].map(({hash, cbor}) => ({ tx_hash:hash, block_height:42, cbor }));
  const hashes = rows.map(row => row.tx_hash);
  assert.deepEqual(await verifyOnPreprod(hashes, async (path, args) => {
    assert.equal(path, 'tx_cbor');
    assert.deepEqual(args, { _tx_hashes:hashes });
    return rows.toReversed();
  }), proof);
  await assert.rejects(verifyOnPreprod(hashes, async () => rows.slice(1)), /Missing Preprod transaction/);
  await assert.rejects(verifyOnPreprod([funding.hash, funding.hash], assert.fail), /Supply funding and each collection in cycle order/);
});
