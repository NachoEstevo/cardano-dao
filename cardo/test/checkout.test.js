import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkoutStore } from '../src/checkout-store.js';
import { connect, prepare, signOnce, submitSigned, validateQuote } from '../web/checkout.js';

const purchase = { purchaseId: 'ab'.repeat(16), merchantId: 'cursor', amountCents: 2000 };
const addressHex = '60' + 'ab'.repeat(28);
const hash = 'cd'.repeat(32);
const plan = { ...purchase, totalMonths: 3, action: 'plan' };

function quote(totalMonths = 3) {
  const start = Date.now();
  return {
    ...plan, totalMonths, hash, cbor: 'de00', fee: '200000', owner: 'addr_test1example',
    amount: String((totalMonths - 1) * 3000000), start, authEnd: start + 300000,
    deadline: start + totalMonths * 300000,
    cycles: Array.from({ length: totalMonths - 1 }, (_, i) => ({
      outputIndex: i, cycle: i + 2, start: start + i * 300000,
      authEnd: start + (i + 1) * 300000, deadline: start + (i + 2) * 300000
    }))
  };
}

function account(overrides = {}) {
  return { addressHex, api: {
    getNetworkId: async () => 0, getNetworkMagic: async () => 1,
    getChangeAddress: async () => addressHex,
    ...overrides
  } };
}

test('conecta la wallet y prepara solo las renovaciones posteriores al primer pago', async () => {
  const { api } = account();
  const connected = await connect({ enable: async () => api });
  assert.deepEqual(connected, { api, hasMagic: true, addressHex });
  for (const totalMonths of [2, 3, 6]) {
    const request = { ...plan, totalMonths };
    const expected = quote(totalMonths);
    const prepared = await prepare(connected, request, async (path, body) => {
      assert.equal(path, 'prepare');
      assert.deepEqual(body, { ...request, addressHex });
      return expected;
    });
    assert.equal(prepared, expected);
  }
});

test('antes de firmar descarta cambios de compra, monto, comisión, plazo y salidas', () => {
  const tx = quote();
  for (const changes of [
    { purchaseId: '12'.repeat(16) }, { merchantId: 'linear' }, { amountCents: 2001 },
    { totalMonths: 2 }, { amount: '3000000' }, { authEnd: tx.authEnd + 1 },
    { deadline: tx.deadline - 1 }, { fee: '1000001' }, { fee: '0' },
    { hash: 'bad' }, { cbor: 'abc' }, { owner: 'addr1mainnet' }, { action: 'reclaim' },
    { cycles: tx.cycles.slice(1) }, { cycles: tx.cycles.toReversed() }
  ]) assert.throws(() => validateQuote({ ...tx, ...changes }, plan), JSON.stringify(changes));
  for (const key of ['start', 'authEnd', 'deadline', 'cycle', 'outputIndex']) {
    const changed = structuredClone(tx);
    changed.cycles[1][key]++;
    assert.throws(() => validateQuote(changed, plan), /reserves/, key);
  }
  assert.throws(() => validateQuote(quote(1), { ...plan, totalMonths: 1 }));
});

test('la recuperación solo corresponde a la reserva y salida seleccionadas', () => {
  const request = { action: 'reclaim', funding: 'bc'.repeat(32), outputIndex: 1 };
  const tx = { ...quote(), ...request, amount: '3000000' };
  assert.equal(validateQuote(tx, request), tx);
  for (const changes of [{ funding: hash }, { outputIndex: 0 }, { amount: '6000000' }])
    assert.throws(() => validateQuote({ ...tx, ...changes }, request), /reclaim transaction/);
});

test('una cuenta con cambio rotado puede recuperar usando su dirección original', async () => {
  const original = '60' + 'ef'.repeat(28);
  const { api } = account({ getUsedAddresses: async () => [original] });
  const wallet = await connect({ enable: async () => api }, original);
  const request = { action: 'reclaim', funding: hash, outputIndex: 1 };
  await prepare(wallet, request, async (_, body) => {
    assert.equal(body.addressHex, original);
    return { ...quote(), ...request, amount: '3000000' };
  });
  assert.equal(wallet.addressHex, addressHex);
  await assert.rejects(connect({ enable: async () => api }, '60' + '11'.repeat(28)), /original/);
});

test('la propuesta vencida o la red sin confirmar no llegan a la firma', async () => {
  const wallet = account({ getNetworkMagic: undefined, signTx: assert.fail });
  await assert.rejects(signOnce(wallet, quote(), false, assert.fail, assert.fail), /Confirm/);
  await assert.rejects(signOnce(wallet, { ...quote(), authEnd: Date.now() - 1 }, true,
    assert.fail, assert.fail), /expired/);
});

test('si la cuenta cambia mientras se firma no ensambla ni envía', async () => {
  const wallet = account({ signTx: async () => {
    wallet.api.getChangeAddress = async () => '60' + 'ef'.repeat(28);
    return 'cafe';
  } });
  await assert.rejects(signOnce(wallet, quote(), true, assert.fail, assert.fail), /account changed/);
});

test('registra la referencia antes de enviar una sola vez, incluso si se pierde la respuesta', async () => {
  for (const result of [hash.toUpperCase(), '00'.repeat(32), null]) {
    const calls = [];
    const tx = quote();
    const wallet = account({
      signTx: async (...args) => { calls.push(['sign', ...args]); return 'cafe'; },
      submitTx: async signed => {
        calls.push(['submit', signed]);
        if (!result) throw new Error('Sin respuesta');
        return result;
      }
    });
    const ok = await signOnce(wallet, tx, false, id => calls.push(['remember', id]),
      async (path, body) => { calls.push([path, body]); return { signed: 'ff00' }; });
    assert.equal(ok, result === hash.toUpperCase());
    assert.deepEqual(calls, [
      ['sign', tx.cbor, true], ['assemble', { hash, cbor: tx.cbor, witness: 'cafe' }],
      ['remember', hash], ['submit', 'ff00']
    ]);
  }
});

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'kado-checkout-'));
  t.after(() => {
    for (const kind of ['paid', 'plan'])
      rmSync(join(dir, purchase.purchaseId + '.' + kind + '.json'), { force: true });
    rmdirSync(dir);
  });
  return dir;
}

test('una devolución incierta se reenvía idéntica sin una firma nueva', async () => {
  const tx = { ...quote(), action: 'reclaim', amount: '3000000' };
  let signatures = 0, saved;
  const attempts = [];
  const wallet = account({
    signTx: async () => { signatures++; return 'cafe'; },
    submitTx: async bytes => {
      attempts.push(bytes);
      if (attempts.length === 1) throw new Error('Timeout');
      return hash;
    }
  });
  assert.equal(await signOnce(wallet, tx, true, (id, signed) => { saved = { id, signed }; },
    async () => ({ signed: 'ff00' })), false);
  assert.equal(await submitSigned(wallet.api, saved.signed, saved.id), true);
  assert.equal(signatures, 1);
  assert.deepEqual(attempts, ['ff00', 'ff00']);
});

test('un pago confirmado persiste tras el reinicio sin volver a llamar al proveedor', async t => {
  const dir = directory(t);
  const receipt = { ...purchase, status: 'SETTLED', reference: '12345678' };
  const store = checkoutStore(dir, async input => {
    assert.deepEqual(input, purchase);
    return receipt;
  });
  const paid = await store.checkout(purchase);
  assert.deepEqual(paid, { ...receipt, mode: 'Lithic Sandbox' });
  const restarted = checkoutStore(dir, assert.fail);
  assert.deepEqual(await restarted.checkout(purchase), paid);
  await assert.rejects(restarted.checkout({ ...purchase, merchantId: 'linear', amountCents: 1000 }),
    /first payment/i);
  assert.deepEqual(restarted.paid(purchase), paid);
});

test('un pago pendiente no permite asociar una reserva y los importes inválidos no llegan al proveedor', async t => {
  const store = checkoutStore(directory(t), async () => ({ status: 'PENDING' }));
  await assert.rejects(store.checkout(purchase), /still pending/);
  assert.throws(() => store.bind({ ...plan, hash, addressHex }), /first payment/i);
  assert.equal(store.current(purchase.purchaseId), null);
  await assert.rejects(store.checkout({ ...purchase, amountCents: 2001 }), /Invalid price or merchant/);
  await assert.rejects(store.checkout({ ...purchase, purchaseId: 'short' }), /Invalid purchase ID/);
});

test('si se pierde la respuesta, se recupera el mismo envío hasta su vencimiento y luego solo el recibo', async t => {
  const dir = directory(t);
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const store = checkoutStore(dir);
  await store.checkout(purchase);
  assert.deepEqual(store.resume(purchase), { plan: null });
  const first = quote();
  store.bind({ ...first, addressHex, signed: 'ca11', expiresAt: 2000 });
  const restart = checkoutStore(dir);
  const result = restart.resume(purchase);
  assert.equal(result.signed, 'ca11');
  assert.equal(result.plan.funding, first.hash);
  assert.deepEqual(result.plan.cycles, first.cycles);
  assert.equal(restart.current(purchase.purchaseId).signed, undefined);
  assert.throws(() => checkoutStore(dir, assert.fail).resume(purchase), /another environment/);
  assert.throws(() => restart.resume({ ...purchase, merchantId: 'linear', amountCents: 1000 }), /first payment/i);
  t.mock.timers.tick(1000);
  assert.deepEqual(restart.resume(purchase), { plan: result.plan });
});

test('la misma compra simulada solo puede financiar un plan incluso tras el reinicio', async t => {
  const dir = directory(t);
  const store = checkoutStore(dir);
  const paid = await store.checkout(purchase);
  assert.equal(paid.mode, 'Simulación local');
  const input = { ...plan, addressHex, hash, start: 1000 };
  store.bind(input);
  const restarted = checkoutStore(dir);
  restarted.bind(input);
  assert.throws(() => restarted.bind({ ...input, hash: 'ef'.repeat(32) }), /already has a signed reserve/);
  assert.deepEqual(restarted.current(purchase.purchaseId), {
    ...paid, funding: hash, addressHex, start: input.start, totalMonths: plan.totalMonths
  });
});
