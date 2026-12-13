import assert from 'node:assert/strict';
import test from 'node:test';
import { Emulator, Lucid, generateEmulatorAccountFromPrivateKey as account } from '@lucid-evolution/lucid';
import { openPermissionStore } from '../src/permission-store.js';
import { createReserveBridge } from '../src/reserve-bridge.js';
import { terms, fundingTx, spendTx, confirmedOutput, assertOrder, vault } from './reserve.js';

test('pago inicial, dos ciclos, liquidación registrada, cobro único y recuperación anticipada', async t => {
  // Avoid changing the billing cycle while the emulator mines its first block.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-03T12:00:00Z') });
  const owner = account({ lovelace: 100_000_000n });
  const operator = account({ lovelace: 50_000_000n });
  const provider = new Emulator([owner, operator]);
  const lucid = await Lucid(provider, 'Custom');
  const store = openPermissionStore();
  t.after(() => store.close());
  const scope = { cardToken: 'demo', merchantId: 'editor' };
  const firstPaidAt = new Date(provider.now());
  firstPaidAt.setUTCDate(1);
  firstPaidAt.setUTCMonth(firstPaidAt.getUTCMonth()-1);
  firstPaidAt.setUTCHours(0,0,0,0);
  const permission = store.create({ ...scope, firstPaidAt:firstPaidAt.toISOString(), totalMonths:3, maxCents:2000 });
  const reserves = [2,3].map(cycle => terms(permission, cycle, {
    owner:owner.address, operator:operator.address, mandate:'af'.repeat(32), lovelace:3_000_000n
  }));
  const submit = async tx => {
    const signed = await (await tx.complete()).sign.withWallet().complete();
    const hash = await signed.submit();
    provider.awaitBlock();
    return hash;
  };
  lucid.selectWallet.fromPrivateKey(owner.privateKey);
  assert.throws(() => fundingTx(lucid,[reserves[0],reserves[0]]));
  const hash = await submit(fundingTx(lucid,reserves)
    .pay.ToAddress(owner.address,{lovelace:10_000_000n})
    .pay.ToAddress(operator.address,{lovelace:10_000_000n}));
  const utxos = await lucid.utxosAt(vault);
  const [current,future] = reserves.map(r => confirmedOutput(utxos, hash, r));
  const bridge = createReserveBridge(store);
  const request = { ...scope, id:'payment', at:new Date(provider.now()).toISOString(), currency:'USD', amountCents:2000 };
  assert.equal(bridge.authorize({...request,id:'before'}).reason,'NO_RESERVE');
  bridge.confirm({...scope, cycle:2, txHash:hash, outputIndex:current.outputIndex,
    mandate:reserves[0].mandate, amountCents:2000, lovelace:reserves[0].lovelace});
  assert.equal(bridge.authorize(request).approved,true);
  assert.equal(bridge.authorize({...request,id:'again'}).approved,false);
  const settled = { ...request, outcome:'SETTLED' };
  const { order } = bridge.reconcile(settled);
  assertOrder(order,current,reserves[0]);
  assert.throws(() => assertOrder(order,future,reserves[1]));
  assert.equal(bridge.reconcile(settled).order,null);
  lucid.selectWallet.fromPrivateKey(operator.privateKey);
  const now = provider.now();
  const debit = (input, r, end = now + 120000) => spendTx(lucid,input,r,'Collect',now-1000,end);
  await assert.rejects(debit(future,reserves[1]).complete(), /script|validator|evaluat/i);
  await assert.rejects(debit(current,reserves[0],reserves[0].end+10000).complete(), /script|validator|evaluat/i);
  await submit(debit(current,reserves[0]));
  assert.equal((await lucid.utxosAt(vault)).length,1);
  assert.throws(() => confirmedOutput([],hash,reserves[0]));
  lucid.selectWallet.fromPrivateKey(owner.privateKey);
  await submit(spendTx(lucid,future,reserves[1],'Reclaim',now-1000,now+300000));
  assert.equal((await lucid.utxosAt(vault)).length,0);
});
