export const url='https://preprod.koios.rest/api/v1';
export async function query(path,body,token){
  const headers={};
  if(token)headers.Authorization='Bearer '+token;
  if(body)headers['Content-Type']='application/json';
  const res=await fetch(url+'/'+path,{signal:AbortSignal.timeout(15000),headers,
    redirect:token?'error':'follow',...(body && {method:'POST',body:JSON.stringify(body)})});
  if(!res.ok)throw new Error('Koios HTTP '+res.status);
  try{ return await res.json(); }
  catch{ throw new Error('Invalid Koios response.'); }
}

// Observe the out-ref, not just submission. Separate indexer reads may disagree.
export async function walletStatus({funding},read=query,now=Date.now) {
  if(typeof funding!=='string'||!/^[a-f0-9]{64}$/.test(funding))throw new Error('Invalid funding transaction hash.');
  const [[tip],rows]=await Promise.all([read('tip'),read('utxo_info',{_utxo_refs:[funding+'#0'],_extended:true})]);
  if(!rows.length)return {state:'PENDING'};
  const { committedVault }=await import('./committed.js');
  const [u]=rows;
  if(rows.length!==1 || u.tx_hash!==funding || u.tx_index!==0 || u.address!==committedVault ||
     u.value!=='3000000' || !u.inline_datum?.bytes || typeof u.is_spent!=='boolean')
    throw new Error('Unexpected reserve output.');
  const depth=tip.block_height-u.block_height+1;
  if(!Number.isSafeInteger(depth)||depth<1||!Number.isFinite(tip.block_time)||Math.abs(now()-tip.block_time*1000)>120000)
    return {state:'STALE'};
  return {state:u.is_spent?'SPENT':'UNSPENT',block:u.block_height,depth,observed:tip.block_time*1000};
}
