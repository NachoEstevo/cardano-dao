import { icon } from '/icons.js'

const glyphs={
  home:'M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z',
  activity:'M3 7h17m-5-5 5 5-5 5M21 17H4m5-5-5 5 5 5',
  people:'M2 20v-2a6 6 0 0 1 12 0v2m-6-10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M16 4a3.5 3.5 0 0 1 0 6m1 3a6 6 0 0 1 5 6v1',
  requests:'M6 3h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm2 9 3 3 5-6',
  bell:'M4 17c3-4 1-8 3-11a6 6 0 0 1 10 0c2 3 0 7 3 11ZM9 20q3 4 6 0',
  chevron:'m6 9 6 6 6-6', more:'M5 12h.2M12 12h.2M19 12h.2',
  exit:'M10 4H4v16h6M9 12h12m-5-5 5 5-5 5',
  snow:'M12 2v20M3 7l18 10M3 17 21 7M9 4l3 3 3-3M9 20l3-3 3 3M3 10l4-1-1-4m15 9-4 1 1 4M3 14l4 1-1 4M21 10l-4-1 1-4',
  download:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  shop:'M3 9h18l-2-6H5L3 9Zm1 0v12h16V9M9 21v-7h6v7',
  copy:'M8 8h12v13H8zM4 16V3h12',
  bank:'m3 9 9-6 9 6H3Zm3 3v5m6-5v5m6-5v5M3 21h18',
  help:'M9 9a3 3 0 1 1 5 2c-1 1-2 1-2 3m0 3h.01M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0',
  receipt:'M5 3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2-3 2zM9 9h6m-6 5h5',
  back:'m10 5-7 7 7 7M3 12h18'
}
export const ico = name=>Object.hasOwn(glyphs,name) ?
  `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${name==='more'?3.4:1.75}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${glyphs[name]}"/></svg>` : icon(name)
export const e = text=>String(text ?? '').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))
export const cash = n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100)
export const amount = (n,unit)=>new Intl.NumberFormat('en-US',{maximumFractionDigits:6}).format(n/1e6)+' '+unit
export const day = value=>new Date(value).toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'})
export const when = value=>new Date(value).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
export const title = text=>text[0].toUpperCase()+text.slice(1)
export const label = { issue:'New card',fund:'Treasury funding',load:'Card top-up',budget:'Funding limit',
  return:'Return funds',withdraw:'Withdrawal',unfreeze:'Unfreeze',retire:'Retire card' }
export const avatar = name=>`<span class="avatar">${e(name.split(' ').map(w=>w[0]).join('').toUpperCase().slice(0,2))}</span>`
export const btn=(action,text,style='pill',symbol='',id='')=>`<button type="button" class="${style}" data-act="${action}" data-id="${e(id)}">${symbol?ico(symbol):''}${e(text)}</button>`
export const quick=(action,text,symbol,id='')=>`<button type="button" class="quick" data-act="${action}" data-id="${e(id)}"><span>${ico(symbol)}</span>${e(text)}</button>`
export const iconBtn=(action,text,symbol,id='')=>`<button type="button" class="circle" title="${e(text)}" aria-label="${e(text)}" data-act="${action}" data-id="${e(id)}">${ico(symbol)}</button>`
export const line=(key,value)=>`<div class="line"><span>${e(key)}</span><b>${e(value)}</b></div>`
export const tag=text=>`<span class="tag ${['settled','done','confirmed','eligible','approved','reviewed','active','fits','covered','balanced'].includes(text)?'good':(['declined','blocked','removed','failed','short'].includes(text)?'bad':['pending','review','changes','queued','sent'].includes(text)?'wait':'')}">${e(title(text))}</span>`
export const subhead=(name,right='')=>`<div class="subhead"><h2>${e(name)}</h2>${right}</div>`
export const empty = text=>`<div class="empty">${e(text)}</div>`
export const logo = '<span class="logo">CARDO</span>'
export const testBadge='<button class="test-badge" data-act="about-demo" aria-label="About the demo">Demo</button>'
export const processing=r=>r?.outcome==='queued' || r?.outcome==='sent'
export function paymentProgress(r) {
  const text=r.outcome==='queued'?'Preparing payment':
    r.route!=='balance' && ['dispatch','dex'].includes(r.stage)?'Confirming on Cardano':
      r.kind==='issue'?'Creating card':'Adding '+cash(r.amount-r.fee)
  return `<div class="processing" role="status"><span class="spinner" aria-hidden="true"></span>${text}</div>`
}

export function merchantMark(name) {
  return `<span class="merchant">${e(name[0]?.toUpperCase())}</span>`
}
export function row(action,id,symbol,headline,sub,value='',meta='') {
  return `<button type="button" class="row" data-act="${action}" data-id="${e(id)}">${symbol}
    <span class="text"><b>${e(headline)}</b><small>${e(sub)}</small></span>
    <span class="end"><b>${e(value)}</b><small>${e(meta)}</small></span>${ico('right')}</button>`
}
export function transactionRow(t,personal,ownCard=false) {
  let status=title(t.state)
  if(t.state==='settled') {
    if(t.kind==='refund') status='Refund'
    else if(t.refunded) status=t.refunded===t.amount?'Refunded':'Partial refund'
    else if(t.kind==='purchase'&&!personal) status={submitted:'Submitted',changes:'Changes requested',reviewed:'Reviewed'}[t.receipt]??'Missing receipt'
    else status=''
  }
  const sign=['declined','reversed'].includes(t.state)?'':t.kind==='refund'?'+':'−'
  return row('transaction',t.id,merchantMark(t.merchant),t.merchant,
    [day(t.happened),personal||ownCard?'':t.name,t.kind==='fee'?'Fee':''].filter(Boolean).join(' · '),
    sign+cash(t.amount),status)
}
export function requestRow(r,personal=false) {
  const direct=r.kind==='load'&&r.route==='direct'
  const sub=direct?'•• '+(r.tail ?? 'Card'):r.beneficiary
  const text=r.state==='pending'?sub+' · '+r.purpose:sub
  const state=processing(r)?'Processing':r.outcome==='review'?'Under review':title(r.outcome ?? r.state)
  return row('request',r.id,`<span class="round">${ico(r.kind==='issue'?'card':r.kind==='fund'?'wallet':'activity')}</span>`,
    r.kind==='fund' && personal===true?'Deposit':label[r.kind],text,r.amount ? cash(direct?r.amount-r.fee:r.amount):'',state)
}

// The list shortcut and the transaction drawer offer the same receipt action.
export function receiptAction(d,t) {
  if(t.kind!=='purchase' || t.state!=='settled') return
  if(t.holder===d.actor && (!t.receipt || t.receipt==='changes'))
    return ['expense',t.receipt?'Update receipt':'Add receipt']
  if(d.rights.finance && t.holder!==d.actor && t.receipt==='submitted')
    return ['receipt-view','Review expense']
}

export function recent(d,rows,ownCard=false) {
  const personal=d.space.kind==='personal'
  return rows.map(t=>{
    const item=transactionRow(t,personal,ownCard)
    const task=!personal && receiptAction(d,t)
    if(!task) return item
    return `<div class="receipt-task">${item}${btn(task[0],task[1],'link','receipt',t.id)}</div>`
  }).join('')
}

export function budgetMeter(max,used,description) {
  return `<progress aria-label="${e(description)}" max="${max||1}" value="${Math.min(used,max)}"></progress>`
}

export function fundingOverview(d) {
  const b=d.budget
  if(!b) return d.rights.finance ? `<section class="tile">${subhead('Monthly budget')}
    ${d.rights.manage?btn('open-budget','Open budget','pill primary','plus'):empty('Waiting for the owner')}</section>`:''
  const month=new Date(b.period+'T00:00:00Z').toLocaleDateString('en-US',{month:'long',timeZone:'UTC'})
  return `<section class="tile budget spotlight">
    <div class="pair"><span>${e(month)} limit left</span>${d.rights.finance?btn('preview-budget','Check amount','pill','shield'):''}</div>
    <strong class="display">${cash(b.remaining)}</strong>
    ${budgetMeter(b.limit,b.used+b.committed,'Funding used and reserved')}
    <div class="pair"><small>${cash(b.used)} used${b.committed?' · '+cash(b.committed)+' reserved':''}</small>
      <small>${cash(b.limit)} limit</small></div>
    <small>Top-ups and fees count toward the limit.</small>
  </section>`
}

export function toDo(d) {
  const pending=d.requests.filter(r=>r.state==='pending')
  const task=d.rights.finance && d.activity.rows.find(t=>t.holder!==d.actor && receiptAction(d,t))
  const n=d.summary.missing
  const link=(act,id,icon,name,hint)=>row(act,id,`<span class="round">${ico(icon)}</span>`,name,hint)
  const work=(task?link('receipt-view',task.id,'check','Review expense',task.merchant+' · '+cash(task.amount)):'')+
    (pending.length===1?link('request',pending[0].id,'requests','1 pending request',
      pending[0].beneficiary+' · '+label[pending[0].kind]+' · '+cash(pending[0].amount)):
      pending.length?link('page','Requests','requests',pending.length+' pending requests','Check amounts and approval status'):'')+
    (n?link('metric','missing','receipt',n+' missing receipt'+(n===1?'':'s'),'Find purchases without a receipt'):'')
  return `<section class="tile tasks">${subhead(d.rights.finance?'Needs attention':'Receipt tracking')}
    ${work||empty('No outstanding items here.')}</section>`
}

export function breakdown(d) {
  const {summary:s,money:m}=d
  const stat=(name,value,id)=>btn('metric',name+' · '+cash(value),'link','right',id)
  return `<details class="report"><summary>Spending details</summary>
    <div>${stat('Settled spend',s.spend,'spend')}${stat('Pending purchases',s.pending,'pending')}
    ${stat('Refunds',s.refunds,'refunds')}${stat('Fees',s.fees,'fees')}</div>
    <h3>Current balances</h3>${line('On cards',cash(m.cards))}${line('Reserved',cash(m.reserved))}
    ${line('Under review',cash(m.restricted))}</details>`
}
