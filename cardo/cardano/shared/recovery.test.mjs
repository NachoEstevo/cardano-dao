import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CML, Emulator, Lucid, generateEmulatorAccountFromPrivateKey } from '@lucid-evolution/lucid';
import { listingFor, publish } from '../lab/payments.js';
import { authorize, open, protocolFor } from './protocol.js';
import { prepareRecovery } from './recovery.js';

const network = 'Custom';
const command = fileURLToPath(new URL('./recovery.js', import.meta.url));
const execute = promisify(execFile);
const ref = ({ txHash, outputIndex }) => `${txHash}#${outputIndex}`;

async function prepareFixture(t) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-06T12:00:00Z') });
  const owner = generateEmulatorAccountFromPrivateKey({ lovelace: 100_000_000n });
  const merchant = generateEmulatorAccountFromPrivateKey({ lovelace: 100_000_000n });
  const provider = new Emulator([owner, merchant]);
  const lucid = await Lucid(provider, network);
  const submit = async builder => {
    const tx = await builder.complete();
    const signed = await tx.sign.withWallet().complete();
    await signed.submit();
    provider.awaitBlock();
  };
  lucid.selectWallet.fromPrivateKey(merchant.privateKey);
  const [offerSeed] = await lucid.wallet().getUtxos();
  const listing = listingFor(offerSeed, merchant, network);
  await submit(publish(lucid, offerSeed, merchant, listing));
  const offer = await provider.getUtxoByUnit(listing.unit);
  const start = provider.now();
  const windows = Array.from({ length: 3 }, (_, i) => ({ start: start + i * 300_000, end: start + (i + 1) * 300_000 }));

  lucid.selectWallet.fromPrivateKey(owner.privateKey);
  const [seed] = await lucid.wallet().getUtxos();
  const protocol = protocolFor(seed, owner, network);
  await submit(open(lucid, protocol, {
    seed, owner, balance: 8_000_000n, permits: [{ merchant, offer, policy: listing.policy, windows }]
  }));

  lucid.selectWallet.fromPrivateKey(merchant.privateKey);
  await submit(authorize(lucid, protocol, {
    account: await provider.getUtxoByUnit(protocol.unit), permitIndex: 0, periodIndex: 0,
    offer, validFrom: start, validTo: windows[0].end
  }));
  const account = await provider.getUtxoByUnit(protocol.unit);
  const [pending] = await provider.getUtxos(protocol.pendingAddress);
  return { owner, provider, protocol, account, pending, seed, end: windows[0].end };
}

function ownerWitness(owner, hash) {
  const witnesses = CML.VkeywitnessList.new();
  witnesses.add(CML.make_vkey_witness(CML.TransactionHash.from_hex(hash), CML.PrivateKey.from_bech32(owner.privateKey)));
  const set = CML.TransactionWitnessSet.new();
  set.set_vkeywitnesses(witnesses);
  return set.to_cbor_hex();
}

test('construye y ensambla cierre y recuperación desde la red con firma externa', async t => {
  const { owner, provider, protocol, account, pending, seed, end } = await prepareFixture(t);
  const context = { lucid: await Lucid(provider, network), provider, now: () => provider.now() };
  const args = { owner: owner.address, seed: ref(seed) };
  const recovery = action => ({ ...args, action, reference: ref(action === 'close' ? account : pending) });
  const directory = await mkdtemp(join(tmpdir(), 'kado-recovery-test-'));
  const quoteFile = join(directory, 'quote.json');
  const witnessFile = join(directory, 'witness.hex');
  t.after(async () => {
    await Promise.all([quoteFile, witnessFile].map(path => unlink(path).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    })));
    await rmdir(directory);
  });

  async function signExternallyAndSubmit(quote) {
    const unsigned = CML.Transaction.from_cbor_hex(quote.cbor);
    assert.equal(unsigned.witness_set().vkeywitnesses()?.len() ?? 0, 0);
    assert.equal(String(unsigned.body().fee()), quote.fee);
    assert.ok(BigInt(quote.fee) > 0n);
    await Promise.all([
      writeFile(quoteFile, JSON.stringify(quote)), writeFile(witnessFile, ownerWitness(owner, quote.hash))
    ]);
    const { stdout } = await execute(process.execPath, [command, 'assemble', quoteFile, witnessFile]);
    assert.equal(await provider.submitTx(stdout.trim()), quote.hash);
    provider.awaitBlock();
    assert.ok((await provider.getUtxos(owner.address)).some(utxo =>
      utxo.txHash === quote.hash && utxo.assets.lovelace === BigInt(quote.amount)));
  }

  await assert.rejects(prepareRecovery(context, recovery('reclaim')), /has not expired/);
  const closed = await prepareRecovery(context, recovery('close'));
  assert.equal(closed.amount, '8500000');
  await signExternallyAndSubmit(closed);
  assert.deepEqual(await provider.getUtxos(protocol.accountAddress), []);
  assert.deepEqual(await provider.getUtxos(protocol.pendingAddress), [pending]);

  provider.awaitSlot((end - provider.now()) / 1000);
  const reclaimed = await prepareRecovery(context, recovery('reclaim'));
  assert.equal(reclaimed.amount, '3000000');
  await signExternallyAndSubmit(reclaimed);
  assert.deepEqual(await provider.getUtxos(protocol.pendingAddress), []);
  await assert.rejects(prepareRecovery(context, recovery('reclaim')), /no longer available/);
});
