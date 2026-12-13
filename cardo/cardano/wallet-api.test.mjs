import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
  CML, Emulator, credentialToAddress, getAddressDetails,
  generateEmulatorAccountFromPrivateKey as account
} from '@lucid-evolution/lucid';
import { committedVault } from './committed.js';
import { createWalletApi } from './wallet-api.js';
import { planTerms } from './plan.js';
import { editorWindow } from './editor.js';
import { walletStatus } from './preprod-index.js';
import { walletHandler } from './wallet-server.js';

const hex = addr => CML.Address.from_bech32(addr).to_hex();
const prepare = '/api/wallet/prepare';
const assemble = '/api/wallet/assemble';

function preprodWallet(t, token) {
  const original = process.env.KOIOS_PREPROD_API_KEY;
  if (token === undefined) delete process.env.KOIOS_PREPROD_API_KEY;
  else process.env.KOIOS_PREPROD_API_KEY = token;
  t.after(() => {
    if (original === undefined) delete process.env.KOIOS_PREPROD_API_KEY;
    else process.env.KOIOS_PREPROD_API_KEY = original;
  });

  const handler = walletHandler(4182);
  return async (url, body) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST', url, headers: {
        host: '127.0.0.1:4182', origin: 'http://127.0.0.1:4182', 'content-type': 'application/json'
      }
    });
    let reply;
    await handler(req, { writeHead: status => ({ end: data => { reply = { status, data: JSON.parse(data) }; } }) });
    return reply;
  };
}

const testToken = 'synthetic-koios-token';
const fundingRef = 'a1'.repeat(32);
const preprodAddress = credentialToAddress('Preprod', { type: 'Key', hash: 'b2'.repeat(28) });

for (const [description, token, authorization] of [
  ['con Bearer', ' ' + testToken + ' ', 'Bearer ' + testToken],
  ['sin credencial', undefined, null],
  ['con credencial en blanco', '   ', null]
]) {
  test(`backend Preprod ${description}`, async t => {
    const send = preprodWallet(t, token);
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      const request = new Request(input, init);
      calls.push({ url: request.url, method: request.method,
        authorization: request.headers.get('authorization'), contentType: request.headers.get('content-type'),
        redirect: request.redirect, body: request.body ? await request.json() : undefined });
      return Response.json(request.url.endsWith('/tip')
        ? [{ block_height: 42, block_time: Math.floor(Date.now() / 1000) }] : []);
    });

    assert.deepEqual(await send('/api/wallet/status', { funding: fundingRef }),
      { status: 200, data: { state: 'PENDING' } });
    assert.deepEqual(await send('/api/wallet/plan-status', {
      ...plan, addressHex: hex(preprodAddress), funding: fundingRef, start: 1_800_000_000_000
    }), { status: 200, data: { state: 'PENDING', depth: 0, cycles: [] } });
    const result = await send(prepare, { action: 'fund', addressHex: hex(preprodAddress) });
    assert.equal(result.status, 400);
    assert.match(result.data.error, /no spendable tADA-only outputs/);
    const base = 'https://preprod.koios.rest/api/v1/';
    const redirect = authorization ? 'error' : 'follow';
    const tip = { url: base + 'tip', method: 'GET', authorization, contentType: null, redirect, body: undefined };
    const outRefs = { url: base + 'utxo_info', method: 'POST', authorization, contentType: 'application/json', redirect };
    assert.deepEqual(calls, [
      tip,
      { ...outRefs, body: { _utxo_refs: [fundingRef + '#0'], _extended: true } },
      tip,
      { ...outRefs, body: { _utxo_refs: [fundingRef + '#0', fundingRef + '#1'], _extended: true } },
      { url: base + 'address_info', method: 'POST', authorization, contentType: 'application/json', redirect: 'follow',
        body: { _addresses: [preprodAddress] } }
    ]);
  });
}

test('un rechazo de Koios no devuelve la credencial al navegador', async t => {
  const send = preprodWallet(t, testToken);
  t.mock.method(globalThis, 'fetch', async () => new Response(testToken, { status: 401 }));
  const observed = await send('/api/wallet/status', { funding: fundingRef });
  assert.deepEqual(observed, { status: 400, data: { error: 'Koios HTTP 401' } });
  const prepared = await send(prepare, { action: 'fund', addressHex: hex(preprodAddress) });
  assert.equal(prepared.status, 400);
  assert.ok(!JSON.stringify(prepared.data).includes(testToken));
});

test('una respuesta no JSON de Koios no devuelve fragmentos al navegador', async t => {
  const send = preprodWallet(t, testToken);
  t.mock.method(globalThis, 'fetch', async () => new Response(testToken));
  assert.deepEqual(await send('/api/wallet/status', { funding: fundingRef }),
    { status: 400, data: { error: 'Invalid Koios response.' } });
});

// Only this fixture holds disposable emulator keys. The service receives a CIP-30 witness set.
function sign(hash, user) {
  const witnesses = CML.TransactionWitnessSet.new();
  const keys = CML.VkeywitnessList.new();
  keys.add(CML.make_vkey_witness(CML.TransactionHash.from_hex(hash), CML.PrivateKey.from_bech32(user.privateKey)));
  witnesses.set_vkeywitnesses(keys);
  return witnesses.to_cbor_hex();
}

function setup(t, base = false, balance = 20_000_000n) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-03T14:00:00Z') });
  const user = account({ lovelace: balance });
  const other = account({ lovelace: 20_000_000n });
  if (base) user.address = credentialToAddress('Preprod',
    getAddressDetails(user.address).paymentCredential, getAddressDetails(other.address).paymentCredential);
  const provider = new Emulator([user, other]);
  const options = { provider, operator: account({}).address, attestor: account({}).address,
    now: () => provider.now() };
  const api = createWalletApi(options);
  const fund = { addressHex: hex(user.address), action: 'fund' };
  async function submit(backend, prepared) {
    const { signed } = await backend(assemble, { ...prepared, witness: sign(prepared.hash, user) });
    assert.equal(await provider.submitTx(signed), prepared.hash);
    provider.awaitBlock();
  }
  return { user, other, options, api, fund, submit, provider };
}

const plan = { action: 'plan', merchantId: 'cursor', amountCents: 2000,
  totalMonths: 3, purchaseId: 'ab'.repeat(16) };

for (const [merchantId, amountCents, totalMonths] of [['cursor', 2000, 3], ['linear', 1000, 2], ['dropbox', 1200, 6]]) {
  test(`una firma reserva ${totalMonths - 1} renovaciones de ${merchantId} con índices verificables`, async t => {
    const { api, user, fund, provider, submit, options } = setup(t, true, 30_000_000n);
    const request = { ...fund, ...plan, merchantId, amountCents, totalMonths };
    const start = provider.now();
    const receipt = await api(prepare, { ...request, start: 0, owner: options.operator });
    assert.equal(receipt.amount, String((totalMonths - 1) * 3_000_000));
    assert.equal(receipt.start, start);
    assert.equal(receipt.authEnd, start + 300000);
    assert.equal(receipt.deadline, start + totalMonths * 300000);
    for (const field of ['merchantId', 'totalMonths', 'amountCents', 'purchaseId'])
      assert.equal(receipt[field], request[field]);
    const expected = planTerms({ ...request, ...options, owner: user.address, start });
    await submit(api, receipt);
    const locked = await provider.getUtxos(committedVault);
    assert.equal(locked.length, totalMonths - 1);
    assert.equal(receipt.cycles.length, locked.length);
    assert.equal(new Set(receipt.cycles.map(c => c.outputIndex)).size, locked.length);
    assert.equal((await provider.getUtxos(user.address)).filter(u => u.assets.lovelace === 5_000_000n).length, 1);
    receipt.cycles.forEach(({ cycle, outputIndex, start: from, authEnd, deadline }, i) => {
      const actual = locked.find(u => u.txHash === receipt.hash && u.outputIndex === outputIndex);
      assert.equal(actual.datum, expected[i].datum);
      assert.deepEqual(actual.assets, { lovelace: 3_000_000n });
      assert.equal(cycle, i + 2);
      assert.equal(from, start + i * 300000);
      assert.equal(authEnd, from + 300000);
      assert.equal(deadline, from + 600000);
    });
  });
}

test('cada rescate exige una salida vigente y solo libera ese ciclo cuando vence', async t => {
  const { api, fund, provider, submit } = setup(t);
  const receipt = await api(prepare, { ...fund, ...plan });
  await submit(api, receipt);
  const [first, second] = receipt.cycles;
  const refund = { ...fund, action: 'reclaim', funding: receipt.hash };
  await assert.rejects(api(prepare, refund), /cannot be uniquely identified/);
  for (const outputIndex of ['0', null, -1, 0.5, 77])
    await assert.rejects(api(prepare, { ...refund, outputIndex }), /Invalid output index|reserve is missing/);
  const a = { ...refund, outputIndex: first.outputIndex };
  const b = { ...refund, outputIndex: second.outputIndex };
  provider.awaitSlot(579);
  await assert.rejects(api(prepare, a), /has not expired yet/);
  provider.awaitSlot(1);
  await assert.rejects(api(prepare, b), /has not expired yet/);
  const recovered = await api(prepare, a);
  assert.equal(recovered.funding, receipt.hash);
  assert.equal(recovered.outputIndex, first.outputIndex);
  await submit(api, recovered);
  assert.deepEqual((await provider.getUtxos(committedVault)).map(u => u.outputIndex), [second.outputIndex]);
  await assert.rejects(api(prepare, a), /reserve is missing/);
  provider.awaitSlot(280);
  await submit(api, await api(prepare, b));
  assert.deepEqual(await provider.getUtxos(committedVault), []);
});

test('el mandato es reproducible y vincula compra, precio, plazo, comercio y roles', async t => {
  const { api, fund, user, options, provider } = setup(t);
  const request = { ...fund, ...plan };
  for (const invalid of [
    { merchantId: 'other' }, { merchantId: 'linear' }, { amountCents: '2000' }, { amountCents: 2001 },
    { totalMonths: 1 }, { totalMonths: 4 }, { totalMonths: '3' },
    { purchaseId: 'ab' }, { purchaseId: 'zz'.repeat(16) }
  ]) await assert.rejects(api(prepare, { ...request, ...invalid }), /merchant or price|Invalid plan duration|Invalid purchase ID/);
  const args = { ...plan, ...options, owner: user.address, start: provider.now() };
  const [first, second] = planTerms(args);
  assert.equal(first.mandate, second.mandate);
  assert.notEqual(first.datum, second.datum);
  assert.equal(first.mandate, planTerms(args)[0].mandate);
  for (const change of [{ purchaseId: 'cd'.repeat(16) }, { totalMonths: 6 }, { start: args.start + 1000 },
    { merchantId: 'linear', amountCents: 1000 }, { attestor: account({}).address }])
    assert.notEqual(first.mandate, planTerms({ ...args, ...change })[0].mandate);
});

for (const base of [false, true]) {
  test(`CIP-30 ${base ? 'base' : 'enterprise'} · fondeo y recuperación tras cambio de operadores`, async t => {
    const { user, other, options, api, fund, submit, provider } = setup(t, base);
    const deposit = await api(prepare, fund);
    assert.equal(deposit.owner, user.address);
    assert.equal(deposit.amount, '3000000');
    assert.equal(deposit.authEnd, provider.now() + 300000);
    assert.equal(deposit.deadline, provider.now() + 600000);
    assert.ok(BigInt(deposit.fee) > 0n && BigInt(deposit.fee) <= 1000000n);
    await submit(api, deposit);
    assert.ok((await provider.getUtxos(user.address)).some(u => u.assets.lovelace === 5000000n));
    const refund = { ...fund, action: 'reclaim', funding: deposit.hash };
    await assert.rejects(api(prepare, refund), /has not expired yet/);
    provider.awaitSlot(580);
    await assert.rejects(api(prepare, { ...refund, addressHex: hex(other.address) }), /Holder or reserve mismatch/);
    const next = createWalletApi({ ...options, operator: other.address, attestor: account({}).address });
    const recovered = await next(prepare, refund);
    assert.equal(recovered.operator, options.operator);
    assert.equal(recovered.attestor, options.attestor);
    await submit(next, recovered);
    assert.deepEqual(await provider.getUtxos(committedVault), []);
    const balance = (await provider.getUtxos(user.address)).reduce((n, u) => n + u.assets.lovelace, 0n);
    assert.equal(balance, 20_000_000n - BigInt(deposit.fee) - BigInt(recovered.fee));
    await assert.rejects(next(prepare, refund), /reserve is missing/);
  });
}

test('CIP-30 exige la firma del titular y el CBOR preparado vigente', async t => {
  const { api, user, other, fund, provider } = setup(t);
  const deposit = await api(prepare, fund);
  const valid = { ...deposit, witness: sign(deposit.hash, user) };
  await assert.rejects(api(assemble, { ...valid, witness: sign(deposit.hash, other) }), /signature/);
  await assert.rejects(api(assemble, { ...valid, witness: sign('aa'.repeat(32), user) }), /signature/);
  await assert.rejects(api(assemble, { ...valid, cbor: deposit.cbor + '00' }), /modified transaction/);
  await assert.rejects(api(assemble, { ...valid, hash: '00'.repeat(32) }), /Unknown, expired/);
  assert.deepEqual(await api(assemble, valid), await api(assemble, valid));
  provider.awaitSlot(300);
  await assert.rejects(api(assemble, valid), /expired/);
});

test('rechaza mainnet, credenciales de script y acciones ajenas a fund, plan o reclaim', async t => {
  const { api, user, fund } = setup(t);
  const mainnet = credentialToAddress('Mainnet', getAddressDetails(user.address).paymentCredential);
  for (const addressHex of [hex(mainnet), hex(committedVault), 'malformed'])
    await assert.rejects(api(prepare, { ...fund, addressHex }));
  await assert.rejects(api(prepare, { ...fund, action: 'collect' }), /Invalid wallet action/);
  await assert.rejects(api(prepare, { ...fund, action: 'reclaim' }), /Invalid funding transaction hash/);
});

test('no selecciona fondos ajenos ni salidas con tokens o datum para pagar comisiones', async t => {
  const { api, fund, provider, user, other } = setup(t);
  const [utxo] = await provider.getUtxos(user.address);
  provider.getUtxos = async () => [
    { ...utxo, address: other.address },
    { ...utxo, assets: { ...utxo.assets, ['aa'.repeat(28)]: 1n } },
    { ...utxo, datum: '01' }
  ];
  await assert.rejects(api(prepare, fund), /no spendable tADA-only outputs/);
});

test('el fondeo debe identificar una única salida pendiente, con el valor acordado', async t => {
  const { api, fund, submit, provider } = setup(t);
  const deposit = await api(prepare, fund);
  await submit(api, deposit);
  const [input] = await provider.getUtxos(committedVault);
  const refund = { ...fund, action: 'reclaim', funding: deposit.hash };
  provider.awaitSlot(580);
  provider.getUtxos = async () => [input, { ...input, outputIndex: 3 }];
  await assert.rejects(api(prepare, refund), /cannot be uniquely identified/);
  provider.getUtxos = async () => [{ ...input, assets: { lovelace: 3000001n } }];
  await assert.rejects(api(prepare, refund), /Holder or reserve mismatch/);
});

for (const editor of [false,true]) {
  test('el dato firmado distingue la reserva simple del permiso de Editor · '+editor, async t=>{
    const {api,submit,provider,options,user,fund}=setup(t);
    const receipt=await api(prepare,{...fund,editor});
    assert.equal(receipt.editor,editor);
    await submit(api,receipt);
    const [utxo]=await provider.getUtxos(committedVault);
    const roles={...options,owner:user.address};
    if (!editor) return assert.throws(()=>editorWindow(utxo,roles),/permission/);
    const window=editorWindow(utxo,roles);
    assert.equal(window.authEnd,receipt.authEnd);
    assert.equal(window.deadline,receipt.deadline);
    assert.throws(()=>editorWindow({...utxo,outputIndex:1},roles));
    assert.throws(()=>editorWindow(utxo,{...roles,attestor:account({}).address}));
  });
}

test('Preprod distingue el envío, la inclusión, el gasto y una punta incoherente',async()=>{
  const funding='ad'.repeat(32);
  const tip={block_height:42,block_time:1000};
  const u={tx_hash:funding,tx_index:0,address:committedVault,value:'3000000',inline_datum:{bytes:'00'},
    block_height:40,is_spent:false};
  const read=(rows,now=1000000)=>walletStatus({funding},async path=>path==='tip'?[tip]:rows,()=>now);
  assert.equal((await read([])).state,'PENDING');
  assert.equal((await read([u])).depth,3);
  assert.equal((await read([{...u,is_spent:true}])).state,'SPENT');
  assert.equal((await read([{...u,block_height:43}])).state,'STALE');
  assert.equal((await read([u],1120001)).state,'STALE');
  await assert.rejects(read([{...u,tx_index:1}]),/Unexpected reserve output/);
});
