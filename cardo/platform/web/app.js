import { call, resetScope, passkey } from './client.js'
import { welcome, shell, navigation } from './screens.js'
import { readRoute, screenHash, accountFor } from './routes.js'
import { action } from './dialogs.js'
import { tariff } from '/amounts.js'
import { field } from './money.js'
import { avatar, row, btn, iconBtn, line, cash, e, ico, title } from './ui.js'

const root=document.querySelector('#app'), panel=document.querySelector('#panel'), notice=document.querySelector('#notice')
let me,d,space,view,submit,month,toastTimer,hideTimer,poll
let busy=false, secret=false, filters={}, rendered='', pendingRoute=null

function clearNotice() {
  clearTimeout(toastTimer)
  notice.textContent=''
}
function toast(text) {
  clearNotice()
  notice.textContent=text
  toastTimer=setTimeout(clearNotice,4400)
}
function closePanel() {
  clearTimeout(hideTimer)
  submit=null
  secret=false
  panel.close()
  panel.replaceChildren()
}
function show(heading,body,button,callback,duration) {
  clearTimeout(hideTimer)
  const key=crypto.randomUUID()
  secret=!!duration
  panel.innerHTML=`<div class="subhead"><div>${d?'<small>'+e(d.space.name)+'</small>':''}
    <h2 id="dialog-title" tabindex="-1">${e(heading)}</h2></div>
    ${iconBtn('close','Close','close')}</div>
    <form autocomplete="off">${body}<p class="error" role="alert"></p>
    ${callback?`<button type="submit" class="pill primary wide">${e(button)}</button>`:''}</form>`
  submit=callback ? f=>callback(f,key) : null
  if(!panel.open) panel.showModal()
  panel.querySelector('h2').focus()
  panel.scrollTop=0
  if(duration) hideTimer=setTimeout(closePanel,duration)
}
panel.addEventListener('cancel',ev=>{ev.preventDefault();if(!busy)closePanel()})
panel.addEventListener('input',()=>panel.querySelector('#budget-result,#payment-result')?.remove())
document.addEventListener('visibilitychange',()=>{if(document.hidden && secret)closePanel()})
window.addEventListener('pagehide',()=>{if(secret)closePanel()})

const welcomeSections=['#card','#team']
function home() {
  clearNotice()
  clearTimeout(poll)
  rendered=''
  closePanel()
  try { sessionStorage.removeItem('kado.space') } catch {}
  me=d=space=view=month=null
  filters={}
  resetScope()
  const route=readRoute(location.hash)
  root.innerHTML=welcome(route?.kind)
  // The welcome screen mounts after the browser has handled the initial fragment.
  if(route) window.scrollTo(0,0)
  else if(welcomeSections.includes(location.hash)) document.getElementById(location.hash.slice(1)).scrollIntoView()
}

function initialView(data) {
  if(data.space.kind==='personal') return 'Cards'
  if(data.space.status!=='eligible'||data.rights.manage||data.rights.reports) return 'Overview'
  return data.rights.holder?'Cards':'Requests'
}
async function enter(preferred,route=null) {
  clearNotice()
  closePanel()
  resetScope()
  me=await call('/v1/me')
  if(!preferred) {
    try {
      const [actor,workspace]=JSON.parse(sessionStorage.getItem('kado.space')??'[]')
      if(actor===me.profile.id) preferred=workspace
    } catch {}
  }
  const next=accountFor(me.spaces,preferred,route)
  resetScope(me.profile.id,next.id)
  space=next.id
  try { sessionStorage.setItem('kado.space',JSON.stringify([me.profile.id,space])) } catch {}
  filters={}
  month=''
  view=route?.kind===next.kind ? route.page : null
  await render(true)
  if(route?.kind==='company' && next.kind!=='company') await click('spaces')
}
function waitForWork() {
  clearTimeout(poll)
  poll=setTimeout(()=>{
    if(busy||panel.open||document.hidden) return waitForWork()
    run(()=>render())
  },800)
}
function query() {
  const params=new URLSearchParams(filters)
  params.set('month',d.month)
  return '?'+params
}
async function render(scroll=false,push=false) {
  clearTimeout(poll)
  const latest=await call('overview?month='+month)
  d=latest
  if(!navigation(d).some(([n])=>view===n)) view=initialView(d)
  if(view==='Transactions'&&Object.keys(filters).length) d.activity=await call('transactions'+query())
  // Polling a pending block should not restart animations or steal focus.
  const markup=shell(me,d,view,filters)
  const hash=screenHash(d.space.kind,view)
  if(!pendingRoute && location.hash!==hash) {
    if(push) history.pushState(null,'',hash)
    else history.replaceState(null,'',hash)
  }
  if(scroll || rendered!==markup) {
    root.innerHTML=markup
    rendered=markup
  }
  if(scroll) {
    window.scrollTo(0,0)
    const content=document.querySelector('#content')
    content.classList.add('entering')
    content.focus({preventScroll:true})
  }
  if(d.requests.some(r=>['queued','sent'].includes(r.outcome)) || d.cards.some(c=>c.state!==c.desired)) waitForWork()
}
async function send(path,payload,key) {
  const result=await call(path,payload,key)
  closePanel()
  const status={pending:'Pending approval',queued:'Processing',approved:'Approved',declined:'Declined',
    settled:'Payment settled',reversed:'Hold released',removed:'Access removed',
    done:'Payment confirmed',review:'Still waiting for confirmation'}
  if(path==='trial/purchases') {
    month=''
    filters={}
    toast(result.state==='pending'?'Hold placed':payload.action==='refund'?'Refund posted':status[result.state])
  } else if(!(view==='Cards' && path==='requests' && result.state==='queued' && ['issue','load'].includes(payload.kind))) {
    toast(status[result.state]??'Saved')
  }
  await render()
  return result
}
async function run(task) {
  if(busy) return
  busy=true
  if(panel.open) panel.querySelector('[role=alert]').textContent=''
  document.body.setAttribute('aria-busy','true')
  const submitButton=panel.querySelector('button[type=submit]')
  if(submitButton) submitButton.disabled=true
  try { await task() }
  catch(err) {
    if(err.name==='AbortError') return
    if(err.status===401 && err.code==='sign_in') {
      home()
      return
    }
    const text=err.name==='NotAllowedError'?'Passkey request canceled.':
      err instanceof TypeError?'Refresh and check the latest status before retrying.':err.message
    if(panel.open) {
      const error=panel.querySelector('[role=alert]')
      error.textContent=text
      error.scrollIntoView({block:'nearest'})
    } else {
      if(!me) home()
      toast(text)
    }
  } finally {
    if(submitButton) submitButton.disabled=false
    document.body.removeAttribute('aria-busy')
    busy=false
    if(pendingRoute) {
      const route=pendingRoute
      pendingRoute=null
      run(()=>enter(null,route))
    }
  }
}

async function click(key,id) {
  switch(key) {
    case 'close': return closePanel()
    case 'about-demo': {
      const card=me?.profile.demo && d?.space.kind==='personal' && d.cards.find(c=>
        c.holder===d.actor && c.state==='active' && c.desired==='active' && !c.blocked &&
        !d.requests.some(r=>r.card===c.id && ['queued','sent','review'].includes(r.outcome)))
      const {network}=await call('/health')
      return show('Demo',line('Cards and balances','Simulated')+
        (network==='yaci'?line('Funding','Yaci devnet')+line('Company budgets','Local emulator'):line('Cardano','Local emulator'))+
        line('Lace and Eternl','Read only')+line('Live estimates','Minswap and NEAR')+
        (card?btn('rehearse','Try an interrupted top-up','pill wide','back',card.id):''))
    }
    case 'fees': return show('Personal card fees',line('One-time issue fee',cash(tariff.issue))+
      line('Monthly fee',cash(0))+line('Top-up fee',tariff.bps/100+'% + '+cash(tariff.networkFee))+
      line('Minimum top-up',cash(tariff.minimum))+
      '<small>This demo uses simulated money. You can review the full cost before each payment.</small>'+
      btn('trial','Try a personal card','pill primary wide','arrow'))
    case 'business-trial':
    case 'trial': {
      const kind=key==='business-trial'?'company':'personal'
      const route=readRoute(location.hash)
      await call('/v1/trial',{})
      return enter(null,route?.kind===kind ? route : {kind})
    }
    case 'register': return show('Create a passkey',field('name','Name',48)+
      '<small>Use a demo name. The passkey stays on this device or your keychain.</small>',
    'Continue',async f=>{await passkey('register',f.name);await enter(null,readRoute(location.hash))})
    case 'login':
      await passkey('login')
      return enter(null,readRoute(location.hash))
    case 'logout':
    case 'logout-all':
      await call('/v1/logout',{all:key==='logout-all'})
      return home()
    case 'menu': return show('Menu',navigation(d).map(([name,symbol])=>btn('page',name,'menu-item',symbol,name)).join('')+
      (me.profile.demo?btn('testers','Switch tester','menu-item','people'):''))
    case 'profile': return show(me.profile.name,line('Cardo ID',me.profile.handle)+
      (me.profile.demo ? btn('testers','Switch tester','pill wide','people'):'')+
      btn('logout','Sign out','pill wide','exit')+btn('logout-all','Sign out everywhere','link wide'))
    case 'testers': return show('Switch tester',me.testers.map(p=>{
      const member=d.members.find(m=>m.person===p.id)
      return row('tester',p.id,avatar(p.name),p.name,
        member && d.space.kind==='company'?member.roles.map(title).join(' · '):p.handle,me.profile.id===p.id?'Current':'')
    }).join(''))
    case 'tester':
      await call('/v1/trial/switch',{person:id})
      return enter(space)
    case 'spaces': return show('Accounts',me.spaces.map(v=>row('space',v.id,ico(v.kind==='company'?'bank':'wallet'),
      v.name,v.kind==='company'?v.roles.map(title).join(' · '):'Cardano',space===v.id?'Current':'')).join('')+
      btn('new-company','New company','pill wide','plus'))
    case 'space': return enter(id)
    case 'new-company': return show('New company',field('name','Company name',60),'Create',async f=>{
      const result=await call('/v1/workspaces',f)
      await enter(result.id)
    })
    case 'join': {
      const i=me.invites.find(x=>x.id===id)
      return show(i.name,line('Role',i.roles.map(title).join(' · '))+line('Monthly funding limit',cash(i.cap))+
        '<small>Your employer can see company purchases, receipts, requests and balances. Personal activity stays private.</small>',
      'Accept invitation',async()=>{
        await call('/v1/workspaces/'+i.workspace+'/invites/accept',{id,disclosure:true})
        await enter(i.workspace)
      })
    }
    case 'reload':
    case 'notifications': {
      const identity=await call('/v1/me')
      if(identity.profile.id!==me.profile.id || !identity.spaces.some(s=>s.id===space)) return enter()
      me=identity
      await render()
      if(key==='reload') return
      break
    }
    case 'queue':
      filters={queue:id}
      await render()
      return root.querySelector('.segments [aria-pressed=true]')?.focus({preventScroll:true})
    case 'metric': {
      if(id==='fees') return show('Fees for '+d.month,line('Issuing and funding',cash(d.summary.requestFees))+
        line('Card transactions',cash(d.summary.fees-d.summary.requestFees))+line('Total fees',cash(d.summary.fees))+
        (d.summary.fees>d.summary.requestFees?btn('metric','View card fees','pill wide','activity','card-fees'):''))
      closePanel()
      view='Transactions'
      filters={spend:{state:'settled',kind:'purchase'},pending:{state:'pending',kind:'purchase'},
        refunds:{state:'settled',kind:'refund'},'card-fees':{state:'settled',kind:'fee'},missing:{receipt:'missing'}}[id]
      return render(true,true)
    }
    case 'page':
      closePanel()
      view=id
      filters={}
      if(!['Overview','Transactions'].includes(view)) month=''
      return render(true,true)
    case 'next':
      filters.before=id
      return render(true)
    case 'first':
      delete filters.before
      return render(true)
    case 'export': {
      const csv=await call('export'+query())
      // The export normalizes embedded line breaks and ends every row with CRLF.
      const count=(await csv.text()).split('\r\n').length-2
      const selected=[filters.merchant,d.members.find(m=>m.person===filters.person)?.name,
        filters.kind,filters.state,filters.receipt && 'Receipt · '+filters.receipt].filter(Boolean)
      return show('Export preview',line('Posting month',d.month+' · UTC')+
        line('Filters',selected.join(' · ')||'All transactions')+line('Matching rows',count)+
        '<small>Includes all matching pages, amounts in USD, cardholder names, the last four digits, receipt status and transaction references.</small>'+
        btn('close','Edit filters','link wide'),'Download CSV',()=>{
          const url=URL.createObjectURL(csv)
          const a=document.createElement('a')
          a.href=url
          a.download='Cardo-'+d.month+'.csv'
          a.click()
          setTimeout(()=>URL.revokeObjectURL(url),5000)
          closePanel()
        })
    }
  }
  return action({show,send,d,me},key,id)
}

document.addEventListener('click',event=>{
  const control=event.target.closest('[data-act]')
  if(control) run(()=>click(control.dataset.act,control.dataset.id))
})
document.addEventListener('submit',event=>{
  event.preventDefault()
  const fields=Object.fromEntries(new FormData(event.target))
  if(event.target.id==='filters') return run(()=>{ filters=fields;return render(true) })
  if(submit) run(()=>submit(fields))
})
document.addEventListener('change',event=>{
  if(event.target.name==='asset') panel.querySelector('#wallet-pricing').hidden=event.target.value==='balance'
  if(event.target.matches('.month')) run(()=>{month=event.target.value;delete filters.before;return render()})
  if(event.target.name==='role') {
    const cap=panel.querySelector('input[name=cap]')
    cap.disabled=event.target.value!=='employee'
    cap.closest('label').hidden=cap.disabled
  }
})
window.addEventListener('hashchange',()=>{
  const route=readRoute(location.hash)
  if(!route) return
  // Let an outstanding write finish before we reset its request scope.
  if(busy) pendingRoute=route
  else run(()=>enter(null,route))
})
run(()=>enter(null,readRoute(location.hash)))
