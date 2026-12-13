import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { datumToHash, Koios, Lucid } from '@lucid-evolution/lucid';
import { createPermission } from '../src/permissions.js';
import { openPermissionStore } from '../src/permission-store.js';
import { createReserveBridge } from '../src/reserve-bridge.js';
import { address, terms, vault, fundingTx, confirmedOutput, assertOrder, spendTx, scriptHash } from './reserve.js';

const api = 'https://preprod.koios.rest/api/v1';
const file = join(process.env.LOCALAPPDATA, 'Kado', 'preprod', 'reserve.json');
const action = process.argv[2] ?? 'status';
const [ownerKey, operatorKey] = readFileSync(0,'utf8').trim().split(',');
const owner = address(ownerKey);
const operator = address(operatorKey);
const provider = new Koios(api);
const amount = 3_000_000n;
const json = v => JSON.stringify(v, (_,x) => typeof x === 'bigint' ? x.toString() : x, 2);
function save(plan) {
  writeFileSync(file + '.new', json(plan), {flag:'wx'});
  renameSync(file + '.new', file);
}
function requireThat(ok, message) { if (!ok) throw new Error(message); }
function newPlan() {
  const anchor = new Date();
  anchor.setUTCDate(1);
  anchor.setUTCMonth(anchor.getUTCMonth()-1);
  anchor.setUTCHours(0,0,0,0);
  return { owner, operator, scriptHash, mandate: randomBytes(32).toString('hex'), firstPaidAt: anchor.toISOString() };
}
const plan = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : newPlan();
requireThat(plan.owner === owner && plan.operator === operator && plan.scriptHash === scriptHash, 'Plan y claves o contrato incompatibles');
const input = {firstPaidAt:plan.firstPaidAt, totalMonths:3, maxCents:2000};
const permission = createPermission({...input, cardToken:'fixture', merchantId:'fixture'});
const reserves = [2,3].map(cycle => terms(permission,cycle,{owner,operator,mandate:plan.mandate,lovelace:amount}));

async function confirm(hash) {
  for (let i=0;i<36;i++) {
    const r = await fetch(api+'/tx_info',{ method:'POST',headers:{'Content-Type':'application/json'},
      body: JSON.stringify({_tx_hashes:[hash],_inputs:true,_scripts:true}),signal:AbortSignal.timeout(12000) });
    if (r.ok) {
      const tx = (await r.json()).find(t=>t.tx_hash===hash);
      if (tx?.block_height && tx.tx_hash===hash) {
        if (hash === plan.funding) {
          const locked = tx.outputs.filter(o => o.payment_addr.bech32 === vault);
          requireThat(locked.length === reserves.length && reserves.every((reserve, index) =>
            locked.some(o => o.tx_index === index && o.datum_hash === datumToHash(reserve.datum) &&
              o.inline_datum != null && BigInt(o.value) === reserve.lovelace && o.asset_list?.length === 0)),
            'On-chain reserves do not match the plan');
        } else {
          const collecting = hash === plan.collection;
          const index = hash === plan.refund ? 1 : 0;
          const reserve = reserves[index];
          const [validation] = tx.plutus_contracts ?? [];
          requireThat(tx.plutus_contracts?.length === 1 && validation.valid_contract === true &&
            validation.script_hash === scriptHash && validation.spends_input.tx_hash === plan.funding &&
            validation.spends_input.tx_index === index && tx.outputs.some(o =>
              o.payment_addr.bech32 === (collecting ? operator : owner) && BigInt(o.value)===reserve.lovelace),
            'Script verification, spent output or recipient mismatch');
        }
        console.log('Block',tx.block_height,'· fee',tx.fee,'·',hash);
        return tx;
      }
    }
    await wait(5000);
  }
  throw new Error('Waiting for confirmation. Check status before proceeding.');
}

async function submit(label, tx) {
  requireThat(!plan[label], 'Transaction already recorded. Skipping submission');
  const signed = await (await tx.complete()).sign.withWallet().complete();
  const hash = signed.toHash();
  console.log(label,hash);
  // Journal before submission. A lost response must not create a second transaction.
  plan[label] = hash;
  save(plan);
  try {
    const returned = await signed.submit();
    requireThat(returned === hash,'Submission hash mismatch');
  } catch (error) {
    console.error('Submission unconfirmed. Check the recorded hash.');
    throw new Error('Do not repeat the write.');
  }
  return confirm(hash);
}

async function main() {
  console.log('Preprod · holder',owner,'· contract',vault);
  if (action === 'status') {
    const funds = await provider.getUtxos(owner);
    console.log('Holder',funds.reduce((n,u)=>n+u.assets.lovelace,0n),'lovelace');
    if (plan.funding) {
      const remaining = (await provider.getUtxos(vault)).filter(u=>u.txHash===plan.funding);
      console.log('Pending reserves',remaining.map(u=>[u.outputIndex,u.assets.lovelace]));
      for (const label of ['funding','collection','refund','cancel']) if(plan[label]) await confirm(plan[label]);
    }
    return;
  }
  const lucid = await Lucid(provider,'Preprod');
  lucid.selectWallet.fromPrivateKey(ownerKey);
  if (action === 'fund') {
    requireThat(!existsSync(file),'A Preprod plan already exists. Check status.');
    const funds = await provider.getUtxos(owner);
    requireThat(funds.length && funds.every(u=>Object.keys(u.assets).length===1) &&
      funds.some(u=>u.assets.lovelace >= 40_000_000n), 'This requires 40 tADA and a dedicated test wallet');
    // Separate collateral and fee inputs from the two reserve outputs.
    await submit('funding',fundingTx(lucid,reserves)
      .pay.ToAddress(operator,{lovelace:10_000_000n})
      .pay.ToAddress(operator,{lovelace:10_000_000n})
      .pay.ToAddress(owner,{lovelace:10_000_000n}));
    return;
  }
  requireThat(plan.funding,'Confirmed funding required');
  await confirm(plan.funding);
  const utxos = await lucid.utxosAt(vault);
  const output = r => confirmedOutput(utxos,plan.funding,r);
  if (action==='settle') {
    requireThat(!plan.attempt && !plan.collection && !plan.cancel && !plan.refund,'Settlement or closure already started');
    const verified = reserves.map(output);
    const store = openPermissionStore();
    try {
      const bridge = createReserveBridge(store);
      const {runClearing} = await import('../src/asa-run.js');
      const result = await runClearing({bridge, register(cardToken,merchantId) {
        const scope = {cardToken,merchantId};
        store.create({...input,...scope});
        reserves.forEach((r,i)=>bridge.confirm({...scope, cycle:r.cycle, mandate:r.mandate,
          txHash:plan.funding,outputIndex:verified[i].outputIndex,amountCents:2000,lovelace:r.lovelace}));
      }, beforeClearing(reference) {
        plan.attempt = reference;
        save(plan);
      }, onSettled(result) {
        assertOrder(result.order,verified[0],reserves[0]);
        plan.order = result.order;
        plan.clearingToken = result.clearingToken;
        save(plan);
      }});
      console.log('Test settlement verified');
    } finally {store.close();}
    return;
  }
  const now = Date.now();
  const from = now-120000, until = now+600000;
  if (action==='collect') {
    const r = reserves[0], u = output(r);
    requireThat(plan.order && plan.order.amountCents===2000 && from>=r.start && until<r.end,'No current order');
    assertOrder({...plan.order,lovelace:BigInt(plan.order.lovelace)},u,r);
    lucid.selectWallet.fromPrivateKey(operatorKey);
    await submit('collection',spendTx(lucid,u,r,'Collect',from,until));
  } else if (action==='reclaim' || action==='cancel') {
    const r = action==='reclaim' ? reserves[1] : reserves[0];
    requireThat(action!=='cancel' || (!plan.attempt && !plan.order), 'Settlement started or confirmed');
    await submit(action==='reclaim'?'refund':'cancel',spendTx(lucid,output(r),r,'Reclaim',from,until));
  } else throw new Error('Unknown action');
}
main().catch(error=>{console.error('Preprod step failed. Check the original transaction before any further action.');process.exitCode=1;});
