import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
  CML, Emulator, coreToTxOutput, credentialToAddress, generateEmulatorAccountFromPrivateKey as account,
  getAddressDetails, utxoToCore
} from '@lucid-evolution/lucid';
import { inspect } from '../verify-signatures.js';
import { laceHandler } from './lace-http.js';
import { createLaceApi } from './lace.js';

const ada = 1_000_000n;
const hex = addr => CML.Address.from_bech32(addr).to_hex();
const paymentKey = addr => getAddressDetails(addr).paymentCredential;

function lace(privateKey) {
  return {
    async signTx(cbor, partial) {
      assert.equal(partial, true);
      const tx = CML.Transaction.from_cbor_hex(cbor);
      const hash = CML.hash_transaction(tx.body());
      const set = CML.TransactionWitnessSet.new();
      const witnesses = CML.VkeywitnessList.new();
      witnesses.add(CML.make_vkey_witness(hash, CML.PrivateKey.from_bech32(privateKey)));
      set.set_vkeywitnesses(witnesses);
      return set.to_cbor_hex();
    }
  };
}

function setup(t, { signing = true, loseFirstAck = false } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-06T12:00:00Z') });
  const merchant = account({ lovelace: 24n * ada });
  const owner = account({ lovelace: 30n * ada });
  const stake = paymentKey(account({}).address);
  owner.address = credentialToAddress('Preprod', paymentKey(owner.address), stake);
  const change = credentialToAddress('Preprod', paymentKey(account({}).address), stake);
  const chain = new Emulator([merchant, { ...merchant, assets: { lovelace: 10n * ada } }, owner]);
  const transactions = new Map();
  const submit = chain.submitTx.bind(chain);
  const beforeSubmit = [];
  let rejectNext;
  let staleTip = false;
  chain.submitTx = async cbor => {
    const tx = CML.Transaction.from_cbor_hex(cbor);
    const hash = CML.hash_transaction(tx.body()).to_hex();
    beforeSubmit.push(hash);
    if (transactions.has(hash)) return hash;
    if (rejectNext) {
      rejectNext = false;
      throw new Error('No incluido');
    }
    assert.equal(await submit(cbor), hash);
    transactions.set(hash, cbor);
    chain.awaitBlock();
    if (loseFirstAck && beforeSubmit.length === 2) throw new Error('No se recibió la respuesta del proveedor');
    return hash;
  };
  const read = async (path, args) => {
    if (path === 'tip') return [{ abs_slot: chain.slot, block_time: Math.floor(chain.now() / 1_000) - (staleTip ? 200 : 0) }];
    if (path === 'tx_cbor') return args._tx_hashes.filter(hash => transactions.has(hash))
      .map(hash => ({ tx_hash: hash, block_height: 1, cbor: transactions.get(hash) }));
    assert.equal(path, 'utxo_info');
    const rows = await Promise.all(args._utxo_refs.map(async id => {
      const [txHash, index] = id.split('#');
      const outputIndex = Number(index);
      const [live] = await chain.getUtxosByOutRef([{ txHash, outputIndex }]);
      const stored = transactions.get(txHash);
      const archived = stored && CML.Transaction.from_cbor_hex(stored).body().outputs().get(outputIndex);
      const output = live ?? (archived && coreToTxOutput(archived));
      if (!output) return;
      return { tx_hash: txHash, tx_index: outputIndex, address: output.address,
        value: output.assets.lovelace.toString(), is_spent: !live, asset_list: [] };
    }));
    return rows.filter(Boolean);
  };
  let offer;
  const records = new Map();
  const references = new Map();
  const store = {
    read: async () => offer,
    write: async (item, previous) => { assert.equal(offer?.hash ?? null, previous); offer = item; },
    remember: async (item, replace) => { if (replace || !records.has(item.hash)) records.set(item.hash, item); },
    transaction: async hash => records.get(hash),
    spend: async outRef => records.get(references.get(outRef)),
    bindSpend: async (outRef, hash) => references.set(outRef, hash)
  };
  const reopen = () => createLaceApi({ provider: chain, read, store, merchant: merchant.address,
    merchantKey: signing ? merchant.privateKey : undefined, now: () => chain.now() });
  const wallet = async () => ({ addressHex: hex(change),
    utxos: (await chain.getUtxos(owner.address)).map(utxo => utxoToCore(utxo).to_cbor_hex()) });
  return { api: reopen(), reopen, chain, wallet, transactions, beforeSubmit, merchant, owner, sign: lace(owner.privateKey).signTx,
    rejectSubmission: () => { rejectNext = true; }, setStaleTip: value => { staleTip = value; } };
}

test('Lace firma dos reservas en Preprod y después recupera sólo la futura. El comercio cobra la vigente', async t => {
  const { api, reopen, wallet, transactions, beforeSubmit, merchant, owner, sign } = setup(t, { loseFirstAck: true });
  assert.deepEqual((await api('status', {})).offer, { hash: null, status: 'missing' });
  const [offer, duplicate] = await Promise.all([api('publish', {}), api('publish', {})]);
  assert.deepEqual(offer, duplicate);
  assert.deepEqual(beforeSubmit, [offer.hash]);
  assert.deepEqual((await api('status', {})).offer, { hash: offer.hash, status: 'ready' });

  const { addressHex, utxos } = await wallet();
  const mainnet = credentialToAddress('Mainnet', paymentKey(owner.address));
  await assert.rejects(api('prepare', { action: 'fund', addressHex: hex(mainnet), utxos }), /Preprod/);
  const output = CML.TransactionUnspentOutput.from_cbor_hex(utxos[0]);
  const bogus = CML.TransactionUnspentOutput.new(CML.TransactionInput.new(
    CML.TransactionHash.from_hex('f'.repeat(64)), 0n), output.output()).to_cbor_hex();
  await assert.rejects(api('prepare', { action: 'fund', addressHex, utxos: [bogus] }), /confirmed ADA-only funds/);
  const fund = await api('prepare', { action: 'fund', ...await wallet() });
  assert.equal(fund.owner, owner.address);
  assert.equal(fund.amount, 6_000_000);
  assert.deepEqual(fund.cycles.map(c => c.amount), [3_000_000, 3_000_000]);
  const witness = await sign(fund.cbor, true);
  const pending = await api('submit', { hash: fund.hash, witness });
  assert.deepEqual(pending, { hash: fund.hash, status: 'pending' });
  assert.deepEqual(await reopen()('submit', { hash: fund.hash, witness }), pending);
  const cycleStatus = (await api('status', { funding: fund.hash })).funding;
  assert.deepEqual(cycleStatus.cycles.map(c => [c.status, c.canCollect, c.canReclaim]),
    [['available', true, false], ['future', false, true]]);
  const [first, second] = cycleStatus.cycles;
  const partialWallet = await wallet();
  await assert.rejects(api('prepare', {
    action: 'reclaim', funding: fund.hash, outputIndex: second.outputIndex,
    ...partialWallet, utxos: partialWallet.utxos.slice(0, 1)
  }), /collateral and another for the fee/);
  const reclaim = await api('prepare', { action: 'reclaim', funding: fund.hash, outputIndex: second.outputIndex, ...await wallet() });
  assert.equal(reclaim.amount, 3_000_000);
  await assert.rejects(api('submit', { hash: reclaim.hash, witness }), /Lace signature/);
  await api('submit', { hash: reclaim.hash, witness: await sign(reclaim.cbor, true) });
  await assert.rejects(api('collect', { funding: fund.hash, outputIndex: second.outputIndex }), /account holder already reclaimed/);
  const paid = await api('collect', { funding: fund.hash, outputIndex: first.outputIndex });
  const summary = await api('status', { funding: fund.hash, transaction: paid.hash });
  assert.deepEqual(summary.transaction, { hash: paid.hash, status: 'confirmed' });
  assert.deepEqual(summary.funding.cycles.map(c => [c.status, c.spend]), [
    ['spent', { hash: paid.hash, action: 'collect' }], ['spent', { hash: reclaim.hash, action: 'reclaim' }]
  ]);

  for (const [hash, signer] of [[offer.hash, merchant], [fund.hash, owner], [reclaim.hash, owner], [paid.hash, merchant]]) {
    const receipt = inspect(hash, transactions.get(hash));
    assert.deepEqual(receipt.signers, [paymentKey(signer.address).hash]);
    if ([reclaim.hash, paid.hash].includes(hash))
      assert.ok(receipt.outputs.some(output => output.address === signer.address && output.assets.lovelace === 3n * ada));
  }
  assert.equal(transactions.size, 4);
});

test('sólo libera una oferta, un fondeo o una recuperación cuando Preprod supera el TTL con su entrada viva', async t => {
  const { api, chain, wallet, sign, rejectSubmission, setStaleTip, beforeSubmit } = setup(t);
  rejectSubmission();
  const offer = await api('publish', {});
  assert.equal((await api('status', {})).offer.status, 'pending');
  chain.awaitSlot(181);
  setStaleTip(true);
  assert.equal((await api('status', {})).offer.status, 'pending');
  assert.equal((await api('publish', {})).hash, offer.hash);
  assert.equal(beforeSubmit.length, 1);
  setStaleTip(false);
  assert.equal((await api('status', {})).offer.status, 'expired');
  const fresh = await api('publish', {});
  assert.notEqual(fresh.hash, offer.hash);

  const request = { action: 'fund', ...await wallet() };
  const fund = await api('prepare', request);
  chain.awaitSlot(181);
  assert.equal((await api('status', { funding: fund.hash })).funding.status, 'expired');
  const replacement = await api('prepare', request);
  await api('submit', { hash: replacement.hash, witness: await sign(replacement.cbor, true) });
  chain.awaitSlot(910);
  const details = (await api('status', { funding: replacement.hash })).funding;
  assert.deepEqual(details.cycles.map(c => c.status), ['expired', 'available']);
  const reclaim = { action: 'reclaim', funding: replacement.hash, outputIndex: details.cycles[0].outputIndex, ...await wallet() };
  const failed = await api('prepare', reclaim);
  rejectSubmission();
  await api('submit', { hash: failed.hash, witness: await sign(failed.cbor, true) });
  const pending = await api('status', { funding: replacement.hash, transaction: failed.hash });
  assert.equal(pending.transaction.status, 'pending');
  assert.deepEqual(pending.funding.cycles[0].pending, { hash: failed.hash, action: 'reclaim' });
  assert.equal(pending.funding.cycles[0].canReclaim, false);
  chain.awaitSlot(181);
  const elapsed = await api('status', { funding: replacement.hash, transaction: failed.hash });
  assert.equal(elapsed.transaction.status, 'expired');
  assert.equal(elapsed.funding.cycles[0].canReclaim, true);
  const late = await api('prepare', reclaim);
  await api('submit', { hash: late.hash, witness: await sign(late.cbor, true) });
  const complete = await api('status', { funding: replacement.hash, transaction: late.hash });
  assert.equal(complete.transaction.status, 'confirmed');
  assert.deepEqual(complete.funding.cycles[0].spend, { hash: late.hash, action: 'reclaim' });
  assert.equal((await api('status', { transaction: failed.hash })).transaction.status, 'pending');
});

test('rechaza la publicación sin el comercio local', async t => {
  const disabled = setup(t, { signing: false });
  assert.equal((await disabled.api('status', {})).merchantEnabled, false);
  await assert.rejects(disabled.api('publish', {}), /test merchant is disabled/);
  assert.deepEqual(disabled.beforeSubmit, []);
});

test('HTTP exige el origen del servidor; rechaza JSON inválido y oculta detalles del proveedor', async () => {
  const errors = laceHandler(4186, async () => { throw new Error('detalle-privado'); });
  const request = async (origin, input) => {
    const req = Object.assign(Readable.from([Buffer.from(input)]), {
      method: 'POST', url: '/api/lace/status', headers: { host: '127.0.0.1:4186', origin, 'content-type': 'application/json' }
    });
    let result;
    await errors(req, { writeHead: status => ({ end: data => { result = { status, data }; } }) });
    return result;
  };
  const local = 'http://127.0.0.1:4186';
  assert.equal((await request('http://example.net', '{}')).status, 403);
  assert.equal((await request(local, '[]')).status, 400);
  assert.equal((await request(local, ' '.repeat(131073))).status, 413);
  const response = await request(local, '{}');
  assert.equal(response.status, 502);
  assert.doesNotMatch(response.data, /detalle-privado/);
});
