import { readFileSync, existsSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Koios, Lucid, datumToHash } from '@lucid-evolution/lucid';
import { address, assertOrder } from './reserve.js';
import { editorWindow } from './editor.js';
import { openPermissionStore } from '../src/permission-store.js';
import { createReserveBridge } from '../src/reserve-bridge.js';
import { runClearing } from '../src/asa-run.js';
import { sandbox } from '../src/lithic.js';
import { settledEvent, recoverClearing } from '../src/asa-clearing.js';
import { committedTerms, commitTx, useTx, committedVault, committedHash, matches } from './committed.js';
import { query, url } from './preprod-index.js';

const provider=new Koios(url);
const dir=join(process.env.LOCALAPPDATA,'Kado','preprod');
const funding=process.argv[3];
if(funding && !/^[a-f0-9]{64}$/.test(funding))throw new Error('Invalid funding hash');
const file=join(dir,funding ? 'editor-'+funding+'.json' : 'committed.json');
const action=process.argv[2];
const [ownerKey,operatorKey,attestorKey]=readFileSync(0,'utf8').trim().split(',');
const roles={owner:address(ownerKey),operator:address(operatorKey),attestor:address(attestorKey)};
const amount=3_000_000n;
const plan=existsSync(file) ? JSON.parse(readFileSync(file,'utf8')) : {};
const clock=()=>Math.floor(Date.now()/1000)*1000;
const make=(start,minutes)=>({mandate:randomBytes(32).toString('hex'),start,
  authEnd:start+(minutes-1)*60000,deadline:start+minutes*60000});
const terms=i=>committedTerms({...roles,...plan.windows[i],lovelace:amount});
function check(ok,message){if(!ok)throw new Error(message);}
function save(){
  writeFileSync(file+'.new',JSON.stringify(plan,(_,v)=>typeof v==='bigint'?String(v):v,2),{flag:'wx'});
  renameSync(file+'.new',file);
}
async function send(label,signed,expiresAt){
  if(plan[label]){
    check(['refund','recovery'].includes(label) && plan.ttl?.[label]<clock(),
      'A submission is already recorded. Check expiry before taking any further action.');
    (plan.expired??=[]).push({label,hash:plan[label],expiresAt:plan.ttl[label]});
  }
  if(expiresAt)(plan.ttl??={})[label]=expiresAt;
  plan[label]=signed.toHash();
  save();
  console.log(label,plan[label]);
  check(await signed.submit()===plan[label],'Resultado incierto, consultar status');
}
async function inspect(){
  const labels=['funding','collection','refund','recovery'].filter(l=>plan[l]);
  const [txs,[tip],utxos]=await Promise.all([query('tx_info',{_tx_hashes:labels.map(l=>plan[l]),_scripts:true,_inputs:true}),
    query('tip'),provider.getUtxos(committedVault)]);
  const unspent=utxos.filter(u=>u.txHash===plan.funding);
  const depth=label=>tip.block_height-txs.find(tx=>tx.tx_hash===plan[label]).block_height+1;
  const returning=action==='refund'||action==='recover';
  const confirmed=new Set();
  for(const label of labels){
    const tx=txs.find(t=>t.tx_hash===plan[label]);
    if(returning && label!=='funding' && !tx?.block_height){
      console.log('Unconfirmed',label,plan[label]);
      continue;
    }
    check(tx?.block_height,label+' pending');
    check(depth(label)>0,'The indexer tip predates the transaction. Refresh the status.');
    if(label==='funding'){
      if(funding)check(tx.inputs.length>0 && tx.inputs.every(i=>i.payment_addr.bech32===roles.owner) &&
        tx.outputs.filter(o=>o.payment_addr.bech32===committedVault).length===1,'The trial requires funding from the local wallet');
      for(const i of plan.windows.keys())check(tx.outputs.some(o=>o.tx_index===i && o.payment_addr.bech32===committedVault &&
        o.datum_hash===datumToHash(terms(i).datum) && o.inline_datum && !o.asset_list.length && BigInt(o.value)===amount),'Fondeo incorrecto');
    }else{
      const [v]=tx.plutus_contracts??[];
      check(tx.plutus_contracts?.length===1 && v.valid_contract && v.script_hash===committedHash &&
        v.spends_input.tx_hash===plan.funding && v.spends_input.tx_index===(label==='refund'?1:0) &&
        tx.outputs.some(o=>o.payment_addr.bech32===(label==='collection'?roles.operator:roles.owner) &&
          BigInt(o.value)===amount),'Gasto no verificado');
      confirmed.add(label==='refund'?1:0);
    }
    console.log(label,tx.tx_hash,'block',tx.block_height,'depth',depth(label),'fee',tx.fee);
  }
  check(!unspent.some(u=>confirmed.has(u.outputIndex)),'The output index has not caught up with the spend. Check again.');
  if(!returning)check(unspent.length+confirmed.size===plan.windows.length,'Incomplete state or unplanned spend. Review the record.');
  console.log('Pending',unspent.map(u=>u.outputIndex),'network time',new Date(tip.block_time*1000).toISOString());
  const output=i=>{
    const u=unspent.find(x=>x.outputIndex===i);
    check(u && matches(u,terms(i)),'Salida ausente o distinta');
    return u;
  };
  return {output,depth:depth('funding'),tip:tip.block_time*1000};
}

async function blockedWithdrawal(lucid,input,t){
  const now=clock();
  check(now+60000<t.deadline,'Vence pronto');
  try {
    await useTx(lucid,input,t,'Reclaim',now-30000,now+60000).complete();
  } catch(e) {
    if (!/failed script execution Spend\[\d+\]/i.test(String(e))) throw e;
    console.log('Local evaluation rejected early withdrawal from the confirmed output');
    return;
  }
  throw new Error('Unexpected early withdrawal');
}

async function exercise(lucid,state){
  const t=terms(0), input=state.output(0);
  if(action==='probe')return blockedWithdrawal(lucid,input,t);
  check(state.depth>=3 && Math.abs(Date.now()-state.tip)<=120000,'Esperar profundidad o punta reciente');
  if(action==='settle'){
    check(!plan.attempt && !plan.order && !plan.scope && clock()+90000<t.authEnd,'No window or previous attempt');
    const store=openPermissionStore(join(dir,'v2.sqlite'));
    const bridge=createReserveBridge(store);
    try {
      await runClearing({bridge,async register(cardToken,merchantId){
        const verified=await inspect();
        verified.output(0);
        check(Math.abs(Date.now()-verified.tip)<=120000,'Punta desactualizada');
        const anchor=new Date(t.start);
        anchor.setUTCDate(1);
        anchor.setUTCMonth(anchor.getUTCMonth()-1);
        anchor.setUTCHours(0,0,0,0);
        plan.scope={cardToken,merchantId};
        store.create({...plan.scope,firstPaidAt:anchor.toISOString(),totalMonths:2,maxCents:2000});
        plan.coverage=bridge.confirm({...plan.scope,cycle:2,mandate:t.mandate,txHash:input.txHash,outputIndex:0,
          amountCents:2000,lovelace:amount,commitment:{...plan.windows[0],checkedAt:Date.now(),depth:verified.depth}});
        save();
      },async beforeClearing(ref){
        plan.attempt=ref;
        save();
        await blockedWithdrawal(lucid,input,t);
      },onSettled(result){
        assertOrder(result.order,input,{...t,cycle:2});
        plan.order=result.order;
        plan.clearing=result.clearingToken;
        save();
      }});
    }finally{store.close();}
    return;
  }
  if(action==='resume'){
    check(plan.attempt && plan.coverage && !plan.order && !plan.collection,'No settlement to recover');
    const reserve={...plan.coverage,lovelace:BigInt(plan.coverage.lovelace)};
    assertOrder(reserve,input,{...t,cycle:2});
    const store=openPermissionStore(join(dir,'v2.sqlite'));
    try{
      const result=await recoverClearing(sandbox(process.env.LITHIC_SANDBOX_API_KEY),store,plan.attempt,reserve);
      plan.order=result.order;
      plan.clearing=result.clearingToken;
      save();
    }finally{store.close();}
    return;
  }
  check(action==='collect' && plan.order && plan.clearing && plan.attempt && !plan.collection,'No collection order');
  const ref=plan.attempt,order=plan.order;
  assertOrder({...order,lovelace:BigInt(order.lovelace)},input,{...t,cycle:2});
  const store=openPermissionStore(join(dir,'v2.sqlite'));
  try {
    const entry=store.get(plan.scope.cardToken,plan.scope.merchantId)?.attempts.find(a=>a.id===ref.token);
    check(entry?.outcome==='SETTLED' && entry.reason==='APPROVED' && entry.amountCents===2000 &&
      entry.currency==='USD' && entry.cycle===2 && t.start<=Date.parse(entry.at) && Date.parse(entry.at)<t.authEnd &&
      order.id===ref.token && ref.cardToken===order.cardToken && ref.merchantId===order.merchantId &&
      ref.cardToken===plan.scope.cardToken && ref.merchantId===plan.scope.merchantId && ref.merchantId==='KADOEDITOR00001' &&
      order.amountCents===2000 && order.commitment.start===t.start && order.commitment.authEnd===t.authEnd &&
      order.commitment.deadline===t.deadline,'The order does not match the recorded attempt');
  }finally{store.close();}
  const now=clock();
  check(now+90000<t.deadline,'Insufficient time to include the collection');
  lucid.selectWallet.fromPrivateKey(operatorKey);
  const tx=await useTx(lucid,input,t,'Collect',Math.max(t.start,now-60000),Math.min(t.deadline,now+300000)).complete();
  const operatorWitness=await tx.partialSign.withWallet();
  // Re-read the authenticated provider record before signing the very same body.
  const api=sandbox(process.env.LITHIC_SANDBOX_API_KEY);
  const event=settledEvent(await api('GET','/v1/transactions/'+ref.token),ref);
  check(event.token===plan.clearing && clock()+60000<t.deadline,'Settlement late or unconfirmed');
  const certification=await tx.partialSign.withPrivateKey(attestorKey);
  await send('collection',await lucid.fromTx(tx.toCBOR()).assemble([operatorWitness,certification]).complete());
}

async function main(){
  if(funding){
    check(['status','probe','settle','resume','collect'].includes(action),'Recover with the wallet that signed');
    if(!plan.funding){
      const outputs=(await provider.getUtxos(committedVault)).filter(u=>u.txHash===funding);
      check(outputs.length===1,'Funding is unconfirmed, ambiguous or spent');
      const window=editorWindow(outputs[0],roles);
      Object.assign(plan,{...roles,funding,script:committedHash,windows:[window]});
    }
    check(plan.funding===funding && plan.windows.length===1,'Plan ajeno a esta wallet');
  }
  if(action==='status' && !plan.funding){console.log(roles);return;}
  if(action==='fund'){
    check(!existsSync(file),'A plan already exists');
    const lucid=await Lucid(provider,'Preprod');
    lucid.selectWallet.fromPrivateKey(ownerKey);
    const start=clock();
    Object.assign(plan,{...roles,script:committedHash,windows:[make(start,25),make(start,3)]});
    console.log('Expiry times',plan.windows.map(w=>new Date(w.deadline).toISOString()));
    const tx=await commitTx(lucid,terms(0)).pay.ToContract(committedVault,{kind:'inline',value:terms(1).datum},
      {lovelace:amount}).validTo(start+120000).complete();
    const witness=await tx.partialSign.withWallet();
    await send('funding',await lucid.fromTx(tx.toCBOR()).assemble([witness]).complete());
    return;
  }
  check(plan.funding && plan.script===committedHash && Object.entries(roles).every(([k,v])=>plan[k]===v),'Plan incompatible');
  const state=await inspect();
  if(action==='status')return;
  const lucid=await Lucid(provider,'Preprod');
  lucid.selectWallet.fromPrivateKey(ownerKey);
  if(action==='refund'||action==='recover'){
    const i=action==='refund'?1:0;
    const t=terms(i);
    const label=i?'refund':'recovery';
    check(state.tip>=Math.max(t.deadline,plan.ttl?.[label]??0) && clock()>=t.deadline,'The refund is not available yet');
    const until=clock()+300000;
    const tx=await useTx(lucid,state.output(i),t,'Reclaim',t.deadline,until).complete();
    await send(label,await tx.sign.withWallet().complete(),until);
    return;
  }
  await exercise(lucid,state);
}

main().catch(e=>{console.error('Preprod V2 step failed. Check the original transaction before any further action.');process.exitCode=1;});
