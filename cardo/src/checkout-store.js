import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listedPrice } from './catalog.js';

// Local demo. A signed plan can have only one funding hash per initial purchase.
// Record it before returning the signed CBOR, even if submission becomes uncertain.
export function checkoutStore(directory,pay) {
  mkdirSync(directory,{recursive:true,mode:0o700});
  const mode=pay?'Lithic Sandbox':'Simulación local';
  const path=(id,kind)=>{
    if(typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id))throw new Error('Invalid purchase ID.');
    return join(directory,id+'.'+kind+'.json');
  };
  const read=(id,kind)=>{
    const file=path(id,kind);
    return existsSync(file)?JSON.parse(readFileSync(file,'utf8')):null;
  };
  function save(id,kind,value) {
    try { writeFileSync(path(id,kind),JSON.stringify(value),{flag:'wx',flush:true,mode:0o600}); }
    catch(e) { if(e.code!=='EEXIST')throw e; }
    return read(id,kind);
  }
  function paid(body, allowMissing=false) {
    const p=read(body.purchaseId,'paid');
    if(!p && allowMissing)return null;
    if(p && p.mode!==mode)throw new Error('This purchase belongs to another environment. Return to the original mode to continue.');
    if(p?.status!=='SETTLED'||p.purchaseId!==body.purchaseId||p.merchantId!==body.merchantId||p.amountCents!==body.amountCents)
      throw new Error('First payment not found for this plan.');
    return p;
  }
  async function checkout({purchaseId,merchantId,amountCents}) {
    const input={purchaseId,merchantId,amountCents};
    if(!listedPrice(merchantId,amountCents))throw new Error('Invalid price or merchant.');
    if(!read(purchaseId,'paid')){
      const receipt=pay?await pay(input):{...input,status:'SETTLED',reference:purchaseId.slice(0,8)};
      if(receipt.status!=='SETTLED')throw new Error('The first payment is still pending.');
      save(purchaseId,'paid',{...receipt,mode});
    }
    return paid(input);
  }
  function bind(body) {
    const p=paid(body);
    const prior=save(p.purchaseId,'plan',{...p,addressHex:body.addressHex,funding:body.hash,
      totalMonths:body.totalMonths,start:body.start,cycles:body.cycles,deadline:body.deadline,
      expiresAt:body.expiresAt,signed:body.signed});
    if(prior.funding!==body.hash)throw new Error('This purchase already has a signed reserve. Check it before trying again.');
  }
  function current(purchaseId){
    const stored=read(purchaseId,'plan');
    if(!stored)return null;
    const {signed,...record}=stored;
    return record;
  }
  function resume(body) {
    if(!listedPrice(body.merchantId,body.amountCents))throw new Error('Invalid price or merchant.');
    const p=paid(body,true);
    if(!p)return {plan:null};
    const stored=read(p.purchaseId,'plan');
    if(!stored)return {plan:null};
    if(stored.purchaseId!==p.purchaseId||stored.mode!==p.mode||stored.merchantId!==p.merchantId||
        stored.amountCents!==p.amountCents||stored.reference!==p.reference||stored.status!=='SETTLED')
      throw new Error('The saved plan does not match the first payment.');
    const {funding,addressHex,start,totalMonths,cycles,deadline,expiresAt,signed}=stored;
    const plan={funding,addressHex,start,totalMonths,cycles,deadline,expiresAt};
    // After the submission window the hash still lets the wallet reconcile the plan.
    return signed && Date.now()<expiresAt ? {plan,signed} : {plan};
  }
  return {mode,checkout,paid,bind,current,resume};
}
