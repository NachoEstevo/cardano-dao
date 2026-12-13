import assert from 'node:assert/strict';
import test from 'node:test';
import { CML, credentialToAddress, datumToHash } from '@lucid-evolution/lucid';
import { committedVault } from './committed.js';
import { planTerms } from './plan.js';
import { planStatus } from './plan-status.js';
import { planActivity } from './plan-activity.js';

const address = digit => credentialToAddress('Preprod', { type: 'Key', hash: digit.repeat(56) });
const roles = { operator: address('1'), attestor: address('2') };
const owner = address('3');
const start = Date.parse('2026-12-03T14:00:00Z');
const funding = 'ab'.repeat(32);

test('un gasto requiere evidencia de la salida, el destinatario, el valor y la rama del contrato', async () => {
  const { status, input } = fixture();
  const state = await status();
  for (const action of [0, 1]) {
    const tx = '37'.repeat(32);
    const to = action === 0 ? roles.operator : owner;
    const row = { tx_hash: tx, outputs: [{ payment_addr: { bech32: to }, value: '3000000' }],
      plutus_contracts: [{ address: committedVault, valid_contract: true, spends_input: { tx_hash: funding, tx_index: 0 },
        input: { redeemer: { purpose: 'spend', datum: { value: { constructor: action } } } } }] };
    const body = { ...input, refunds: action ? { 0: { hash: tx } } : {} };
    const run = async result => (await planActivity(state, body, {
      ...roles, candidate: () => action === 0 ? tx : undefined,
      read: async (path, args) => {
        assert.equal(path, 'tx_info');
        assert.deepEqual(args, { _inputs: true, _scripts: true, _tx_hashes: [tx] });
        return [result];
      }
    })).cycles[0];
    assert.equal((await run(row)).outcome, action ? 'RECLAIMED' : 'COLLECTED');
    for (const change of [
      r => r.plutus_contracts[0].valid_contract = false,
      r => r.plutus_contracts[0].spends_input.tx_index = 1,
      r => r.plutus_contracts[0].input.redeemer.datum.value.constructor = 1 - action,
      r => r.outputs[0].payment_addr.bech32 = 'other',
      r => r.outputs[0].value = '2999999'
    ]) {
      const wrong = structuredClone(row);
      change(wrong);
      assert.equal((await run(wrong)).outcome, undefined);
    }
  }
});

function fixture(totalMonths = 3) {
  const input = { funding, addressHex: CML.Address.from_bech32(owner).to_hex(), merchantId: 'cursor',
    amountCents: 2000, totalMonths, start, purchaseId: 'ad'.repeat(16) };
  const terms = planTerms({ ...input, ...roles, owner });
  const rows = terms.map(({ datum, lovelace }, tx_index) => ({
    tx_hash: funding, tx_index, address: committedVault, value: String(lovelace),
    inline_datum: { bytes: datum }, datum_hash: datumToHash(datum), asset_list: [],
    block_height: 40, block_time: start / 1000, is_spent: tx_index === 0
  }));
  const tip = { block_height: 42, block_time: start / 1000 + 60 };
  const calls = [];
  const read = async (path, body) => {
    calls.push([path, body]);
    return path === 'tip' ? [tip] : rows;
  };
  const status = (options = {}) => planStatus(input, { ...roles, read, now: () => start + 60_000, ...options });
  return { input, terms, rows, tip, calls, status };
}

for (const months of [2, 3, 6]) {
  test('plan de ' + months + ' meses consulta todas las renovaciones juntas, aun si hubo gastos', async () => {
    const { terms, rows, calls, status } = fixture(months);
    rows.reverse();
    assert.deepEqual(await status(), { state: 'CONFIRMED', depth: 3,
      cycles: terms.map(({ cycle, start, authEnd, deadline }, i) =>
        ({ cycle, start, authEnd, deadline, outputIndex: i, spent: i === 0 })) });
    assert.deepEqual(calls, [['tip', undefined], ['utxo_info', {
      _utxo_refs: terms.map((_, i) => funding + '#' + i), _extended: true
    }]]);
  });
}

test('distingue fondeo sin indexar y dos profundidades aún insuficientes', async () => {
  const { rows, tip, status } = fixture();
  for (const depth of [1, 2]) {
    tip.block_height = 39 + depth;
    tip.block_time = start / 1000 + 20 * (depth - 1);
    const state = await status();
    assert.equal(state.state, 'PENDING');
    assert.equal(state.depth, depth);
  }
  rows.length = 0;
  assert.deepEqual(await status(), { state: 'PENDING', depth: 0, cycles: [] });
});

test('descarta una punta vieja, adelantada, anterior al fondeo o de tipo incorrecto', async () => {
  const { tip, status } = fixture();
  const stale = { state: 'STALE', depth: 0, cycles: [] };
  const time = tip.block_time * 1000;
  assert.equal((await status({ now: () => time + 120_000 })).state, 'CONFIRMED');
  for (const at of [time + 120_001, time - 120_001, NaN])
    assert.deepEqual(await status({ now: () => at }), stale);
  for (const height of [39, '42', null, 42.5]) {
    tip.block_height = height;
    assert.deepEqual(await status(), stale);
  }
  tip.block_height = 42;
  tip.block_time = start / 1000 - 1;
  assert.deepEqual(await status(), stale);
  tip.block_height = 40;
  tip.block_time = start / 1000 + 1;
  assert.deepEqual(await status(), stale);
});

test('no acepta reservas parciales, repetidas ni con datum permutado', async () => {
  for (const mutate of [
    rows => rows.pop(), rows => rows.push(rows[0]), rows => { rows[1] = rows[0]; },
    rows => { [rows[0].tx_index, rows[1].tx_index] = [1, 0]; }
  ]) {
    const { rows, status } = fixture();
    mutate(rows);
    await assert.rejects(status(), /Unexpected (?:number of reserves|reserve output)/);
  }
});

test('verifica cada salida contra el plan y un único bloque de inclusión', async () => {
  for (const change of [
    { tx_hash: 'cd'.repeat(32) }, { tx_index: 5 }, { tx_index: '1' }, { address: owner },
    { value: '3000001' }, { inline_datum: null }, { datum_hash: funding }, { asset_list: [{}] },
    { reference_script: {} }, { is_spent: 'false' }, { block_height: 41 }, { block_height: '40' },
    { block_time: start / 1000 + 1 }, { block_hash: funding }
  ]) {
    const { rows, status } = fixture();
    Object.assign(rows[1], change);
    await assert.rejects(status(), /Unexpected reserve output/, JSON.stringify(change));
  }
});

test('otro permiso, titular o fecha no puede atribuirse el mismo fondeo', async () => {
  for (const change of [
    { purchaseId: 'be'.repeat(16) }, { merchantId: 'linear', amountCents: 1000 },
    { addressHex: CML.Address.from_bech32(address('4')).to_hex() }, { start: start + 1000 }
  ]) {
    const { input, status } = fixture();
    Object.assign(input, change);
    await assert.rejects(status(), /Unexpected reserve output/);
  }
});

test('valida hash, wallet y términos antes de consultar y propaga fallos del indexador', async () => {
  for (const change of [{ funding: funding + '#0' }, { addressHex: '00' }, { totalMonths: 0 }, { amountCents: 1 }]) {
    const { input, status, calls } = fixture();
    Object.assign(input, change);
    await assert.rejects(status());
    assert.equal(calls.length, 0);
  }
  await assert.rejects(fixture().status({ read: async () => { throw new Error('Koios HTTP 503'); } }), /503/);
});
