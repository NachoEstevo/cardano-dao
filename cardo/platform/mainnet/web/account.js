import { e, cash, day, line, tag, avatar, ico, subhead, title, budgetMeter } from '/ui.js'

const money=(label,name='amount',value='')=>`<label>${e(label)}<input name="${name}" value="${e(value)}" inputmode="decimal" required maxlength="8" autocomplete="off"></label>`
const text=(label,name,max=100)=>`<label>${e(label)}<input name="${name}" maxlength="${max}" required autocomplete="off"></label>`
const submit=label=>`<button class="pill primary wide" type="submit">${e(label)}</button>`
const form=(act,fields,button,id='')=>`<form data-act="${act}" data-id="${e(id)}">${fields}${submit(button)}</form>`
const action=(act,label,id='',style='')=>`<button type="button" class="pill ${style}" data-do="${act}" data-id="${e(id)}">${e(label)}</button>`
const section=(title,content)=>`<details><summary>${e(title)}</summary>${content}</details>`

const go=(href,label,icon,style='link')=>`<a class="${style}" href="#${href}">${icon?ico(icon):''}${e(label)}</a>`
const empty=(icon,label)=>`<div class="budget-empty"><span class="round">${ico(icon)}</span>${e(label)}</div>`
const roles={
  employee:'Request approval and record expenses within a monthly limit.',
  admin:'Invite employees, adjust their limits and remove them.',
  approver:'Review pending requests and approve or decline them.',
  finance:'Read the team budget, requests and expenses.',
  auditor:'Review spending and linked transactions with read-only access.'
}

function welcome(){
  const gettingCard=location.hash==='#get-card'
  const signup=form('register',text('Display name','name',48),'Create with passkey')+
    '<small>Keep your passkey safe. There’s no password reset.</small>'
  return `<section class="tile intro">
    <span class="round">${ico('shield')}</span>
    <h2>${gettingCard?'Get started':'Manage your budget'}</h2>
    <p>${gettingCard?'Create a Cardo account to continue to Cards. You can review the costs before you order.':
      'Sign in to record expenses, request funds or review team spending. You can use the wallet without an account.'}</p>
    ${gettingCard?signup+action('login','Sign in with existing passkey','','wide'):
      action('login','Sign in with passkey','','primary wide')+section('Create an account',signup)}
    ${section('Your data','<p class="inset">Cardo stores your display name, passkey public key, budgets and expenses. Team members with reporting access can see your team expenses. Wallet balances stay in this browser. Keep card numbers and private keys out of notes.</p>')}
  </section>`
}

function entries(data,me,items){
  const rows=items.map(row=>{
    const mine=row.actor===me
    const pending=row.state==='pending', approved=row.state==='approved'
    let controls=''
    if(data.current && !row.spent){
      if(!mine && data.rights.review && pending)
        controls='<div class="pair">'+action('approve','Approve',row.id,'primary')+action('decline','Decline',row.id)+'</div>'
      if(data.rights.request && mine && approved) controls=section('Record expense',form('report',text('Merchant','merchant')+
        money('Spent · USD','amount',(row.amount/100).toFixed(2)),'Save expense',row.id))
      if(data.rights.request && mine && (pending||approved)) controls+=action('cancel','Cancel request',row.id,'wide')
    }
    if(row.inclusion){
      const {hash,block,checkedAt}=row.inclusion
      controls=`<a class="proof" href="https://cardanoscan.io/transaction/${e(hash)}" target="_blank" rel="noopener noreferrer">Mainnet block ${e(block)} ↗</a>
        <small>Inclusion checked ${e(day(checkedAt))}. Merchant and USD amount are self-reported.</small>`
    }else if(row.spent && mine && (data.rights.request||data.rights.expense)){
      controls=section('Link Cardano transaction',form('attach',text('Transaction hash','hash',64)+
        '<small>Koios checks public Mainnet inclusion. Anyone with the hash can see wallet activity. Team members with reporting access can see the link on team expenses.</small>',
        'Verify and attach',row.id))
    }
    const state=row.spent?'reported':!data.current && (approved||pending)?'expired':row.state==='void'?'cancelled':row.state
    return `<article class="entry">
      <div class="budget-row">
        <span class="round">${ico(row.spent?'shop':'requests')}</span>
        <div><b>${e(row.merchant||row.purpose)}</b>
          <small>${e([day(row.reported||row.created),mine?'You':row.name,row.merchant?row.purpose:''].filter(Boolean).join(' · '))}</small></div>
        <div class="end"><b>${cash(row.spent??row.amount)}</b>${tag(state)}</div>
      </div>${controls}</article>`
  })
  return rows.join('')
}

function roleFields(owner,previous){
  const choices=Object.keys(roles).filter(role=>role!==previous && (owner||role==='employee'))
  const placeholder=previous?'<option value="" disabled selected>Select a new role</option>':''
  return `<label>Role<select name="role" required>${placeholder}${choices.map(role=>`<option value="${role}">${title(role)}</option>`).join('')}</select></label>
    <small data-help>${previous?'':roles[choices[0]]}</small>
    ${choices.includes('employee')?`<fieldset data-limit ${previous?'hidden disabled':''}>${money('Monthly limit · USD','cap')}</fieldset>`:''}`
}

function contact(person,extra){
  return `<div class="budget-row">${avatar(person.name)}<div><b>${e(person.name)}</b><small>${e(person.handle)}</small></div>${extra}</div>`
}

function people(data,create){
  const {rights,current}=data
  if(!rights.manage)return `<section class="tile">
    ${empty('people',data.team?'Only team managers can change access.':'Create a team to invite people.')}
    ${data.team?go('teams','Back to overview','back'):create}</section>`
  const invite=current?form('invite',text('Cardo ID','handle',12)+roleFields(rights.owner),'Invite'):''
  const invited=data.invites.map(i=>`<article class="entry">
    ${contact(i,tag(i.role))}${i.role==='employee'?line('Monthly limit',cash(i.cap)):''}
    ${current?action('withdraw','Withdraw invitation',i.id,'wide'):''}</article>`).join('')
  const members=data.members.map(m=>{
    const employee=m.role==='employee'
    const limit=employee?form('limit',money('Monthly limit · USD','limit',(m.cap/100).toFixed(2)),'Update limit',m.id):''
    const change=rights.owner?section('Change role','<small>This cancels open requests, unused approvals and pending invitations sent by this person.</small>'+
      form('role',roleFields(true,m.role),'Change role',m.id)):''
    const remove=section('Remove from team','<small>Access ends immediately. Open requests, unused approvals and pending invitations sent by this person are cancelled.</small>'+action('remove','Confirm removal',m.id,'wide'))
    return `<article class="entry">${contact(m,tag(m.role))}
      ${employee?line('Monthly limit',(m.used==null?'':cash(m.used)+' / ')+cash(m.cap)):''}
      ${current?section('Manage access',limit+change+remove):''}</article>`
  }).join('')
  return `<div class="grid company">
    <section class="tile">${subhead(rights.owner?'Team members':'Employees',tag(String(data.members.length)))}
      ${members||empty('people','No teammates yet')}</section>
    <div class="stack">
      ${invite?`<section class="tile"><h2>Invite a teammate</h2>${invite}</section>`:'<section class="tile">Select this month to manage people.</section>'}
      ${invited?`<section class="tile"><h2>Pending invitations</h2>${invited}</section>`:''}
    </div></div>`
}

function needsAction(data,row){
  return data.current && !row.spent &&
    (data.rights.review && row.state==='pending' || data.rights.request && row.state==='approved')
}

function activity(data,id,view){
  const requests=view==='#requests'
  const recent=view==='#teams'
  const items=data.requests.filter(r=>!requests || !r.spent)
  if(recent || requests)items.sort((a,b)=>Number(needsAction(data,b))-Number(needsAction(data,a))||
    Number(b.state==='pending')-Number(a.state==='pending'))
  const action=recent && items.some(row=>needsAction(data,row))
  const name=data.role==='approver'?'Pending review':action?'Needs attention':
    requests?'Spending requests':recent?'Recent activity':'Expenses and requests'
  if(data.role==='admin')return `<section class="tile">${empty('shield','Admins manage employees and limits.')}${go('people','Manage employees','people')}</section>`
  const emptyText=requests?'No open requests':data.role==='approver'?'No pending requests':'No activity this month'
  return `<section class="tile plan-feed">${subhead(name,recent?go(data.role==='approver'?'requests':'activity','View all'):'')}
    ${items.length?entries(data,id,recent?items.slice(0,3):items):empty(requests?'requests':'receipt',emptyText)}
    ${items.some(r=>r.spent)?'<small>Expenses are self-reported.</small>':''}</section>`
}

function summary(data){
  const {rights,cap,current,used,spent}=data
  if(cap===null)return `<section class="tile spotlight"><span>Employees</span><div class="display">${data.members.length}</div>
    <div class="actions">${go('people','Manage employees','people','pill primary')}</div></section>`
  if(current && !cap && rights.owner)return `<section class="tile plan-setup">
    <h2>Set a monthly budget</h2>
    <p class="inset">Track your own spending here. Create a separate team budget to work with others.</p>
    ${form('limit',money('Monthly budget · USD','limit'),'Save budget')}
    <small>Each month starts fresh at midnight UTC.</small>
    </section>`
  const name=current?data.team?(rights.request?'Your limit remaining':'Team budget remaining'):'Personal budget remaining':'Recorded expenses'
  return `<section class="tile budget spotlight">
    <span>${name}</span><strong class="display">${cash(current?Math.max(0,cap-used):spent)}</strong>
    ${current && cap?budgetMeter(cap,used,'Budget used')+
      `<div class="pair"><small>${cash(used)} used</small><small>${cash(cap)} limit</small></div>`:''}
    <small>${!current?'Past month · Final recorded amounts.':!cap?'Ask your manager to set a spending limit.':
      data.team?'Approvals reserve budget. They do not transfer money.':'Expenses are entered manually. This budget resets monthly in UTC.'}</small>
    </section>`
}

function budgetDetails(data) {
  if(!data.current || !data.cap)return ''
  const edit=data.rights.owner ? section('Edit monthly budget',form('limit',
    money('Monthly budget · USD','limit',(data.cap/100).toFixed(2)),'Save budget')):''
  return `<section class="tile plan-details"><h2>Budget details</h2>
    ${data.team?line('Approved, unspent',cash(data.used-data.spent)):''}
    ${line('Recorded expenses',cash(data.spent))}
    ${data.team?'<small>When someone records a lower expense, the difference returns to the budget.</small>':''}
    ${edit}</section>`
}

function panel(me,space,data){
  const spaces=me.spaces.map(s=>`<option value="${e(s.id)}" ${space===s.id?'selected':''}>${e(s.name)}${s.kind==='company'?' · Team':''}</option>`).join('')
  const join=me.invites.map(i=>`<section class="tile">${subhead(i.name,tag(i.roles[0]))}
    ${i.roles[0]==='employee'?line('Monthly limit',cash(i.cap)):''}
    <small>Admins see employee names, IDs and limits. Approvers see pending requests. Owners, finance and auditors see team requests, expenses and public transaction links. Your personal budget stays private.</small>
    <button class="pill primary wide" data-do="accept" data-team="${e(i.workspace)}" data-id="${e(i.id)}">Join team</button></section>`).join('')
  const create=section('Create a team',form('team',text('Team name','name',60)+money('Monthly budget · USD','limit'),'Create team'))
  const month=new Date(data.month+'-01T00:00:00Z').toLocaleDateString('en-US',{month:'long',year:'numeric',timeZone:'UTC'})
  const bar=`<div class="budget-bar">
    <select aria-label="Workspace" id="space">${spaces}</select>
    ${data.team?tag(data.role):''}
    <div class="period"><input aria-label="Month" class="month" type="month" id="month" required value="${e(data.month)}" max="${new Date().toISOString().slice(0,7)}"><span>${month}${ico('calendar')}</span></div>
    <button type="button" class="circle" data-do="refresh" title="Refresh" aria-label="Refresh">${ico('reset')}</button>
    <button type="button" class="circle" data-do="logout" title="Sign out" aria-label="Sign out">${ico('exit')}</button>
  </div>`
  const view=location.hash
  if(view==='#people')return bar+join+people(data,create)
  const overview=view==='#teams'
  const {expense,request}=data.rights
  const canWrite=data.current && data.cap && (expense&&overview||request&&view!=='#activity')
  const pending=data.requests.some(row=>needsAction(data,row))
  const editor=canWrite?`<section class="tile composer">
    <details ${request && !pending?'open':''}>
      <summary>${ico('plus')}${expense?'Record expense':'New request'}</summary>
      ${expense?form('expense',text('Merchant','merchant')+text('Purpose','purpose')+money('Spent · USD'),'Record expense'):
        form('request',text('Purpose','purpose')+money('Request · USD'),'Request approval')}</details></section>`:''
  const profile=`<section class="tile plan-profile">
    ${!data.team?create:''}
    <details id="account-tools"><summary>Cardo ID &amp; account</summary>
      <div class="budget-row">${avatar(me.profile.name)}
        <div><b>${e(me.profile.name)}</b><small>Cardo ID · <span class="id">${e(me.profile.handle)}</span></small></div>
        <button type="button" class="circle" data-copy-id aria-label="Copy Cardo ID" title="Copy Cardo ID">${ico('copy')}</button>
      </div>${data.team?create:''}
    </details></section>`
  const feed=view==='#requests'&&!data.team?
    `<section class="tile">${empty('requests','Requests are available in team workspaces.')}${create}</section>`:
    activity(data,me.profile.id,view)
  if(!overview)return bar+join+(editor?`<div class="grid company">${editor}${feed}</div>`:feed)
  const admin=data.role==='admin'
  const context=admin?`<section class="tile">${subhead('Invitations',tag(String(data.invites.length)))}
    <small>Invite employees and adjust their monthly limits in People.</small></section>`:feed
  const setup=data.current && !data.cap && data.rights.owner
  return bar+join+`<div class="plan-home${request && !pending?' start-request':''}">
    ${summary(data)}
    ${setup?profile:context}
    <div class="stack plan-tools">${editor}${budgetDetails(data)}${setup?'':profile}</div>
  </div>`
}

export function budgets(api){
  const content=document.getElementById('account'),note=document.getElementById('feedback')
  let profile,space,month,generation=0,working=false
  const call=(path,body,key)=>api(path,body,{'X-Cardo-Person':profile?.id||'',...(key?{'Idempotency-Key':key}:{})})
  const url=(op,team=space)=>'spaces/'+team+'/'+op
  function close(){
    generation++
    content.replaceChildren()
    note.textContent=''
  }
  async function refresh(ver){
    const me=await api('me')
    if(ver!==generation)return
    if(location.hash==='#get-card'){location.replace('#card');return}
    if(profile && profile.id!==me.profile.id){space=month=null}
    profile=me.profile
    window.dispatchEvent(new CustomEvent('cardo:profile',{detail:me.profile}))
    if(!me.spaces.some(s=>s.id===space))space=me.spaces.find(s=>s.kind==='personal').id
    const data=await call(url('view'),{month})
    if(ver!==generation)return
    month=data.month
    content.innerHTML=panel(me,space,data)
    window.dispatchEvent(new CustomEvent('cardo:space',{detail:{...me.spaces.find(s=>s.id===space),role:data.role}}))
  }
  async function run(work){
    if(working)return
    const ver=generation
    working=true
    content.inert=true
    content.setAttribute('aria-busy','true')
    note.textContent=''
    try{
      await work(ver)
    }catch(error){
      if(ver!==generation)return
      if(error.status===401){
        profile=space=month=null
        window.dispatchEvent(new CustomEvent('cardo:profile',{detail:null}))
        content.innerHTML=welcome()
        if(error.message==='Sign in again.') return
      }else if(content.querySelector('[data-loading]')||error.status===403||error.status===404){
        content.innerHTML='<section class="tile intro"><h2>Couldn’t open budgets</h2>'+action('refresh','Try again','','primary wide')+'</section>'
      }
      note.textContent=error.status ? error.message :
        error.name==='NotAllowedError'?'Passkey cancelled. Try again.':
        error.name==='InvalidStateError'?'This passkey is already registered. Sign in instead.':
        'Connection interrupted. Refresh before retrying.'
      note.focus()
    }finally{
      working=false
      content.inert=false
      content.removeAttribute('aria-busy')
      if(ver!==generation && !document.getElementById('teams').hidden) open()
    }
  }
  async function authenticate(mode,name,ver){
    if(!window.PublicKeyCredential || !window.SimpleWebAuthnBrowser) {
      note.textContent='Open Cardo in a browser that supports passkeys.'
      return
    }
    const optionsJSON=await api('auth/start',{mode,name})
    if(ver!==generation)return
    const {startRegistration,startAuthentication}=window.SimpleWebAuthnBrowser
    const response=await (mode==='login'?startAuthentication:startRegistration)({optionsJSON})
    if(ver!==generation)return
    await api('auth/finish',{response})
    if(ver===generation)await refresh(ver)
  }
  function handle(el,act,body={}){
    run(async ver=>{
      if(act==='register'||act==='login')return authenticate(act,body.name,ver)
      if(act==='logout'){
        await call('logout',{})
        if(ver!==generation)return
        profile=space=month=null
        window.dispatchEvent(new CustomEvent('cardo:profile',{detail:null}))
        content.innerHTML=welcome()
        return
      }
      if(act==='team'||act==='accept') {
        const result=act==='team'?await call('team',body):
          await call(url('accept',el.dataset.team),{id:el.dataset.id,disclosure:true})
        if(ver!==generation)return
        space=result.id
        month=null
      }else if(act!=='refresh'){
        el.dataset.key??=crypto.randomUUID()
        const ref=el.dataset.id?{[act==='limit'?'person':'id']:el.dataset.id}:{}
        await call(url(act),{...body,...ref,month},el.dataset.key)
      }
      if(ver===generation)await refresh(ver)
    })
  }
  content.addEventListener('submit',event=>{
    event.preventDefault()
    const form=event.target
    handle(form,form.dataset.act,Object.fromEntries(new FormData(form)))
  })
  content.addEventListener('input',event=>{if(event.target.form)delete event.target.form.dataset.key})
  content.addEventListener('click',async event=>{
    const copy=event.target.closest('[data-copy-id]')
    if(copy && profile){
      const ver=generation
      try{
        await navigator.clipboard.writeText(profile.handle)
        if(ver===generation){
          note.textContent='Cardo ID copied.'
          setTimeout(()=>{if(ver===generation && note.textContent==='Cardo ID copied.')note.textContent=''},2200)
        }
      }catch{
        if(ver===generation)note.textContent='Select your Cardo ID and copy it manually.'
      }
      return
    }
    const button=event.target.closest('[data-do]')
    if(button)handle(button,button.dataset.do)
  })
  content.addEventListener('change',event=>{
    if(event.target.name==='role'){
      const form=event.target.form
      const cap=form.querySelector('[data-limit]')
      if(cap)cap.disabled=cap.hidden=event.target.value!=='employee'
      form.querySelector('[data-help]').textContent=roles[event.target.value]
      return
    }
    if(event.target.id==='space'){space=event.target.value;month=null}
    else if(event.target.id==='month'){
      if(!event.target.validity.valid)return event.target.reportValidity()
      month=event.target.value
    }
    else return
    open()
  })
  function open(){
    generation++
    content.innerHTML='<p role="status" data-loading>Opening budgets…</p>'
    run(refresh)
  }
  return {open,close}
}
