import { cardLoad, grossForNet, usd } from '/amounts.js'
import { cash, amount, e, line, label, btn, tag, when, title, processing } from './ui.js'
import { call } from './client.js'

export function dollars(name,value='',text='Amount in USD') {
  return `<label>${e(text)}<span class="dollars"><span>$</span><input name="${name}" required
    inputmode="decimal" autocomplete="off" maxlength="8" placeholder="0.00" value="${e(value)}"></span></label>`
}
export const field=(name,text,limit,value='')=>`<label>${e(text)}<input required name="${name}"
  maxlength="${limit}" value="${e(value)}" autocomplete="off"></label>`
export const select=(name,text,items)=>`<label>${e(text)}<select name="${name}">${items.map(([key,v])=>
  `<option value="${e(key)}">${e(v)}</option>`).join('')}</select></label>`
export const money=s=>usd(s.trim().replace(',','.'))

function source(m,preferBalance,deposit,direct) {
  const choices=[['USDCx','USDCx · Cardano'],['ADA','ADA · Cardano']]
  if(deposit) choices.reverse()
  else if(direct && m.free>0) {
    const balance=['balance','Cardo balance · '+cash(m.free)]
    if(preferBalance) choices.unshift(balance)
    else choices.push(balance)
  }
  return select('asset','Pay from',choices)+
    '<div id="wallet-pricing"'+(preferBalance?' hidden':'')+'>'+
    select('pricing','Price',[['model','Fixed rate'],['near','Live estimate']])+
    `<small>${amount(m.usdcx,'USDCx')} · ${amount(m.treasury,'tADA')}</small></div>`
}
function quoteRows(q) {
  const extra=q.dex ? (+q.dex.aggregatorFee + +q.dex.dexFee + +q.dex.deposit).toFixed(6) : q.maxAda
  const fees=q.dex && q.mode==='preview' ? line('Swap fees',Number((+q.dex.aggregatorFee + +q.dex.dexFee).toFixed(6))+' ADA')+
    (q.dex.deposit==='0'?'':line('ADA deposit',q.dex.deposit+' ADA')) : ''
  return `<div class="summary"><small>${q.mode==='simulated'?'You pay':'Estimated payment'}</small>
    <strong>${e(q.dex?q.dex.input+' USDCx':q.maxAda+' ADA')}</strong>${fees}</div>
    <details><summary>${q.mode==='simulated'?'Conversion':e(q.source)}</summary>
    ${q.dex ? line('Minimum output',q.dex.floor+' ADA') : ''}
    ${line('ADA budget',q.maxAda+' ADA')}${line('USDT on Polygon',q.output+' USDT')}
    ${line('Estimate until',new Date(q.expiresAt).toLocaleTimeString('en-US'))}
    </details>
    ${q.mode==='preview'?`<details id="estimate" data-asset="${e(q.dex?.input??'0')}" data-ada="${e(extra)}" data-expiry="${e(q.expiresAt)}">
      <summary>Check wallet balance</summary><small>Read only · Stays on this device</small>
      <div class="actions">${btn('compare-wallet','Lace','pill','wallet','lace')}${btn('compare-wallet','Eternl','pill','wallet','eternl')}</div>
      <p role="status"></p></details><small>Cardano network fees excluded.</small>`:''}`
}

// Use the same cent arithmetic for the draft estimate and the submitted request.
function topUp(value,direct) {
  const cents=usd(value.trim().replace(',','.'),500)
  return cardLoad(direct?grossForNet(cents):cents)
}

function watchTopUp(direct,remaining) {
  const preview=document.getElementById('load-preview')
  const form=preview.closest('form')
  const input=form.elements.amount
  const submit=form.querySelector('button[type=submit]')
  input.setAttribute('aria-describedby',preview.id)
  const update=()=>{
    submit.disabled=true
    input.removeAttribute('aria-invalid')
    if(!input.value.trim()) {
      preview.replaceChildren()
      return
    }
    let load
    try { load=topUp(input.value,direct) }
    catch (error) {
      input.setAttribute('aria-invalid','true')
      preview.textContent=error.message
      return
    }
    const {gross,net}=load
    if(gross>remaining) input.setAttribute('aria-invalid','true')
    else submit.disabled=false
    const fee=line('Fee',cash(gross-net))
    const total=direct?line('Total to pay',cash(gross)):line('Card receives',cash(net))
    const limit=gross>remaining?`<p class="error">Over the funding limit by ${cash(gross-remaining)}. ${cash(remaining)} available.</p>`:
      direct?'':line('Funding left after approval',cash(remaining-gross))
    preview.innerHTML=fee+total+limit
  }
  input.addEventListener('input',update)
  update()
}

export function funding({show,send,d},kind,card,holder=d.actor,target,scenario) {
  const personal=d.space.kind==='personal'
  const issuing=kind==='issue'
  const loading=kind==='load'
  const deposit=kind==='fund'
  const returning=kind==='return'
  const withdraw=kind==='withdraw'
  const direct=personal && (issuing || loading)
  const viaWallet=direct || deposit
  const {name,remaining}=d.members.find(m=>m.person===holder)
  const subject=scenario?'Interrupted top-up':issuing?'Virtual card':
    personal && (loading || deposit)?'Add money':loading?'Request funds':label[kind]
  // A suggested payment must keep its full amount even if the free balance is short.
  const useBalance=direct && !scenario && d.money.free>=(issuing?d.tariff.issue:grossForNet(target??500))
  target??=useBalance && loading?cardLoad(Math.min(d.money.free,grossForNet(2000))).net:2000
  const review=(req,quote)=>{
    let lines=card?line('Card',name+' · '+card.tail):line('For',name)
    if(issuing) lines+=line('One-time fee',cash(req.fee))+line('Initial balance','$0.00')
    else if(loading) lines+=line('Gross amount',cash(req.amount))+line('Fee',cash(req.fee))+
      line('Card receives',cash(req.amount-req.fee))+
      line('Available after',cash(card.available+req.amount-req.fee))+
      (personal?'':line('Funding left after approval',cash(remaining-req.amount)))
    else if(req.amount!=null) lines+=line(kind==='budget'?'Monthly limit':'Amount',cash(req.amount))
    if(personal && deposit) lines+=line('Cardo balance after',cash(d.money.free+req.amount))
    if(direct && !quote) lines+=line('Cardo balance after',cash(d.money.free-(req.amount??req.fee)))
    if(returning) lines+=line('To',personal?'Cardo balance':'Treasury balance')+
      line('Left on card',cash(card.balance-req.amount))
    if(withdraw) lines+=line('Wallet receives',amount(req.amount*10000,'USDCx'))+
      '<small>Fixed rate · 1 USD = 1 USDCx</small>'
    if(kind==='retire') lines+='<small>This card will stay frozen. Its history will remain available.</small>'
    if(!personal) lines+=line('Purpose',req.purpose)
    const confirm=personal ? (issuing?'Create card':loading?'Add '+cash(req.amount-req.fee):
      withdraw?'Withdraw '+cash(req.amount):returning?'Return '+cash(req.amount):deposit?'Add '+cash(req.amount):subject) : 'Request approval'
    show(scenario?subject:'Review', (quote ? quoteRows(quote) : '')+lines,
      scenario?'Simulate lost reply':quote?.mode==='preview'?'Use this estimate':confirm,
    (_,key)=>send('requests',req,key))
  }
  let form=''
  if(issuing) form=line('Card type','Online · USD')+line('One-time fee',cash(d.tariff.issue))
  else if(!['retire','unfreeze'].includes(kind)) {
    const available=returning?card.available:withdraw?d.money.free:null
    if(available!==null) form+=line('Available',cash(available))
    const starter=personal && deposit?d.tariff.issue+grossForNet(1000):2000
    const value=available!==null?(Math.min(available,1000000)/100).toFixed(2):direct?String(target/100):deposit?(starter/100).toFixed(2):''
    form+=dollars('amount',value,loading&&direct?'Add to card in USD':
      kind==='budget'?'Monthly funding limit in USD':'Amount in USD')
    if(returning) form+=line('Destination',personal?'Cardo balance':'Treasury balance')
    if(withdraw) form+=line('Destination','Cardano wallet')
    if(loading) form+='<small>'+(direct?'Minimum $5 · Fees added separately':
      'Minimum $5 · '+cash(remaining)+' of funding left this month, including fees')+'</small>'+
      '<div id="load-preview" role="status" aria-atomic="true"></div>'
  }
  if(scenario) form+='<small>The processor will finish the top-up without replying. Check the original receipt to recover it.</small>'
  else if(viaWallet) form+=source(d.money,useBalance,personal && deposit,direct)
  if(!personal) form+=field('purpose','Purpose',120,issuing?'Online payments':label[kind])
  const submit=async f=>{
    const req={kind,holder,fee:0,purpose:f.purpose || label[kind],scenario}
    if(issuing) Object.assign(req,{fee:d.tariff.issue,product:'online',acceptFee:true})
    else if(loading) {
      const {gross,net}=topUp(f.amount,direct)
      if(gross>remaining) throw Error('Choose a lower amount. Only '+cash(remaining)+' remains for funding, including fees.')
      req.amount=gross
      req.fee=gross-net
    } else if(!['retire','unfreeze'].includes(kind)) {
      req.amount=usd(f.amount.trim().replace(',','.'),kind==='budget'?0:deposit?500:1)
    }
    if(card) Object.assign(req,{card:card.id,version:card.version})
    if(returning && req.amount>card.available) throw Error('This exceeds the available card balance.')
    if(withdraw && req.amount>d.money.free) throw Error('This exceeds the available balance.')
    if(direct && f.asset==='balance') {
      if((req.amount??req.fee)>d.money.free) throw Error('Choose a smaller amount or pay from Cardano.')
      return review(req)
    }
    if(!viaWallet) return review(req)
    req.route=direct?'direct':'deposit'
    const {id,quote}=await call('funding/quotes',{gross:issuing?req.fee:req.amount,
      card:card?.id??null,route:req.route,pricing:scenario?'model':f.pricing,asset:scenario?'USDCx':f.asset})
    req.offer=id
    review(req,quote)
  }
  if(!form) return submit({})
  show(subject,form,'Review',submit)
  if(loading) watchTopUp(direct,remaining)
}

export async function previewPayment(context,id,value) {
  const p=await call('payments/check',{id,amount:value})
  const status=p.reason??'covered'
  const action=p.topUp?btn('cover-payment','Add '+cash(p.topUp),'pill primary wide','plus',p.card+'/'+p.topUp):
    btn('close','Done','pill primary wide')
  const detail=!p.reason?cash(p.after)+' left':p.reason==='short'?cash(p.short)+' short':'Card unavailable'
  const hint=p.topUp>p.short?'Minimum top-up $5':p.reason==='short' && !p.topUp?'Check your funding limit.':''
  context.show('Next payment',line('Merchant',p.merchant)+line('Available',cash(p.available))+
    (p.held?line('Already on hold',cash(p.held)):'')+
    dollars('amount',(p.amount/100).toFixed(2))+
    `<div id="payment-result"><div class="summary verdict" role="status">
      <div class="pair"><b>${e(detail)}</b>${tag(status)}</div></div>
      ${hint?'<small>'+hint+'</small>':''}<small>Balance check only · No payment scheduled</small>${action}</div>`,
    'Check amount',f=>previewPayment(context,id,money(f.amount)))
}

export async function previewBudget({show,d},amount) {
  const result=amount===undefined?null:await call('budget/preview',{amount})
  const b=result??d.budget
  const value=amount??Math.max(500,b.remaining)
  const presets=[b.remaining,b.remaining+100,b.remaining+20000].filter(n=>n>=500 && n<=1000000)
  const why=b.reason==='paused'?'Funding paused':b.reason==='balance'?'Insufficient treasury funds':
    b.reason==='reserved'?'Some funds are reserved':b.reason==='allowance'?cash(b.excess)+' over the limit':'Within budget'
  const verdict=result?`<div id="budget-result"><div role="status" class="summary verdict">
    <div class="pair"><b>${cash(b.amount)}</b>${tag(b.accepted?'fits':'blocked')}</div>
    <div>${e(why)}</div>${b.accepted?line('Would remain',cash(b.remaining-b.amount)):''}</div>
    <details><summary>Cardano · emulator</summary>
    ${line('Plutus evaluation',b.validatorAccepted?'Passed':'Rejected')}${line('Signatures',b.signatures)}
    ${line('State output',b.input)}${line('Block',b.block)}${line('Policy',b.unit.slice(0,56))}</details></div>`:''
  show('Check amount',line('Remaining',cash(b.remaining))+dollars('amount',(value/100).toFixed(2))+
    `<div class="actions presets">${presets.map(n=>btn('preview-preset',cash(n),'pill','',n)).join('')}</div>`+
    '<small>Company limit only · No funds move</small>'+verdict,
    'Check amount',f=>previewBudget({show,d},money(f.amount)))
}

export async function verifyPayment({show},id) {
  const check=await call('funding/verify?id='+encodeURIComponent(id))
  show('Cardano payment',`<div class="pair">${tag('confirmed')}<small>Yaci devnet</small></div>
    <div class="summary"><small>Paid on Cardano</small><strong>${amount(check.lovelace,'tADA')}</strong></div>
    ${line('Payment block',check.block)}${line('Recovery block',check.recoveryBlock)}
    ${line('Total test fees',amount(check.fees,'tADA'))}
    <details><summary>Transaction ID</summary>${line('Payment',check.release)}</details>
    ${btn('request','Back to receipt','pill wide','back',id)}`)
}

export function requestInfo({show,d},id) {
  const r=d.requests.find(t=>t.id===id)
  const personal=d.space.kind==='personal'
  const canDecide=r.state==='pending' && d.actor===r.reviewer
  const canCheck=(r.outcome==='review' || processing(r)) && (d.rights.finance || [r.holder,r.actor,r.reviewer].includes(d.actor))
  const refs=[['Cardano swap',r.dex],['Cardano release',r.release],['Conversion',r.swap],['Transfer',r.transfer],['Credit',r.credit],['Test payout',r.payout]]
  const proof=refs.some(([,value])=>value)
  const evidence=r.proof
  const result=r.outcome ?? r.state
  const cost=r.usdcx ? amount(+r.usdcx,'USDCx'):r.lovelace?amount(+r.lovelace,'ADA'):''
  const subject=r.kind==='load'?'Card funding':personal && r.kind==='fund'?'Deposit':label[r.kind]
  const net=r.amount-r.fee
  show(subject,`<div class="pair">${tag(result)}<small>${when(r.created)}</small></div>
    ${r.kind==='load'?`<div class="summary funding-result"><small>${result==='done'?'Credited to card':r.state==='pending'?'Proposed card credit':'Card credit requested'}</small><strong>${cash(net)}</strong></div>`:''}
    ${personal?'':line('Requested by',r.requester)+(r.actor===r.holder?'':line('For',r.beneficiary))}
    ${r.tail?line('Card','•• '+r.tail):''}
    ${cost?line('Wallet',cost):''}
    ${r.kind==='budget'?line('Monthly funding',cash(r.amount)):r.amount&&r.kind!=='issue'?line('Gross amount',cash(r.amount)):''}
    ${r.fee?line('Fee',cash(r.fee)):''}
    ${r.outcome==='failed'||r.state==='declined'||r.state==='expired'?'<small>This request is closed. Check the current balance before starting another request.</small>':''}
    ${r.kind==='return'?line('To',d.space.kind==='personal'?'Cardo balance':'Treasury balance'):''}
    ${r.kind==='withdraw'?line('Wallet',amount(r.amount*10000,'USDCx')):''}
    ${personal?'':line('Purpose',r.purpose)}${r.approver?line('Reviewer',r.approver):''}
    ${r.state==='pending'?line('Expires',when(r.expires)):r.decided?line('Decision',when(r.decided)):''}
    ${r.stage && r.outcome!=='done'?line('Stage',title(r.stage.replaceAll('_',' '))):''}
    ${r.allocation?`<details><summary>Cardano budget · emulator</summary>
      ${line('Release signers',r.allocation.signatures)}${line('Block',r.allocation.block)}
      ${line('Previous state',r.allocation.input)}${line('Release output',r.allocation.output)}
      ${line('Order commitment',r.allocation.intent)}</details>`:''}
    ${evidence?`<details><summary>Cardano · ${evidence.network==='yaci'?'Yaci':'emulator'}</summary>
      ${evidence.network==='yaci'?btn('verify-payment','Verify payment','pill primary wide','shield',id):''}
      ${line('Pricing',r.source)}
      ${line('Block',evidence.block)}${line('Release signers',evidence.signatures)}
      ${line('Total test fees',amount(evidence.fees,'tADA'))}${line('Release output',r.release)}
      ${line('Order commitment',evidence.intent)}${line('Recovery',evidence.close)}</details>`:''}
    ${proof?`<details><summary>References</summary>${refs.filter(([,v])=>v).map(([name,v])=>line(name,v)).join('')}</details>`:''}
    ${canCheck?'<small>Waiting for confirmation. Do not send again.</small>'+
      btn('check-status','Check status','pill primary wide','back',id):''}
    ${canDecide?btn('approve',r.kind==='load'?'Approve '+cash(r.amount):'Approve','pill primary wide','check',id)+btn('decline','Decline','pill wide','',id):''}`)
}
