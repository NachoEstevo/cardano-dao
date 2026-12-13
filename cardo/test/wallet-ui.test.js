import assert from 'node:assert/strict';
import test from 'node:test';
import { checkNetwork, checkQuote, renderWallet } from '../web/wallet.js';

const addressHex = '60' + 'ab'.repeat(28);
const wallet = {
  getNetworkId: async () => 0,
  getNetworkMagic: async () => 1,
  getChangeAddress: async () => addressHex
};
const start = Date.now();
const transaction = {
  action: 'fund', cbor: 'aabb', hash: 'bc'.repeat(32), amount: '3000000', fee: '200000',
  start, authEnd: start + 300000, deadline: start + 600000, owner: 'addr_test1owner',
  operator: 'addr_test1operator', attestor: 'addr_test1attestor'
};

test('la billetera debe ser de prueba, de Preprod si conoce la red y de la misma cuenta al firmar', async () => {
  assert.deepEqual(await checkNetwork(wallet), { addressHex, hasMagic: true });
  await assert.rejects(checkNetwork({ ...wallet, getNetworkId: async () => 1 }), /Mainnet/);
  await assert.rejects(checkNetwork({ ...wallet, getNetworkMagic: async () => 2 }), /Preview/);
  await assert.rejects(checkNetwork(wallet, '60' + 'aa'.repeat(28)), /account changed/);
  assert.equal((await checkNetwork({ ...wallet, getNetworkMagic: undefined })).hasMagic, false);
});

test('descarta una preparación con importe, red, ventana o comisión inesperados', () => {
  checkQuote(transaction, 'fund');
  for (const change of [{ amount: '3000001' }, { fee: '1000001' }, { owner: 'addr1' },
    { deadline: start + 610000 }, { action: 'reclaim' }, { hash: '123' }, { cbor: 'z' }])
    assert.throws(() => checkQuote({ ...transaction, ...change }, 'fund'));
});

test('recuperación sin almacenamiento local muestra las direcciones solo a pedido y verifica la elegida', async t => {
  const other = '60' + 'cd'.repeat(28);
  const prior = '60' + 'ee'.repeat(28);
  const notice = {};
  const panel = {
    isConnected: true, querySelectorAll: () => [],
    querySelector: selector => selector === '[name=funding]' ? { value: transaction.hash } : notice
  };
  let lookups = 0;
  const api = { ...wallet, getUsedAddresses: async () => { lookups++; return [prior, other, addressHex]; } };
  globalThis.window = { cardano: { test: { name: 'Prueba', enable: async () => api } } };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push([path, JSON.parse(options.body)]);
    return Response.json({ ...transaction, action: 'reclaim', hash: 'ff'.repeat(32) });
  });
  renderWallet(panel);
  const click = name => panel.onclick({ target: { closest: () => ({ dataset: { wallet: name } }) } });
  const submit = address => panel.onsubmit({
    preventDefault() {}, target: { elements: { funding: { value: transaction.hash }, owner: { value: address } } }
  });
  t.after(async () => { await click('disconnect'); delete globalThis.window; });
  await click('connect:0');
  assert.equal(lookups, 0);
  assert.ok(!panel.innerHTML.includes(prior));
  await click('addresses');
  assert.equal(lookups, 1);
  assert.ok(panel.innerHTML.includes(prior));
  assert.ok(panel.innerHTML.includes(other));
  assert.ok(panel.innerHTML.includes(transaction.hash));
  assert.deepEqual(calls, []);
  await submit('60' + '00'.repeat(28));
  assert.match(notice.textContent, /account that funded this reserve/);
  assert.deepEqual(calls, []);
  await submit(prior);
  assert.deepEqual(calls, [['/api/wallet/prepare', {
    addressHex: prior, action: 'reclaim', funding: transaction.hash
  }]]);
});

test('la firma CIP-30 es explícita, se puede cancelar y una respuesta incierta conserva el hash esperado', async t => {
  const storage = new Map();
  globalThis.localStorage = storage;
  storage.getItem = key => storage.get(key);
  storage.setItem = (key, value) => storage.set(key, value);
  const notice = {};
  let confirmed = false;
  const panel = {
    isConnected: true, querySelectorAll: () => [],
    querySelector: selector => selector === '#preprod-confirm' ? { checked: confirmed } : notice
  };
  const click = name => panel.onclick({ target: { closest: () => ({ dataset: { wallet: name } }) } });
  const calls = [];
  let cancel = true;
  let action;
  const api = {
    ...wallet, getNetworkMagic: undefined,
    signTx: async (cbor, partial) => {
      calls.push(['sign', cbor, partial]);
      if (cancel) throw { code: 2 };
      return 'cafe';
    },
    submitTx: async signed => {
      calls.push(['send', signed]);
      return action === 'fund' ? 'dd'.repeat(32) : 'ee'.repeat(32);
    }
  };
  globalThis.window = { cardano: { test: { name: 'Prueba', enable: async () => api } } };
  t.after(() => { delete globalThis.window; delete globalThis.localStorage; });
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    const body = JSON.parse(options.body);
    calls.push([path, body]);
    if (path.endsWith('/prepare')) {
      action = body.action;
      return Response.json(action === 'fund' ? transaction : { ...transaction, action, hash: 'ee'.repeat(32) });
    }
    return Response.json({ signed: 'ff00' });
  });
  renderWallet(panel);
  await click('connect:0');
  await click('fund');
  assert.deepEqual(calls, [['/api/wallet/prepare', { addressHex, action: 'fund' }]]);
  assert.match(panel.innerHTML, /0\.2 tADA/);
  await click('sign');
  assert.equal(calls.length, 1);
  assert.match(notice.textContent, /Confirm/);
  confirmed = true;
  await click('sign');
  assert.equal(calls.length, 2);
  assert.match(notice.textContent, /Signature canceled/);
  cancel = false;
  await click('sign');
  assert.deepEqual(calls.slice(-3), [
    ['sign', transaction.cbor, true],
    ['/api/wallet/assemble', { cbor: transaction.cbor, witness: 'cafe', hash: transaction.hash }],
    ['send', 'ff00']
  ]);
  assert.match(notice.textContent, /Unable to verify submission/);
  assert.match(panel.innerHTML, /Submission unverified/);
  assert.equal(JSON.parse([...storage.values()][0]).funding, transaction.hash);
  await click('disconnect');
  await click('connect:0');
  assert.ok(panel.innerHTML.includes(transaction.hash));
  await click('disconnect');
  api.getChangeAddress = async () => '60' + 'ff'.repeat(28);
  await click('connect:0');
  const reclaim = () => panel.onsubmit({
    preventDefault() {}, target: { elements: { funding: { value: transaction.hash } } }
  });
  await reclaim();
  assert.match(notice.textContent, /account that funded this reserve/);
  api.getUsedAddresses = async () => [addressHex];
  await reclaim();
  assert.deepEqual(calls.at(-1), ['/api/wallet/prepare', { addressHex, action: 'reclaim', funding: transaction.hash }]);
  await click('sign');
  assert.match(panel.innerHTML, /Reclaim transaction submitted/);
  assert.equal(JSON.parse([...storage.values()][0]).funding, transaction.hash);
  await click('disconnect');
});
