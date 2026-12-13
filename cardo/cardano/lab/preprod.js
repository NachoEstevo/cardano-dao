import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Koios, Lucid, validatorToAddress } from '@lucid-evolution/lucid';
import { query, url } from '../preprod-index.js';
import { address } from '../reserve.js';
import { action, closeOffer, cycle, funds, key, listingFor, publish, twoCycles } from './payments.js';

// Single rehearsal, fixed Preprod addresses, no user wallet and no card API.
const file = join(process.env.LOCALAPPDATA, 'Kado', 'preprod', 'lab-offer-v1.json');
const recover = process.argv[2] === 'recover';
const clock = () => Math.floor(Date.now() / 1000) * 1000;
const vault = validatorToAddress('Preprod', cycle);
const period = 900_000;
const [holder, seller] = readFileSync(0, 'utf8').trim().split(',');
const owner = { address: address(holder) };
const merchant = { address: address(seller) };
const provider = new Koios(url);
const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { vault };

function save() {
  writeFileSync(file + '.new', JSON.stringify(state, null, 2), {flag:'wx'});
  renameSync(file + '.new', file);
}

async function confirmed(hash) {
  for (let n = 0; n < 40; n++) {
    const [row] = await query('tx_info', { _tx_hashes: [hash], _scripts: true });
    if (row?.block_height && row.tx_hash === hash) {
      assert.ok(row.plutus_contracts?.every(c => c.valid_contract) ?? true);
      console.log('Confirmed', row.block_height, hash);
      return;
    }
    await delay(5000);
  }
  throw new Error('Pending confirmation. No additional transaction will be created.');
}

async function step(name, build) {
  if (!state[name]) {
    const tx = await (await build()).complete();
    const signed = await tx.sign.withWallet().complete();
    assert.ok(signed.toTransaction().body().fee() < 1_000_000n);
    state[name] = signed.toHash();
    save();
    console.log(name, state[name]);
    assert.ok(await signed.submit() === state[name]);
  }
  await confirmed(state[name]);
}

async function run() {
  assert.ok(process.argv[2] === 'run' || recover);
  assert.ok(owner.address === 'addr_test1vrl3r9qyx5cneykr8wkjcs98jv48n04da0dgwfrrmr5n8wstpfls7');
  assert.ok(merchant.address === 'addr_test1vqcpgqurwcl5ah4r4mt0nn5sdx4936gn0x5r4uneacu3c4sq7fs2u');
  assert.equal(state.vault, vault);
  assert.ok(!recover || state.publish);
  const lucid = await Lucid(provider, 'Preprod');
  async function select(secret) {
    lucid.selectWallet.fromPrivateKey(secret);
    const pure = (await lucid.wallet().getUtxos()).filter(u =>
      !u.datum && !u.datumHash && !u.scriptRef && Object.keys(u.assets).length === 1 &&
      u.assets.lovelace <= 30_000_000n);
    lucid.overrideUTxOs(pure);
    return pure;
  }
  const available = await select(seller);
  if (!state.seed) {
    const seed = available.find(u => u.assets.lovelace >= 6_000_000n);
    assert.ok(seed);
    state.seed = { txHash: seed.txHash, outputIndex: seed.outputIndex };
  }
  const config = listingFor(state.seed, merchant, 'Preprod');
  state.policy ??= config.policy;
  assert.equal(state.policy, config.policy);
  await step('publish', () => {
    const seed = available.find(u => u.txHash === state.seed.txHash && u.outputIndex === state.seed.outputIndex);
    assert.ok(seed);
    return publish(lucid, seed, merchant, config);
  });
  if (state.close) return confirmed(state.close);
  const currentOffer = async () => {
    const refs = (await provider.getUtxos(config.listing)).filter(u =>
      u.txHash === state.publish && u.assets[config.unit] === 1n);
    assert.equal(refs.length, 1);
    return refs[0];
  };
  if (!recover || state.fund) {
    await select(holder);
    await step('fund', () => {
      state.start = clock() - 30_000;
      return twoCycles(lucid, vault, owner, merchant, config.policy, state.start, period);
    });
    const reserve = async index => {
      const u = (await provider.getUtxos(vault)).find(row =>
        row.txHash === state.fund && row.outputIndex === index);
      assert.ok(u && u.address === vault && u.assets.lovelace === funds.lovelace);
      return u;
    };
    const reclaim = async index => {
      const from = state.start + index * period;
      const now = clock();
      assert.ok(now < from || now >= from + period,
        'Wait until expiry to recover the current cycle');
      const tx = lucid.newTx().collectFrom([await reserve(index)], action(1))
        .attach.SpendingValidator(cycle).addSignerKey(key(owner))
        .pay.ToAddress(owner.address, funds);
      return now < from ? tx.validTo(from) : tx.validFrom(from + period).validTo(now + period);
    };
    await step('cancel', () => reclaim(1));
    if ((recover && !state.collect) || state.refund) {
      await select(holder);
      await step('refund', () => reclaim(0));
    } else {
      await select(seller);
      await step('collect', async () => {
        const now = clock();
        assert.ok(now + 120_000 < state.start + period, 'Use recover after expiry');
        return lucid.newTx().collectFrom([await reserve(0)], action(0))
          .readFrom([await currentOffer()]).attach.SpendingValidator(cycle)
          .addSignerKey(key(merchant)).validFrom(state.start).validTo(state.start + period)
          .pay.ToAddress(merchant.address, funds);
      });
    }
  }
  await select(seller);
  await step('close', async () => closeOffer(lucid, await currentOffer(), merchant, config));
}

run().catch(error => {
  const message = String(error.message).replace(/ed25519_sk\w+/g, '[redacted]');
  console.error(message.slice(0, 320));
  process.exitCode = 1;
});
