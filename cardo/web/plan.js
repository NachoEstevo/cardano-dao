import { offers } from './catalog.js';
import { icon, mark } from './icons.js';
import { post } from './wallet.js';
import { connect, prepare, signOnce, submitSigned } from './checkout.js';

const $=s=>document.querySelector(s);
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const money=n=>'US$ '+(n/100).toLocaleString('en-US',{minimumFractionDigits:2});
const time=n=>new Date(n).toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
const line=(label,value)=>`<div class="line"><span>${label}</span><b>${value}</b></div>`;
const button=(id,label,css='action')=>`<button data-go="${id}" class="${css}">${label}</button>`;
const link=hash=>/^[a-f0-9]{64}$/.test(hash) ? `<a target="_blank" rel="noreferrer" href="https://preprod.cexplorer.io/tx/${hash}">${hash.slice(0,10)}…${hash.slice(-6)} ↗</a>` : '';
const displayMode=value=>value==='Simulación local'?'Local simulation':value;
const storage='kado-plans-v1';
// An uncertain refund can be submitted again verbatim in this tab. Do not
// persist signed transaction bytes in the browser's long-lived storage.
const refundRetries=new Map();
let saved={};
try {
  const records=JSON.parse(localStorage.getItem(storage)||'{}');
  saved=Object.fromEntries(Object.entries(records).filter(([key,o])=>
    /^[a-f0-9]{32}$/.test(key) && key===o?.purchaseId &&
    offers.some(item=>item.id===o.merchantId && item.priceCents===o.amountCents) &&
    (!o.totalMonths || [1,2,3,6].includes(o.totalMonths)) &&
    (!o.funding || (/^[a-f0-9]{64}$/.test(o.funding) && Array.isArray(o.cycles) && o.cycles.length===o.totalMonths-1))));
} catch { /* A new payment is recorded before contacting the provider. */ }
let id=Object.keys(saved).at(-1), order=saved[id], item=offers.find(o=>o.id===order?.merchantId)||offers[0];
let months=order?.totalMonths||3, mode, account, quote, observed, busy='', message='', poll, recovery;
let view=order?.funding?'receipt':order?.closed?'done':order?.status==='SETTLED'?'months':'pay';
const providers=()=>Object.values(window.cardano||{}).filter(p=>typeof p?.enable==='function');
function persist(patch){
  const next={...order,...patch};
  const all={...saved,[id]:next};
  localStorage.setItem(storage,JSON.stringify(all));
  saved=all;
  order=next;
}

function showPay(){
  return `<h1>Pay for the first month</h1><p>Choose a test service. After checkout, choose how many renewals to allow.</p>
    ${offers.map(o=>`<button class="pick" data-go="choose:${o.id}" aria-pressed="${item===o}" ${order?'disabled':''}>
      ${mark(o.id)}<b>${o.name}</b><span class="price">${money(o.priceCents)}<small>per month</small></span>${icon(o===item?'check':'right')}</button>`).join('')}
    ${button('pay',order?'Check pending purchase':'Pay '+money(item.priceCents)+icon('arrow'))}
    <small>${esc(displayMode(mode))} · This test charge does not start a subscription.</small>
    <details><summary>View a previous Cardano demo</summary>
      <p>Cursor · Three months. One Lace signature reserved two renewals. The operator and verifier collected each renewal using their own signatures.</p>
      ${line('Two 3 tADA reserves',link('6720d985c923b18f7322aba159300402250ee0363dfc65432eea8a61cbd90bc3'))}
      ${line('Second-month payment',link('a8afae22ff309b4365faea325310cdc37fbc594730ed225bcc1090874d52f420'))}
      ${line('Third-month payment',link('7e9bbecafea9c8b9b2e01fffd86031288c1542fd3146387f6d2f6cf1a34bc822'))}
      <small>In each cycle, Lithic Sandbox settled US$20 and declined both a US$20.01 charge and a duplicate.</small>
    </details>`;
}
function showMonths(){
  const n=months-1;
  return `<span class="badge">${icon('check')} First month paid</span>
    <h1>How many months in total?</h1>
    <p>Your first payment for ${item.name} counts toward the total.</p>
    <div class="options">${[1,2,3,6].map(m=>`<button class="option" data-go="period:${m}" aria-pressed="${m===months}">${m}<small>${m===1?'month':'months'}</small></button>`).join('')}</div>
    ${line('Allowed renewals',n)}${line('Limit per charge',money(item.priceCents))}
    ${n?line('Test reserve',n*3+' tADA')+`<p>One signature reserves 3 tADA per renewal. Each month lasts five minutes in this demo. The reserves stay in test ADA.</p>`:
      '<p>This plan ends after the first month. You can finish without signing.</p>'}
    ${button(n?'wallet':'finish',n?'Continue with my wallet '+icon('arrow'):'Finish with no renewals')}`;
}
function showWallet(){
  const wallets=providers();
  return `<h1>Connect your wallet</h1>
    <p>In Lace, open Settings → Network → Testnet. Under Cardano, select Preprod and confirm. ${order.funding?'Connect the account that signed the plan.':'Use a test wallet with at least '+(3*(months-1)+7)+' tADA at the change address.'}</p>
    ${wallets.length?wallets.map((p,i)=>button('connect:'+i,icon('wallet')+'Connect '+esc(p.name||'wallet')+icon('right'),'pick')).join(''):
      `<div class="note">No wallet detected. Install <a href="https://www.lace.io/" target="_blank" rel="noreferrer">Lace</a> or <a href="https://eternl.io/" target="_blank" rel="noreferrer">Eternl</a> and reload this page.</div>${button('wallet','Check again')}`}
    ${order.funding?button('receipt','Back to the plan','back'):button('back','Change duration','back')}
    <small>Connecting lets Cardo read your address. Review the transaction before signing.</small>`;
}
function showQuote(){
  const refund=quote.action==='reclaim';
  return `<h1>${refund?'Reclaim your reserve':'Review and sign'}</h1>
    <p>${refund?'Funds return to the original account.':'Permission for '+item.name+' · '+months+' months in total. The first month is paid.'}</p>
    ${line(refund?'Amount to reclaim':'Total reserved',Number(quote.amount)/1e6+' tADA')}
    ${line('Network fee',Number(quote.fee)/1e6+' tADA')}
    ${refund?'':line('Limit per renewal',money(item.priceCents))+line('Sign by',time(quote.authEnd-90000))+line('Final expiry',time(quote.deadline))}
    <div class="note">${refund?'Use collateral from your wallet to reclaim funds.':'The operator and verifier can collect together before each deadline. After that, you can reclaim any remaining funds. A separate output returns another 5 tADA to your address for collateral.'}</div>
    <details><summary>Review transaction details</summary>
      ${(quote.cycles||[]).map(c=>line('Month '+c.cycle+' · 3 tADA',time(c.start)+' – '+time(c.deadline))).join('')}
      ${['owner','operator','attestor','hash'].map((k,i)=>`<small>${['Account holder','Operator','Verifier','Transaction'][i]}</small><code>${esc(quote[k])}</code>`).join('')}
    </details>
    ${account.hasMagic?line('Network verified by wallet','Preprod · 1'):'<label class="check"><input type="checkbox" id="network">I selected Preprod in my wallet</label>'}
    ${button('sign',refund?'Sign the reclaim transaction':'Sign and reserve '+Number(quote.amount)/1e6+' tADA')}
    ${button(refund?'receipt':'back','Cancel','back')}`;
}
function showReceipt(){
  const confirmed=observed?.state==='CONFIRMED';
  const cycles=observed?.cycles?.length?observed.cycles:order.cycles;
  const spent=cycles.filter(c=>c.spent).length;
  const proof=observed?.proof;
  const verified=proof?.funding===order.funding && proof.ownerSignatures===1 &&
    proof.renewals?.length===cycles.length && proof.renewals.every((r,i)=>
      r.hash===cycles[i].transaction && r.ownerSignatures===0 && r.serviceSignatures===2);
  const missing=observed?.state==='PENDING' && observed.depth===0 && Date.now()>order.expiresAt+120000;
  const title=missing?'Funding unconfirmed':!confirmed?'Verifying the reserve':spent===cycles.length?'Reserves closed':
    Date.now()>=order.deadline?'The term ended':'Your permission is signed';
  return `<span class="badge">${icon('shield')} ${confirmed?'Confirmed on Preprod':'Verifying'}</span>
    <h1>${title}</h1>
    <p>${item.name} · ${order.totalMonths} months in total. ${cycles.length===1?'One renewal scheduled.':cycles.length+' renewals scheduled.'}</p>
    ${line('First month','Paid · '+money(item.priceCents))}
    ${Number.isSafeInteger(order.signatureRequests)?line('Signature prompts at setup',order.signatureRequests):''}
    ${cycles.map(c=>{
      const refund=order.refunds?.[c.outputIndex];
      const expired=Date.now()>=c.deadline;
      const pending=refund && !(observed?.checkedAt>refund.expiresAt+120000);
      const status=c.outcome==='RECLAIMED'?'Returned to the account holder':c.outcome==='COLLECTED'?'Collected by the operator':
        c.spent?'Output spent':pending?'Verifying reclaim transaction':!confirmed?'Verifying':expired?'Reclaimable':Date.now()<c.start?'Upcoming':Date.now()<c.authEnd?'Active':'Awaiting settlement';
      return `<div class="cycle"><div class="row"><b>Month ${esc(c.cycle)} · 3 tADA</b><span>${status}</span></div>
        <small>Expires at ${time(c.deadline)} · Output #${esc(c.outputIndex)}</small>
        ${c.transaction?link(c.transaction):refund?link(refund.hash||refund):''}
        ${!c.spent && confirmed && refundRetries.has(refund?.hash) && Date.now()<refund.expiresAt?
          button('retry:'+refund.hash,'Resend the same reclaim transaction','back'):''}
        ${confirmed && !pending && !c.spent && expired?button('refund:'+c.outputIndex,'Reclaim 3 tADA','back'):''}</div>`;
    }).join('')}
    ${line('Funding',link(order.funding))}
    ${verified?`<div class="note"><strong>Signatures verified on Cardano</strong>
      ${line('Your setup signature','1')}${line('Your renewal signatures','0')}
      <p>The operator and verifier signed each payment. Signatures verified for all ${cycles.length+1} transactions.</p></div>`:''}
    <p>${verified?'All reserves in this plan have been spent.':observed?.proof===null?'The payments are recorded. Refresh to verify the signatures again.':missing?'The submission window ended and the reserve is still missing. Check the transaction hash in your wallet before making another purchase.':observed?.state==='STALE'?'The indexer is behind. Try again.':confirmed?
      (item.id==='cursor' && order.mode==='Lithic Sandbox'?'The test settlement runs separately.':'You can reserve and reclaim funds in this demo. Payments are manual.'):'Waiting for three confirmations. You can close this page and come back without another payment or signature.'}</p>
    ${!confirmed && order.uncertain && Date.now()<order.expiresAt?button('resend','Resend the same signed transaction','back'):''}
    ${button('refresh','Refresh status')}${button('new','Try another purchase','back')}`;
}
const screens={pay:showPay,months:showMonths,wallet:showWallet,quote:showQuote,receipt:showReceipt,
  done:()=>`<span class="badge">First month paid</span><h1>This month only</h1><p>No renewals were authorized for ${item.name}.</p>${button('new','Try another purchase')}`};
function draw(){
  clearTimeout(poll);
  const step={pay:0,months:1,wallet:2,quote:2,receipt:3,done:3}[view];
  $('#steps').innerHTML=['Payment','Term','Signature','Done'].map((s,i)=>`<span class="step ${step===i?'current':step>i?'past':''}"><i>${i<step?'✓':i+1}</i>${s}</span>`).join('<hr>');
  $('#summary').innerHTML=`<small>CARDO · TEST CARD</small><h2>${item.name} monthly</h2>
    <div class="amount">${money(item.priceCents)}</div>${line('First payment',order?.status==='SETTLED'?'Approved':'Pending')}
    ${step?line('Duration',months+(months===1?' month':' months')):''}
    ${order?.reference?line('Reference',esc(order.reference)):''}
    <p>${esc(displayMode(order?.mode||mode))} · Cardano Preprod</p>`;
  $('#content').innerHTML=screens[view]();
  const previous=Object.values(saved).filter(o=>o.purchaseId!==id && o.funding);
  if(previous.length)$('#content').insertAdjacentHTML('beforeend','<details><summary>Previous reserves</summary>'+previous.map(o=>button('open:'+esc(o.purchaseId),esc(o.merchantId)+' · '+esc(o.funding.slice(0,10)),'back')).join('')+'</details>');
  $('#notice').textContent=busy||message;
  $('#notice').className=busy?'busy':'';
  if(busy)document.querySelectorAll('button').forEach(b=>b.disabled=true);
  if(!busy && view==='receipt' && (Date.now()<order.deadline+600000 ||
    Object.values(order.refunds||{}).some(r=>Date.now()<r.expiresAt+150000)) &&
    !(observed?.state==='CONFIRMED' && observed.cycles.every(c=>c.outcome)))
    poll=setTimeout(()=>run('poll'),15000);
}

async function resume(){
  const {plan}=await post('resume',order);
  if(!plan)return false;
  persist({...plan,uncertain:true});
  months=plan.totalMonths;
  view='receipt';
  return true;
}

async function run(cmd,arg){
  if(busy)return;
  const checked=$('#network')?.checked;
  busy='Preparing…';message='';
  try {
    if(cmd==='choose'){item=offers.find(o=>o.id===arg);return;}
    if(cmd==='period'){months=Number(arg);return;}
    if(cmd==='new'){order=id=account=quote=observed=undefined;months=3;view='pay';return;}
    if(cmd==='open'){
      id=arg;order=saved[id];item=offers.find(o=>o.id===order.merchantId);
      months=order.totalMonths;account=quote=observed=undefined;cmd='receipt';
    }
    if(cmd==='pay'){
      if(!order){
        id=crypto.randomUUID().replaceAll('-','');
        persist({purchaseId:id,merchantId:item.id,amountCents:item.priceCents});
      }
      busy='Verifying the first payment…';draw();
      const result=await post('checkout',order);
      if(result.status!=='SETTLED'||result.purchaseId!==id)throw new Error('Payment unconfirmed.');
      persist(result);view='months';return;
    }
    if(cmd==='finish'){if(await resume())return;persist({closed:true,totalMonths:1});view='done';return;}
    if(cmd==='back'){quote=null;view='months';return;}
    if(cmd==='wallet'){if(!order.funding && await resume())return;view='wallet';return;}
    if(cmd==='connect'){
      const provider=providers()[Number(arg)];
      busy='Approve the connection in your wallet…';draw();
      account=await connect(provider,order.addressHex);
      if(order.funding && recovery==='resend'){
        const {plan,signed}=await post('resume',order);
        if(plan?.funding!==order.funding || !signed)throw new Error('The submission expired or does not match this reserve.');
        const ok=await submitSigned(account.api,signed,plan.funding);
        persist({uncertain:!ok});
        view='receipt';return;
      }
      busy='Preparing the reserves on Preprod…';draw();
      quote=await prepare(account,order.funding?{action:'reclaim',funding:order.funding,outputIndex:recovery}:
        {...order,totalMonths:months,action:'plan'});
      view='quote';return;
    }
    if(cmd==='receipt'||cmd==='refresh'||cmd==='poll'){
      view='receipt';quote=null;
      if(cmd!=='poll'){busy='Checking Cardano…';draw();}
      const checkedAt=Date.now();
      observed={...await post('plan-status',order),checkedAt};return;
    }
    if(cmd==='retry'){
      const retry=refundRetries.get(arg);
      if(!retry || retry.funding!==order.funding || Date.now()>=retry.expiresAt)
        throw new Error('Submission expired. Refresh the reserve status.');
      busy='Resending the same reclaim transaction…';draw();
      if(await submitSigned(retry.api,retry.signed,arg)){
        refundRetries.delete(arg);
        message='Reclaim transaction submitted. Waiting for confirmation.';
      }else message='The submission is still unconfirmed. Look up the hash.';
      return;
    }
    if(cmd==='refund'||cmd==='resend'){
      recovery=cmd==='resend'?cmd:Number(arg);
      view='wallet';return;
    }
    if(cmd==='sign'){
      busy='Review the request in your wallet…';draw();
      const ok=await signOnce(account,quote,checked,(hash,signed)=>{
        if(quote.action==='plan')persist({funding:hash,addressHex:account.addressHex,start:quote.start,
          deadline:quote.deadline,cycles:quote.cycles,totalMonths:months,expiresAt:quote.expiresAt,uncertain:true});
        else {
          persist({refunds:{...order.refunds,[quote.outputIndex]:{hash,expiresAt:quote.expiresAt}}});
          refundRetries.set(hash,{api:account.api,signed,expiresAt:quote.expiresAt,funding:order.funding});
          setTimeout(()=>refundRetries.delete(hash),Math.max(0,quote.expiresAt-Date.now()));
        }
      },post,()=>{
        if(quote.action==='plan')persist({signatureRequests:(order.signatureRequests||0)+1});
      });
      if(ok)refundRetries.delete(quote.hash);
      if(ok && quote.action==='plan')persist({uncertain:false});
      if(!ok)message='Submission unverified. Check the hash before trying again.';
      view='receipt';quote=null;observed=null;
    }
  }catch(e){
    if(cmd==='sign' && quote?.action==='plan' && e.code!==2){
      try { if(await resume()){message='Signature recorded. Check the status before resubmitting.';return;} }
      catch { /* The original error still applies. */ }
    }
    message=e.code===2?'Signature canceled. The first payment is still recorded.':e.message||'The transaction was not completed.';
  }finally{busy='';draw();}
}
$('#content').addEventListener('click',e=>{
  const action=e.target.closest('[data-go]')?.dataset.go;
  if(action)run(...action.split(':'));
});
try { ({mode}=await post('mode',{}));if(view==='months' && order.mode===mode)await resume();draw();if(view==='receipt')run('refresh'); }
catch { $('#content').textContent='Start Cardo with npm run product and open port 4182.'; }
