import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFirstPayment, cursorMid } from '../src/first-payment.js';
import { runClearing } from '../src/asa-run.js';

const purchase = { purchaseId: 'first', merchantId: 'cursor', amountCents: 2000 };
const token = '1234abcd-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const usd = amount => ({ currency: 'USD', amount });

function journal(t) {
  const directory = mkdtempSync(join(tmpdir(), 'kado-first-'));
  t.after(() => {
    for (const file of readdirSync(directory)) {
      assert.match(file, /^[a-f0-9]{64}\.jsonl$/);
      unlinkSync(join(directory, file));
    }
    rmdirSync(directory);
  });
  return directory;
}

function lithic({ asa = false, otherCard = false, lose, change } = {}) {
  const calls = [];
  const card = { token: 'temporary', state: 'OPEN', type: 'VIRTUAL', pan: 'fixture-only' };
  let active = false;
  let authorization;
  let cleared = false;
  async function api(method, path, body, key) {
    calls.push(method + ' ' + path);
    if (path.startsWith('/v1/responder_endpoints?')) return { enrolled: asa, url: null };
    if (path.startsWith('/v1/cards?')) return {
      has_more: false, data: otherCard ? [{ token: 'other', state: 'OPEN' }] : active ? [card] : []
    };
    if (path === '/v1/cards') {
      assert.equal(active, false);
      assert.match(key, /^[a-f0-9]{64}$/);
      active = true;
      cleared = false;
      return card;
    }
    if (path === '/v1/cards/temporary' && method === 'PATCH') {
      assert.equal(body.state, 'CLOSED');
      active = false;
      return { token: card.token, state: 'CLOSED' };
    }
    if (path === '/v1/simulate/authorize') {
      assert.equal(body.pan, card.pan);
      assert.equal(body.merchant_acceptor_id.length, 15);
      authorization = body;
      if (lose === 'auth') throw new Error('Timeout de autorización: ' + body.pan);
      return { token };
    }
    if (path === '/v1/simulate/clearing') {
      assert.deepEqual(body, { token, amount: authorization.amount });
      cleared = true;
      if (lose === 'clearing') throw new Error('Timeout de liquidación');
      return {};
    }
    assert.equal(path, '/v1/transactions/' + token);
    const amount = authorization.amount;
    const event = {
      type: 'AUTHORIZATION', token: 'auth', result: 'APPROVED', effective_polarity: 'DEBIT',
      amounts: { cardholder: usd(amount), merchant: usd(amount) }
    };
    const tx = {
      token, status: cleared ? 'SETTLED' : 'PENDING', result: 'APPROVED', card_token: card.token,
      merchant: { acceptor_id: authorization.merchant_acceptor_id }, events: [event],
      amounts: { settlement: usd(-amount), hold: usd(0) }
    };
    if (cleared) tx.events.push({
      ...event, type: 'CLEARING', token: 'clearing', amounts: { ...event.amounts, settlement: usd(amount) }
    });
    change?.(tx);
    return tx;
  }
  return { api, calls };
}

for (const [merchantId, amountCents] of [['cursor', 2000], ['linear', 1000], ['dropbox', 1200]]) {
  test('valida el importe y liquida una sola vez para ' + merchantId, async t => {
    const dir = journal(t);
    const { api, calls } = lithic();
    const pay = createFirstPayment(api, dir);
    const input = { ...purchase, merchantId, amountCents };
    const result = { ...input, reference: '1234abcd', status: 'SETTLED' };
    assert.deepEqual(await Promise.all([pay(input), pay(input)]), [result, result]);
    assert.equal(calls.at(-1), 'PATCH /v1/cards/temporary');
    assert.equal(calls.filter(v => v === 'POST /v1/simulate/clearing').length, 1);
    const saved = calls.length;
    assert.deepEqual(await createFirstPayment(api, dir)(input), result);
    assert.equal(calls.length, saved);
    const raw = readFileSync(join(dir, readdirSync(dir)[0]), 'utf8');
    assert.doesNotMatch(raw, /fixture-only|temporary|1234abcd-aaaa/);
  });
}

test('una escritura incierta de autorización nunca se reenvía, ni después de reiniciar', async t => {
  const dir = journal(t);
  const { api, calls } = lithic({ lose: 'auth' });
  const pay = createFirstPayment(api, dir);
  const safe = e => e.message.startsWith('Authorization.') && !e.message.includes('fixture-only');
  await assert.rejects(pay(purchase), safe);
  await assert.rejects(pay(purchase), safe);
  await assert.rejects(createFirstPayment(api, dir)(purchase), /Purchase unconfirmed/);
  assert.equal(calls.filter(v => v === 'POST /v1/simulate/authorize').length, 1);
  assert.equal(calls.at(-1), 'PATCH /v1/cards/temporary');
});

test('una respuesta de clearing perdida se verifica por lectura, sin otro POST', async () => {
  const { api, calls } = lithic({ lose: 'clearing' });
  assert.equal((await createFirstPayment(api)(purchase)).status, 'SETTLED');
  assert.equal(calls.filter(v => v === 'POST /v1/simulate/clearing').length, 1);
});

test('no modifica el sandbox si hay ASA u otra tarjeta abierta', async () => {
  for (const options of [{ asa: true }, { otherCard: true }]) {
    const { api, calls } = lithic(options);
    await assert.rejects(createFirstPayment(api)(purchase), /isolated sandbox/);
    assert.ok(calls.every(v => v.startsWith('GET ')));
  }
});

test('rechaza precio ajeno al catálogo, otros comercios y reutilización contradictoria del ID', async () => {
  const { api, calls } = lithic();
  const pay = createFirstPayment(api);
  await assert.rejects(pay({ ...purchase, merchantId: 'external' }), /Invalid test purchase/);
  await assert.rejects(pay({ ...purchase, amountCents: 1999 }), /Invalid test purchase/);
  assert.equal(calls.length, 0);
  await pay(purchase);
  await assert.rejects(pay({ ...purchase, merchantId: 'linear', amountCents: 1000 }), /purchase details conflict/);
});

test('un clearing parcial no acredita la compra aunque figure SETTLED', async () => {
  const { api, calls } = lithic({ change(tx) {
    if (tx.status === 'SETTLED') tx.events[1].amounts.settlement.amount--;
  } });
  await assert.rejects(createFirstPayment(api)(purchase), /Settlement/);
  assert.equal(calls.at(-1), 'PATCH /v1/cards/temporary');
});

test('ASA únicamente acepta el MID de Cursor o el de Editor al liquidar', async () => {
  assert.equal(cursorMid, 'KADOCURSOR00000');
  for (const merchantId of [undefined, 'KADOEDITOR00001', cursorMid])
    await assert.rejects(runClearing({ merchantId }), /reserve record/);
  for (const merchantId of ['cursor', 'KADOCURSOR0000', 'KADOLINEAR00000', ''])
    await assert.rejects(runClearing({ merchantId }), /not allowed/);
});
