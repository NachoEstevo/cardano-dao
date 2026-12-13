import { checkNetwork, enableWallet, post } from './wallet.js';

const hex = s => typeof s==='string' && /^(?:[0-9a-f]{2})+$/i.test(s);
const validHash = value => hex(value) && value.length===64;
const same = (a,b) => ['merchantId','amountCents','purchaseId'].every(k=>a[k]===b[k]);

export async function connect(provider, owner) {
  const api=await enableWallet(provider);
  const network=await checkNetwork(api);
  if(owner && owner!==network.addressHex){
    const used=await api.getUsedAddresses?.();
    if(!used?.some(a=>a.toLowerCase()===owner))throw new Error('Connect the original account for this plan.');
    return {api,...network,owner};
  }
  return { api, ...network };
}

export function validateQuote(tx,request) {
  const { totalMonths } = request;
  const n=totalMonths-1;
  if(!validHash(tx.hash) || !hex(tx.cbor) || tx.action!==request.action || !/^\d+$/.test(tx.fee) ||
      !(Number(tx.fee)>0 && Number(tx.fee)<=1000000) || !tx.owner?.startsWith('addr_test1') ||
      !Number.isSafeInteger(tx.start) || !Number.isSafeInteger(tx.deadline)) throw new Error('Unexpected transaction.');
  if(request.action==='reclaim'){
    if(tx.amount!=='3000000'||tx.funding!==request.funding||tx.outputIndex!==request.outputIndex)
      throw new Error('The reclaim transaction does not match this reserve.');
    return tx;
  }
  if(![2,3,6].includes(totalMonths) || !same(tx,request) || tx.totalMonths!==totalMonths ||
     tx.amount!==String(n*3000000) || tx.authEnd!==tx.start+300000 || tx.deadline!==tx.start+totalMonths*300000 ||
     tx.cycles?.length!==n || !tx.cycles.every((c,i)=>c.outputIndex===i && c.cycle===i+2 &&
       c.start===tx.start+300000*i && c.authEnd===c.start+300000 && c.deadline===c.start+600000))
    throw new Error('The term, reserves, or amount changed. Prepare the permission again.');
  return tx;
}

export async function prepare(account,request,send=post) {
  await checkNetwork(account.api,account.addressHex);
  const body={...request,addressHex:request.action==='reclaim' && account.owner || account.addressHex};
  return validateQuote(await send('prepare',body),body);
}

// Only the wallet signs and submits. Record the expected hash before the
// network write so a missing response never prompts a second deposit.
export async function signOnce(account,quote,confirmed,remember,send=post,beforeSign=()=>{}) {
  const {api,addressHex}=account;
  const network=await checkNetwork(api,addressHex);
  if(!network.hasMagic && !confirmed) throw new Error('Confirm that your wallet is set to Preprod.');
  const {hash,cbor}=quote;
  if(quote.action==='plan' && Date.now()+90000>=quote.authEnd)throw new Error('The signing window expired. Cancel and prepare the permission again.');
  beforeSign();
  const witness=await api.signTx(cbor,true);
  if(!hex(witness))throw new Error('The wallet did not return a valid signature.');
  await checkNetwork(api,addressHex);
  const {signed}=await send('assemble',{hash,cbor,witness});
  if(!hex(signed))throw new Error('Unable to attach the signature.');
  remember(hash,signed);
  return submitSigned(api,signed,hash);
}

export async function submitSigned(api,signed,hash) {
  if(!hex(signed)||!validHash(hash))throw new Error('Transaction submission data is missing.');
  try {
    const actual=await api.submitTx(signed);
    if(actual?.toLowerCase()===hash)return true;
  } catch { /* Resolve by hash in Preprod. */ }
  return false;
}
