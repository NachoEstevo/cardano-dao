import assert from 'node:assert/strict';
import { coreToOutRef } from '@lucid-evolution/lucid';
import { waitFor } from '../yaci/network.js';
import { connect } from './network.js';
import { prepareOffers } from './offers.js';
import { authorize, open, protocolFor, readAccount, readPending } from './protocol.js';

const ref = ({ txHash, outputIndex }) => `${txHash}#${outputIndex}`;
const balance = 5_000_000n;
const amount = 3_000_000n;

async function run() {
  const network = process.argv[2] ?? 'yaci';
  if (!['yaci', 'emulator'].includes(network)) throw new RangeError('This race requires Yaci or the emulator.');
  const net = await connect(network);
  const { lucid, provider, owner, merchants } = net;
  const offers = await prepareOffers(net, network);
  const seed = owner.utxos.find(u => u.assets.lovelace >= 20_000_000n);
  assert.ok(seed, 'The owner needs a UTxO to open the shared account.');
  const protocol = protocolFor(seed, owner, lucid.config().network);
  const start = net.now();
  const period = 300_000;
  const windows = Array.from({ length: 3 }, (_, i) => ({ start: start + i * period, end: start + (i + 1) * period }));

  async function sign(wallet, build) {
    lucid.selectWallet.fromPrivateKey(wallet.privateKey);
    const tx = await build().complete({ setCollateral: 5_000_000n });
    return tx.sign.withWallet().complete();
  }

  const opening = await sign(owner, () => open(lucid, protocol, {
    seed, owner, balance, permits: offers.map((terms, i) => ({ ...terms, merchant: merchants[i], windows }))
  }));
  const openingHash = opening.toHash();
  assert.equal(await net.submit(opening.toCBOR()), openingHash);
  await waitFor('opening the account for the race', () => net.confirmed(openingHash));
  const account = await waitFor('indexed shared balance', async () =>
    (await provider.getUtxos(protocol.accountAddress)).find(u => u.txHash === openingHash && u.assets[protocol.unit] === 1n));
  assert.equal(readAccount(account).balance, balance);

  await net.refresh();
  const validFrom = net.now();
  const validTo = validFrom + 90_000;
  assert.ok(validFrom >= windows[0].start && validTo <= windows[0].end);
  const authorization = (input, permitIndex) => authorize(lucid, protocol, {
    account: input, offer: offers[permitIndex].offer, permitIndex, periodIndex: 0, validFrom, validTo
  });
  const candidates = [];
  for (const [i, merchant] of merchants.entries()) {
    const candidate = await sign(merchant, () => authorization(account, i));
    const inputs = candidate.toTransaction().body().inputs();
    const refs = Array.from({ length: inputs.len() }, (_, j) => ref(coreToOutRef(inputs.get(j))));
    assert.ok(refs.includes(ref(account)));
    candidates.push(candidate);
  }
  const hashes = candidates.map(tx => tx.toHash());
  assert.notEqual(hashes[0], hashes[1]);

  const submitted = await Promise.allSettled(candidates.map(tx => net.submit(tx.toCBOR())));
  for (const [i, result] of submitted.entries()) {
    if (result.status === 'fulfilled') assert.equal(result.value, hashes[i]);
  }
  const { winner, block } = await waitFor('confirmation of competing authorizations', async () => {
    const results = await Promise.all(hashes.map(hash => net.confirmed(hash)));
    assert.ok(results.filter(Boolean).length <= 1, 'Two spends of the same account were confirmed.');
    const winner = results.findIndex(Boolean);
    return winner >= 0 && { winner, block: results[winner].block };
  });
  const loser = 1 - winner;
  const successor = await waitFor('exactly one live shared balance output', async () => {
    const accounts = (await provider.getUtxos(protocol.accountAddress)).filter(u => u.assets[protocol.unit] === 1n);
    assert.ok(accounts.length <= 1, 'The balance NFT was duplicated.');
    return accounts.find(u => u.txHash === hashes[winner]);
  });
  const state = readAccount(successor);
  assert.equal(state.balance, balance - amount);
  assert.deepEqual(state.permits.map(permit => permit.next), winner === 0 ? [1, 0] : [0, 1]);

  const holds = await waitFor('indexed winning authorization', async () => {
    const matching = (await provider.getUtxos(protocol.pendingAddress)).filter(u => ref(readPending(u).source) === ref(account));
    return matching.length && matching;
  });
  assert.equal(holds.length, 1);
  assert.equal(holds[0].txHash, hashes[winner]);
  assert.equal(holds[0].assets.lovelace, amount);
  assert.equal(readPending(holds[0]).recipient, merchants[winner].address);
  assert.equal(await net.confirmed(hashes[loser]), null);
  assert.throws(() => authorization(successor, loser), /Insufficient available balance/);
  console.log(`Confirmed race at block=${block} winner=${hashes[winner]} unconfirmed=${hashes[loser]}`);
}

run().catch(error => {
  console.error(String(error.message).replace(/(?:ed25519|ed25519e)_sk1\w+/g, '[redacted]').slice(0, 700));
  process.exitCode = 1;
});
