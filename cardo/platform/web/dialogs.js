import { cash, btn, line, avatar, row, when, title, tag, e, empty } from './ui.js'
import { call, receiptFile } from './client.js'
import { walletBalance,shortfall } from './wallet.js'
import { funding, requestInfo, verifyPayment, field, select, dollars, money, previewBudget, previewPayment } from './money.js'

function manage({d,show},card) {
  const admin=d.rights.manage
  const holder=card.holder===d.actor
  const active=card.desired==='active' && card.state==='active' && !card.blocked
  const company=d.space.kind==='company'
  const canLoad=active && !d.space.paused && (holder||d.rights.finance) && !d.requests.some(r=>
    r.card===card.id && ['queued','sent','review'].includes(r.outcome))
  const frozen=card.desired==='frozen' && card.state==='frozen' && !card.blocked
  const member=d.members.find(m=>m.person===card.holder)
  if(member.status==='removed') {
    const review=d.cases.find(c=>c.topic==='offboarding'&&c.target===card.id)
    return show('Card •• '+card.tail,line('Holder',card.name)+line('Access','Removed')+
      line('Card status',card.state==='frozen'?'Frozen':'Freeze requested')+
      line('Balance',cash(card.balance))+line('Pending',cash(card.held))+
      '<small>Check outstanding payments and recover any remaining funds with the issuer.</small>'+
      (review?btn('case-detail','View recovery case','pill wide','help',review.id):''))
  }
  const choice=(key,text,icon)=>btn(key,text,'pill wide',icon,card.id)
  show('Card •• '+card.tail,
    line('Holder',card.name)+line('Balance',cash(card.balance))+line('Pending',cash(card.held))+
    line('Available',cash(card.available))+line('Monthly funding left',cash(member.remaining))+
    (canLoad?choice('add',company?'Request funding':'Add money','plus'):'')+
    (canLoad && card.available>0?choice('return','Return funds','up'):'')+
    (active && (holder||admin)?choice('freeze','Freeze','snow'):'')+
    (frozen && card.balance>0?'<small>Unfreeze to return funds. Only unfreeze a card you trust.</small>':'')+
    (frozen && admin?choice('unfreeze','Unfreeze','play'):'')+
    (frozen && !card.balance && !card.held && (holder||d.rights.finance)?choice('retire','Retire card','close'):'')+
    (holder?choice('case','Get help','help'):''))
}

function member({d,show},person) {
  const m=d.members.find(v=>v.person===person)
  const card=d.cards.find(c=>c.holder===person)
  const employee=m.roles.includes('employee')
  const manage=d.rights.manage && m.status==='active'
  show(m.name,line('Role',m.roles.map(title).join(' · '))+line('Access',title(m.status))+
    (employee?line('Monthly funding limit',cash(m.cap))+line('Used',cash(m.used))+
      line('Remaining',cash(m.remaining))+line('Settled spend',cash(m.spent ?? 0))+
      line('Missing receipts',m.missing ?? 0):'')+
    (card?btn('manage-card','Card •• '+card.tail,'pill wide','card',card.id):
      manage && employee?btn('for-employee','Request a card','pill primary wide','plus',person):'')+
    (manage && employee?btn('budget','Change funding limit','pill wide','wallet',person):'')+
    (manage && !m.roles.includes('owner') && person!==d.actor?btn('remove','Remove access','link danger wide','',person):''))
}

function transaction({show,d},t) {
  const own=t.holder===d.actor
  const control=own || d.rights.finance
  let text=`<div class="pair"><strong class="price">${cash(t.amount)}</strong>${tag(t.state)}</div>`+
    line('Card',t.name+' · •• '+t.tail)+line('Type',title(t.kind))+
    (t.category?line('Category',t.category):'')+
    (t.refunded?line('Refunded',cash(t.refunded))+line('Net spend',cash(t.amount-t.refunded)):'')+
    line('Created',when(t.happened))+(t.posted?line('Posted',when(t.posted)):'')+
    (t.state==='pending'?'<small>This hold reduces the available balance until it settles or is released.</small>':'')+
    (t.state==='declined'||t.state==='reversed'?'<small>No money was taken for this transaction.</small>':'')+
    '<details><summary>References</summary>'+line('Transaction',t.id)+(t.parent?line('Original purchase',t.parent):'')+'</details>'
  if(t.parent && d.activity.rows.some(row=>row.id===t.parent))
    text+=btn('transaction','Original purchase','pill wide','back',t.parent)
  const option=(action,label,icon)=>btn(action,label,'pill wide',icon,t.id)
  if(control && t.kind==='purchase') {
    if(own && d.space.kind==='personal' && ['settled','declined'].includes(t.state) && d.cards.some(c=>c.id===t.card))
      text+=option('preview-payment','Check next payment','wallet')
    if(t.state==='settled') {
      if(t.receipt) text+=option('receipt-view',!own && t.receipt==='submitted'?'Review expense':'Receipt · '+title(t.receipt),'receipt')
      if(own && (!t.receipt || t.receipt==='changes'))
        text+=btn('expense',t.receipt?'Update receipt':'Add receipt','pill primary wide','receipt',t.id)
      else if(!own && !t.receipt) text+=line('Receipt','Missing')
      if(t.refunded<t.amount) text+=option('refund','Test refund','back')
    }
    if(t.state==='pending') text+=option('capture','Settle payment','check')+option('reverse','Release hold','back')
    if(['pending','settled'].includes(t.state)) text+=option('dispute','Report a problem','help')
  }
  show(t.merchant,text)
}

// The existing expense API stores one note. Keep its original purpose readable
// to older clients while showing the optional details separately in Cardo.
function expenseFields(note='') {
  const [details,reason]=note.split(' — No receipt · ')
  const [purpose,center]=details.split(' — Cost center · ')
  return {purpose,center,reason}
}

async function editReceipt(d,t,post) {
  const company=d.space.kind==='company'
  const previous=t.receipt?await call('receipt?id='+t.id):null
  const {purpose,center,reason:priorReason}=expenseFields(previous?.note)
  let attachment=previous?.image
  post(t.receipt?'Update receipt':'Add receipt',line(t.merchant,cash(t.amount))+
    (previous?.decision?line('Review note',previous.decision):'')+
    field('note','Purpose',260,purpose)+(company?`<label>Cost center (optional)<input name="center" maxlength="40" value="${e(center)}"></label>`:'')+
    `<label>${attachment?'Replace receipt (optional)':'Receipt image'}<input type="file" name="image" ${attachment?'':'required'} accept="image/jpeg,image/png"></label>`+
    `<img class="receipt" alt="Receipt preview" ${attachment?'src="data:image/png;base64,'+e(attachment)+'"':'hidden'}>`+
    '<label class="check"><input type="checkbox" name="missing"> I don’t have a receipt</label>'+
    `<label hidden>Reason<input name="reason" disabled required maxlength="140" value="${e(priorReason)}"></label>`+
    (company?'<small>Finance can see this expense and may ask for more information.</small>':''),
  'Submit','receipts',async f=>{
    const note=[f.note.trim(),f.center?.trim() && 'Cost center · '+f.center.trim(),f.missing && 'No receipt · '+f.reason.trim()]
      .filter(Boolean).join(' — ')
    if(!f.note.trim() || (f.missing && !f.reason.trim())) throw Error('Fill in the required fields.')
    if(note.length>260) throw Error('Shorten the expense details by '+(note.length-260)+' characters.')
    const image=f.missing?undefined:await attachment
    if(!f.missing && !image) throw Error('Choose a receipt or explain why it is missing.')
    return {purchase:t.id,note,image}
  })
  const form=document.querySelector('#panel form')
  const {missing,image,reason}=form.elements
  const preview=form.querySelector('.receipt')
  missing.onchange=()=>{
    form.querySelector('[role=alert]').textContent=''
    image.disabled=image.closest('label').hidden=missing.checked
    reason.disabled=reason.closest('label').hidden=!missing.checked
    preview.hidden=missing.checked || !preview.hasAttribute('src')
  }
  if(priorReason && !attachment) {
    missing.checked=true
    missing.onchange()
  }
  image.onchange=async()=>{
    const error=form.querySelector('[role=alert]')
    error.textContent=''
    preview.hidden=true
    preview.removeAttribute('src')
    const file=image.files[0]
    // Preview the normalized PNG that will be submitted. Ignore stale decodes.
    attachment=file?receiptFile(file):previous?.image
    try {
      const png=await attachment
      if(!png || file!==image.files[0] || !form.isConnected) return
      preview.src='data:image/png;base64,'+png
      preview.hidden=missing.checked
    } catch(err) {
      if(file!==image.files[0]) return
      attachment=undefined
      image.value=''
      error.textContent=err.message
    }
  }
}

async function viewReceipt(d,t,show,post) {
  const id=t.id
  const result=await call('receipt?id='+id)
  const {purpose,center,reason}=expenseFields(result.note)
  const canReview=d.rights.finance && t.holder!==d.actor && result.status==='submitted'
  const content=`<div class="summary">${line(t.merchant,cash(t.amount))}${line('Card',t.name+' · •• '+t.tail)}
    ${line('Posted',when(t.posted??t.happened))}</div>`+line('Status',result.status==='changes'?'Changes requested':title(result.status))+
    line('Purpose',purpose)+(center?line('Cost center',center):'')+(reason?line('No receipt',reason):'')+
    (result.decision?line('Review',result.decision):'')+
    (result.image?`<div class="proof-file"><div class="proof-pane"><img alt="Receipt" src="data:image/png;base64,${e(result.image)}"></div>
      <button type="button" aria-label="Zoom receipt" title="Zoom receipt" aria-pressed="false">
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
          <circle cx="10" cy="10" r="7"/><path d="m15 15 6 6M6 10h8"/><path d="M10 6v8"/></svg>
      </button></div>`:'')
  if(!canReview) show('Receipt',content+(result.status==='changes'&&t.holder===d.actor?
    btn('expense','Update receipt','pill primary wide','receipt',id):''))
  else post('Review expense',content+select('status','Decision',[['reviewed','Accept'],['changes','Request changes']])+
    field('decision','Note',180),'Review','expenses/review',f=>({...f,purchase:id}))
  const zoom=document.querySelector('#panel .proof-file button')
  if(zoom) {
    const toggle=()=>zoom.setAttribute('aria-pressed',String(zoom.getAttribute('aria-pressed')!=='true'))
    zoom.onclick=toggle
    zoom.parentElement.querySelector('img').onclick=toggle
  }
}

export async function action(context,key,id) {
  const {show,send,d,me}=context
  const card=d.cards.find(c=>c.id===id)
  const t=d.activity.rows.find(p=>p.id===id)
  const confirm=(heading,details,button,path,payload)=>show(heading,details,button,(_,k)=>send(path,payload,k))
  const post=(title,fields,button,path,map)=>show(title,fields,button,async(f,k)=>send(path,await map(f),k))
  switch(key) {
    case 'preview-payment': return previewPayment(context,id)
    case 'cover-payment': {
      const [cardId,amount]=id.split('/')
      const target=d.cards.find(c=>c.id===cardId)
      return funding(context,'load',target,d.actor,Number(amount))
    }
    case 'preview-budget': return previewBudget(context)
    case 'preview-preset': return previewBudget(context,Number(id))
    case 'open-budget': return confirm('Monthly budget',line('Limit',cash(d.space.cap))+
      '<small>Cardano emulator · Test funds only</small>','Open budget','budget/open',{})
    case 'compare-wallet': {
      const estimate=document.querySelector('#estimate')
      const output=estimate.querySelector('p')
      output.textContent=''
      const missing=shortfall(await walletBalance(id),estimate.dataset)
      output.textContent=missing.length?'Short by '+missing.join(' and '):'Covers the displayed estimate.'
      return
    }
    case 'wallet': return show('Cardano',line('USDCx',String(d.money.usdcx/1e6))+
      line('tADA',String(d.money.treasury/1e6))+
      '<small>Connect Lace or Eternl to compare balances. Cardo reads the network and balance on this device. No signature or transfer is requested.</small>'+
      btn('check-wallet','Check Lace','pill wide','wallet','lace')+
      btn('check-wallet','Check Eternl','pill wide','wallet','eternl'))
    case 'check-wallet': {
      const wallet=await walletBalance(id)
      return show(id==='lace'?'Lace':'Eternl',line('Network',wallet.network?'Cardano mainnet':'Cardano testnet')+
        line(wallet.network?'ADA':'Test ADA',wallet.ada)+(wallet.network?line('USDCx',wallet.usdcx):'')+
        '<small>Read only</small>')
    }
    case 'issue': return funding(context,'issue')
    case 'for-employee': return funding(context,'issue',null,id)
    case 'rehearse': return funding(context,'load',card,d.actor,2000,'lost-reply')
    case 'add': return funding(context,'load',card,card.holder)
    case 'budget': return funding(context,'budget',null,id)
    case 'withdraw': return funding(context,'withdraw')
    case 'deposit': return funding(context,'fund')
    case 'return':
    case 'unfreeze':
    case 'retire': return funding(context,key,card,card.holder)
    case 'request': return requestInfo(context,id)
    case 'verify-payment': return verifyPayment(context,id)
    case 'check-status': return send('requests/status',{id})
    case 'approve': return send('decisions',{id,decision:'approve'})
    case 'decline': return post('Decline request',field('reason','Reason',150),'Decline','decisions',
      f=>({id,decision:'decline',reason:f.reason}))
    case 'manage-card': return manage(context,card)
    case 'member': return member(context,id)
    case 'transaction': return transaction(context,t)
    case 'freeze': return confirm('Freeze card',line('Card',card.name+' · '+card.tail)+
      '<small>New purchases will stop. Pending payments may still settle.</small>','Freeze','cards/freeze',{card:id})
    case 'details': {
      const {ticket,options}=await call('cards/display',{card:id})
      return show('Card details',line('Holder',card.name)+line('Number','•••• '+card.tail),'Show details',async()=>{
        const assertion=options ? await window.SimpleWebAuthnBrowser.startAuthentication({optionsJSON:options}) : undefined
        const value=await call('cards/display',{card:id,ticket,assertion})
        if(value.mode!=='fictional') throw Error('Details unavailable.')
        show('Card details',line('Demo card','•••• '+value.tail)+line('Holder',card.name)+
          '<small>Only the last four digits are available. </small>'+
          '<small>Hides after 20 seconds</small>'+btn('close','Hide','pill primary wide','hidden'),null,null,20000)
      })
    }
    case 'purchase': return post('Purchase',line('Available',cash(card.available))+
      field('merchant','Merchant',70,'Spotify')+dollars('amount','8.99')+
      select('action','Payment',[['purchase','Settle now'],['hold','Place a hold']]),'Pay','trial/purchases',
      f=>({card:id,merchant:f.merchant,amount:money(f.amount),action:f.action}))
    case 'capture':
    case 'refund': {
      const refund=key==='refund'
      return post(refund?'Refund':'Settle payment',line('Merchant',t.merchant)+
        dollars('amount',((t.amount-t.refunded)/100).toFixed(2)),refund?'Refund':'Settle','trial/purchases',
      f=>({card:t.card,purchase:t.id,amount:money(f.amount),action:key}))
    }
    case 'reverse': return confirm('Release hold',line(t.merchant,cash(t.amount)),'Release','trial/purchases',
      {card:t.card,purchase:t.id,action:'reverse'})
    case 'expense': return editReceipt(d,t,post)
    case 'receipt-view': return viewReceipt(d,t,show,post)
    case 'invite': {
      const owner=d.members.some(m=>m.person===d.actor && m.roles.includes('owner'))
      const roles=owner?['employee','approver','finance','admin','auditor']:['employee']
      const candidates=me.testers.filter(x=>!d.members.some(m=>m.person===x.id))
      return post('Invite', (candidates.length?select('handle','Tester',candidates.map(x=>[x.handle,x.name])):
        field('handle','Cardo ID',12))+select('role','Role',roles.map(r=>[r,title(r)]))+
        dollars('cap','100','Employee funding limit per month'),'Invite','invites',f=>f)
    }
    case 'invitation': {
      const i=d.invitations.find(v=>v.id===id)
      return confirm('Invitation',line('For',i.name)+line('Role',i.roles.join(', '))+line('Expires',when(i.expires)),
        'Withdraw invitation','invites/withdraw',{id})
    }
    case 'remove': {
      const held=d.cards.find(c=>c.holder===id)
      return confirm('Remove access',line('Teammate',d.members.find(m=>m.person===id).name)+
        (held?line('Company card','•• '+held.tail)+line('Balance',cash(held.balance))+line('Pending',cash(held.held)):'')+
        '<small>Access ends immediately. The personal account stays private.</small>'+
        (held?'<small>Cardo will request a freeze and open a recovery case. Pending payments may still settle.</small>':''),
      'Remove access','members/suspend',{person:id})
    }
    case 'submit-company': return confirm('Submit company',line('Company',d.space.name),'Submit','applications',{action:'submit'})
    case 'approve-company': return confirm('Review company',line('Company',d.space.name)+
      '<small>This decision covers test funds only.</small>','Approve','applications',{action:'approve'})
    case 'case':
    case 'dispute': {
      const types=key==='dispute' ? [['charge','Unrecognized charge · freezes card'],['refund','Missing refund']]:
        [['support','Support'],['deposit','Missing funds'],['verification','Account review']]
      if(key!=='dispute' && d.cards.some(c=>c.holder===d.actor)) types.push(['lost','Lost details · freezes card'])
      return post('Get help',select('type','Topic',types)+field('reason','What happened?',360)+
        '<small>Use test data only. Never enter card details.</small>','Open test case','cases',
      f=>({...f,purchase:key==='dispute'?id:undefined}))
    }
    case 'case-detail': {
      const c=d.cases.find(v=>v.id===id)
      return show(title(c.topic),line('Status',title(c.state))+line('Reason',c.reason)+line('Opened',when(c.created))+
        line('Due',when(c.due))+(c.resolution?line('Resolution',c.resolution):''))
    }
    case 'notifications': return show('Notifications',me.invites.map(i=>
      row('join',i.id,avatar(i.name),i.name,'Invitation')).join('')+
      d.notices.map(n=>line(when(n.created),n.message)).join('')+
      (!me.invites.length && !d.notices.length?empty('No updates'):'')+
      (d.notices.some(n=>!n.seen)?btn('seen','Mark as read','pill wide','check'):''))
    case 'seen': return send('notices/read',{})
    case 'pause': return confirm(d.space.paused?'Resume funding':'Pause funding',line('Company',d.space.name)+
      (d.space.paused?'':'<small>Pending requests and unsent orders will be canceled.</small>'),
    d.space.paused?'Resume':'Pause','pause',{paused:!d.space.paused})
    case 'reconcile': {
      const result=await send('reconcile',{})
      return show('Reconciliation',(!result.differences.length&&!result.pending?tag('balanced'):'')+line('Open actions',result.pending)+line('Differences',result.differences.length)+
        result.differences.map(a=>line(a.account,cash(a.variance))).join(''))
    }
    default: throw Error('Refresh to see current actions.')
  }
}
