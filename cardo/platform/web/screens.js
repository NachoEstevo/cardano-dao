import { amount,cash,e,ico,btn,iconBtn,quick,logo,testBadge,avatar,subhead,empty,row,line,tag,requestRow,transactionRow,title,when,processing,paymentProgress,recent,budgetMeter,fundingOverview,toDo,breakdown } from './ui.js'

export function welcome(entry='') {
  if(entry) {
    const business=entry==='company'
    return `<main class="cardo-home account-entry">
      <div class="home-bar">
        <span class="home-brand">CARDO</span>
        ${btn('login','Sign in','')}${btn('register','Create account','home-primary')}
      </div>
      <section class="home-options">
        <figure class="card-mount"><cardo-card angled></cardo-card></figure>
        <article class="home-copy">
          <h1>${business?'Team cards,<br>clear limits.':'Your first<br>Cardo card.'}</h1>
          <p>${business?'Open Orbit Studio to review requests, set limits and track team purchases.':
            'Create a card, add test funds and track your first purchase.'} This trial uses simulated funds. No wallet needed.</p>
          <div class="home-actions">${business?btn('business-trial','Try business','home-primary')+btn('trial','For personal use',''):
            btn('trial','Try Cardo','home-primary')+btn('business-trial','For business','')}</div>
        </article>
      </section>
    </main>`
  }
  return `<main class="cardo-home">
    <section class="home-hero">
      <cardo-ascent aria-hidden="true">
        <picture>
          <source media="(max-aspect-ratio: 5/7)" srcset="/media/valle-portrait.webp" width="1024" height="1536">
          <source media="(max-aspect-ratio: 6/5)" srcset="/media/valle-tablet.webp" width="1374" height="1145">
          <img src="/media/valle.webp" width="1774" height="887" fetchpriority="high" alt="">
        </picture>
        <div class="skyline">
          <div class="sky-name"><span><b>c</b></span><span><b>a</b></span><span><b>r</b></span><span><b>d</b></span><span><b>o</b></span></div>
        </div>
        <div class="meadow"><i></i><i></i><i></i></div>
      </cardo-ascent>
      <div class="home-bar">
        <span class="home-brand">CARDO</span>
        <nav class="home-links" aria-label="Cardo">
          <a class="home-extra" href="#card">The card</a>
          ${btn('fees','Fees','home-extra')}${btn('login','Sign in','')}
        </nav>
        ${btn('register','Create account','home-primary')}
      </div>
      <a class="valley-link" href="#card">Virtual cards on Cardano</a>
    </section>
    <section class="home-options" id="card" aria-label="Virtual cards">
      <figure class="card-mount"><cardo-card angled></cardo-card></figure>
      <article class="home-copy">
        <h1>Spending on<br>your terms.</h1>
        <p>Try a virtual card on Cardano with test funds, or set a monthly budget for each teammate.</p>
        <div class="home-actions">${btn('trial','Try Cardo','home-primary')+btn('business-trial','For business','')}</div>
      </article>
      <div><h2>Personal</h2><p>Check fees, add money and track your purchases in a private account.</p>
        ${btn('fees','Preview fees','')}</div>
      <div><h2>Business</h2><p>Approve funding, review receipts and match refunds to purchases.</p>
        <a href="#team">Follow a team purchase</a></div>
    </section>
    <section class="home-team" id="team" aria-labelledby="team-title">
      <h2 id="team-title">From request<br>to receipt.</h2>
      <div class="team-steps">
        <details name="purchase" open>
          <summary>Requested <span>$60.00</span></summary>
          <p>Alex requests funds for campaign photos.</p>
        </details>
        <details name="purchase">
          <summary>Added to card <span>$58.40</span></summary>
          <p>Noah approves $60. A $1.60 funding fee leaves $58.40.</p>
        </details>
        <details name="purchase">
          <summary>Spent <span>$31.00</span></summary>
          <p>Alex buys the photos and uploads the receipt.</p>
        </details>
      </div>
      ${btn('business-trial','Explore the dashboard','team-action')}
    </section>
  </main>`
}

export function navigation(d) {
  const {rights:r,space}=d
  const company=space.kind==='company'
  const management=company && (r.manage || r.reports)
  const entries=[]
  if(company && (management || space.status!=='eligible')) entries.push(['Overview','home'])
  if(r.holder && !management) entries.push(['Cards','card'])
  if(company && (!r.reports || r.finance || r.holder)) entries.push(['Requests','requests'])
  if(r.reports || r.holder) entries.push(['Transactions','activity'])
  if(!company && (r.finance || r.holder)) entries.push(['Funding','requests'])
  if(management && r.holder) entries.push(['Cards','card'])
  if(company && (r.manage || r.finance)) entries.push(['People','people'])
  if(company && r.finance) entries.push(['Treasury','wallet'])
  if(company && r.reports) entries.push(['Activity','clock'])
  entries.push(['Help','help'])
  return entries
}

function guidance(d,view) {
  const personal=d.space.kind==='personal'
  const hints={
    People:'Choose a teammate to see their card and monthly limit.',
    Funding:'Open a payment to check the fee, credit and confirmation.',
    Requests:d.rights.approver?'Open a request to check the amount and fee before you decide.':
      'Open a request to see its approval and funding status.',
    Activity:'See who changed a setting or took action in this workspace.',
    Treasury:'Money available here can fund team cards. Each top-up also counts toward the monthly limit.',
    Transactions:personal?'Select a purchase to check the payment or add a receipt.':
      'Filter purchases by receipt status to follow up on expenses.',
    Help:'Open a case about a card or payment and follow its progress here.'
  }
  return hints[view]?`<p class="guidance">${hints[view]}</p>`:''
}

function monthPicker(month) {
  const date=new Date(month+'-01T00:00:00Z')
  const text=date.toLocaleDateString('en-US',{month:'long',year:'numeric',timeZone:'UTC'})
  return `<div class="period"><input class="month" aria-label="Month" type="month"
    value="${e(month)}" min="2000-01" max="2099-12">
    <span aria-hidden="true">${e(text)}${ico('calendar')}</span></div>`
}

export function shell(me,d,view,filters) {
  const {space,rights:r}=d
  const company=space.kind==='company'
  const main=({Overview:overview,Cards:cards,People:people,Requests:requests,Funding:requests,
    Transactions:transactions,Treasury:treasury,Activity:activity,Help:help})[view]
  const pages=navigation(d)
  const nav=pages.map(([name,symbol])=>`<button data-act="page" data-id="${name}" ${view===name?'aria-current="page"':''}>
    ${ico(symbol)}${name}</button>`)
  const role=company ? me.spaces.find(s=>s.id===space.id)?.roles.map(title).join(' · ') : 'Personal'
  const unread=d.notices.some(n=>!n.seen)||me.invites.length>0
  return `<div class="layout workspace"><header><div class="brand">${logo}<span></span>
    <button data-act="spaces" class="switch">${ico(company?'bank':'wallet')}<span>${e(space.name)}</span>${ico('chevron')}</button></div>
    <div class="user">${testBadge}<div class="bell ${unread?'unread':''}">${iconBtn('notifications','Notifications','bell')}</div>
    <button class="profile" data-act="profile" aria-label="Account menu">${avatar(me.profile.name)}<b>${e(me.profile.name)}<small>${e(role)}</small></b>${ico('chevron')}</button></div></header>
    <aside><div class="side-menu"><nav aria-label="Workspace">${nav.join('')}</nav>
      ${me.profile.demo ? btn('testers','Switch tester','switch-user','people') : ''}
    </div></aside>
    <main class="content" id="content" tabindex="-1">
      <div class="page-heading"><h1>${view}</h1><div class="actions">
      ${view==='People' && r.manage ? btn('invite','Invite','pill primary','plus') : ''}
      ${view==='Cards' ? '<small>Virtual · USD</small>':''}
      ${(view==='Overview' && r.reports || view==='Transactions')?monthPicker(d.month):''}
      ${view==='Transactions' && r.finance ? iconBtn('export','Export CSV','download') : ''}
      ${iconBtn('reload','Refresh','reset')}</div></div>
      ${space.paused?'<div class="alert">Funding paused</div>':''}
      ${guidance(d,view)}
      ${main(d,filters)}
    </main>
    <nav class="mobile-nav" aria-label="Mobile">${nav.slice(0,3).join('')}<button data-act="menu" ${pages.slice(3).some(([name])=>view===name)?'aria-current="page"':''} aria-label="More pages">${ico('more')}More</button></nav>
  </div>`
}

function overview(d) {
  const {money:m,space}=d
  if(space.status!=='eligible') return `<section class="tile">
    ${subhead(space.name,tag(space.status))}
    ${line('Owner',d.members.find(m=>m.roles.includes('owner'))?.name ?? 'Assigned')}
    ${line('Independent approver',d.members.find(m=>m.roles.includes('approver'))?.name ?? 'Pending')}
    <div class="actions">${d.rights.manage?btn('invite','Invite','pill','plus'):''}
    ${space.status==='draft'&&d.rights.manage ? btn('submit-company','Submit for review','pill primary'):''}
    ${space.status==='review'&&d.rights.approver?btn('approve-company','Approve test company','pill primary'):''}</div>
  </section>`
  if(!m) return `<section class="tile">${subhead('Requests')}${d.requests.map(requestRow).join('')||empty('All caught up')}</section>`
  if(!d.rights.reports) return `<div class="grid">
    <section class="tile spotlight"><span>Active teammates</span><div class="display">${d.members.filter(v=>v.status==='active').length}</div>
      <div class="actions">${btn('invite','Invite','pill primary','plus')}${btn('page','Manage people','pill glass','people','People')}</div></section>
    ${toDo(d)}</div>`
  return `<div class="command-center">
    ${fundingOverview(d)}
    ${toDo(d)}
    <section class="tile ledger-list">
      ${subhead('Transactions',btn('page','See all','link','','Transactions'))}
      ${d.activity.rows.slice(0,3).map(t=>transactionRow(t,false)).join('')||empty('No activity this month')}
      ${breakdown(d)}
    </section>
    <section class="tile reserve">
      ${subhead('Treasury',d.rights.finance?btn('page','Manage','link','','Treasury'):'')}
      <strong>${cash(m.free)}</strong>
      <small>Available to fund cards before monthly limits apply.</small>
      <div class="actions">${d.rights.finance?btn('deposit','Add money','pill primary','plus'):''}
      ${d.rights.manage?btn('invite','Invite','pill','people'):''}</div>
    </section>
  </div>`
}

function cards(d) {
  const personal=d.space.kind==='personal'
  const card=d.cards.find(c=>c.holder===d.actor)
  const p=d.members.find(m=>m.person===d.actor)
  const pending=d.requests.find(q=>q.holder===d.actor && q.kind==='issue' &&
    (q.state==='pending'||['queued','sent','review'].includes(q.outcome)))
  const deposit=personal && d.requests.find(q=>q.kind==='fund' && (processing(q)||q.outcome==='review'))
  if(!card) return `<section class="get-card onboarding">
    <div class="product-img"><cardo-card angled></cardo-card></div>
    <div class="intro-copy">
      <h2>${personal?'Your first card':'Your team card'}</h2>
      <p>${personal?'Pay once to create your card. Add spending money separately from your Cardano wallet.':
        'Your team approves the card first. Request spending money once it’s active.'}</p>
      ${line('One-time fee',cash(d.tariff.issue))}${line('Monthly fee','$0.00')}
      ${pending?(processing(pending)?paymentProgress(pending):requestRow(pending)):
        deposit?(processing(deposit)?paymentProgress(deposit):btn('request','Payment under review','pill wide','clock',deposit.id)):
        btn('issue',personal?'Get card':'Request card','pill primary wide','card')}
    </div></section>
    ${personal?personalBalances(d):''}`
  const active = !card.blocked && card.state==='active' && card.desired==='active'
  const status = card.blocked?'Review':card.state!==card.desired?(card.desired==='frozen'?'Freezing':'Updating'):title(card.state)
  const rows=d.activity.rows.filter(t=>t.card===card.id)
  const funds=d.requests.filter(q=>q.holder===d.actor && (q.outcome || q.state==='pending')).slice(0,3)
  const review=d.requests.find(q=>q.card===card.id && q.outcome==='review')
  const adding=d.requests.find(q=>q.card===card.id && q.kind==='load' && processing(q))
  return `<div class="card-home">
    <section class="tile main-card">
      <div class="card-tools">
        <div class="pair"><span>Available to spend</span>${tag(status.toLowerCase())}</div>
        <div class="display">${cash(card.available)}</div>
        ${card.held?`<small>${cash(card.held)} in pending purchases already deducted.</small>`:''}
        ${adding?paymentProgress(adding):''}
        ${review?btn('request','Payment under review','pill wide','clock',review.id):''}
      </div>
      <div class="actions">
        ${active && !review && !adding && !d.space.paused?btn('add',personal?'Add money':'Request funds','pill primary','plus',card.id):''}
        ${active?btn('purchase','Test purchase','pill','shop',card.id):''}
        ${!active && !card.blocked && !d.space.paused && card.state==='frozen' && card.desired==='frozen' && (personal || d.rights.manage)
          ?btn('unfreeze','Unfreeze card','pill primary','play',card.id):''}
      </div>
      <div class="card-art"><cardo-card class="account-card" data-act="${active?'details':'manage-card'}" data-id="${e(card.id)}" tail="${e(card.tail)}"></cardo-card></div>
      <div class="quick-row">
        ${active?quick('details','Details','eye',card.id)+quick('freeze','Freeze','snow',card.id):''}
        ${quick('manage-card','More','more',card.id)}</div>
    </section>
    <div class="stack card-side">
      ${personal?personalBalances(d):`<section class="tile budget">
        <span>Available to request this month</span><strong>${cash(p.remaining)}</strong>
        ${budgetMeter(p.cap,p.used,'Personal funding used')}
        <small>${cash(p.used)} used of ${cash(p.cap)}. Your team’s remaining budget also applies.</small></section>`}
      ${!personal && funds.some(q=>q.state==='pending')?`<section class="tile">${subhead('Pending requests')}
        ${funds.filter(q=>q.state==='pending').map(r=>requestRow(r)).join('')}</section>`:''}
    </div>
    <section class="tile ledger-list">
      ${subhead('Transactions',btn('page','See all','link','','Transactions'))}
      ${recent(d,rows.slice(0,4),true)||empty('Your purchases will appear here.')}
    </section>
  </div>`
}

function personalBalances(d) {
  const m=d.money
  const retired=m.cards-d.cards.reduce((sum,c)=>sum+c.balance,0)
  return `<section class="tile sources">${subhead('Funding sources')}
    <small>These balances are separate from the money on your card.</small>
    ${walletStrip(m)}
    <details class="report">
      <summary>Cardo balance${m.free?' · '+cash(m.free):''}</summary>
      <small>You can set money aside here before moving it to a card.</small>
      <div class="actions">${btn('deposit','Add to balance','pill','plus')}
      ${m.free?btn('withdraw','Withdraw','pill','up'):''}</div>
    </details>
    ${retired?line('Retired card',cash(retired))+'<small>Under review · See Help</small>':''}
  </section>`
}

function walletStrip(m) {
  return `<section class="tile slim"><button data-act="wallet" class="pair wallet"><span class="round">${ico('wallet')}</span>
    <div class="text"><b>Cardano</b><small>Wallet</small></div><div class="end"><b>${amount(m.usdcx,'USDCx')}</b>
      <small>${amount(m.treasury,'tADA')}</small></div>${ico('right')}</button></section>`
}

function people(d) {
  return `<section class="tile">${d.members.map(m=>{
    const card=d.cards.find(c=>c.holder===m.person)
    const meta = m.status!=='active'?'Removed':m.roles.map(title).join(' · ')+
      (m.roles.includes('employee')?' · '+cash(m.cap)+'/mo':'')
    return row('member',m.person,avatar(m.name),m.name,meta,card ? cash(card.available) : '',
      card ? '•• '+card.tail+' · '+title(card.desired):m.roles.includes('employee')?'No card':'')
  }).join('')}</section>
  ${d.invitations.length?`<section class="tile">${subhead('Invited')}${d.invitations.map(i=>
    row('invitation',i.id,avatar(i.name),i.name,i.roles.join(', '),'Expires '+when(i.expires))).join('')}</section>`:''}`
}

function requests(d, filters) {
  const current=d.requests.filter(r=>r.state==='pending').sort((a,b)=>a.expires.localeCompare(b.expires))
  const section=filters.queue ?? (current.length?'pending':'all')
  const rows=section==='pending'?current:section==='past'?d.requests.filter(r=>r.state!=='pending'):d.requests
  const segments=[['all','All'],['pending','Pending · '+current.length],['past','History']]
  return `<section class="tile">
    <div class="segments" role="group" aria-label="Request status">
      ${segments.map(([key,text])=>`<button type="button" data-act="queue" data-id="${key}" aria-pressed="${key===section}">${text}</button>`).join('')}
    </div>
    ${rows.map(r=>requestRow(r,d.space.kind==='personal')).join('') || empty(section==='pending'?'No pending requests':'No requests here yet')}</section>`
}

function transactions(d, filters) {
  const {rows,before}=d.activity
  const opts=(items,current)=>items.map(([k,v])=>`<option value="${e(k)}" ${k===current?'selected':''}>${e(v)}</option>`).join('')
  return `<section class="tile"><form class="filters" id="filters">
    <input name="merchant" aria-label="Merchant" placeholder="Merchant" value="${e(filters.merchant)}">
    ${d.rights.finance && d.space.kind==='company'?`<select aria-label="Cardholder" name="person"><option value="">Everyone</option>
      ${opts(d.members.map(m=>[m.person,m.name]),filters.person)}</select>`:''}
    <select name="state" aria-label="Status"><option value="">All statuses</option>${opts(['settled','pending','declined','reversed'].map(k=>[k,title(k)]),filters.state)}</select>
    <select name="kind" aria-label="Type"><option value="">All types</option>${opts(['purchase','refund','fee'].map(k=>[k,title(k)]),filters.kind)}</select>
    <select name="receipt" aria-label="Receipt"><option value="">All receipts</option>
      ${opts([['missing','Missing receipt'],['submitted','Submitted'],['changes','Changes requested'],['reviewed','Reviewed']],filters.receipt)}</select>
    <button class="pill primary">Filter</button>${Object.values(filters).some(Boolean)?btn('page','Clear','link','','Transactions'):''}</form>
    ${recent(d,rows)||empty('No matching transactions')}
    ${before?btn('next','More transactions','link','',before):''}
    ${filters.before?btn('first','First page','link'):''}</section>`
}

function treasury(d) {
  const m=d.money
  return `<div class="grid"><section class="tile dark"><span>Available</span><div class="display">${cash(m.free)}</div>
    <div class="actions">${btn('deposit','Add money','pill primary','plus')}${btn('withdraw','Withdraw','pill glass','up')}</div></section>
    ${walletStrip(m)}<section class="tile">${subhead('Position')}${line('Card balances',cash(m.cards))}
    ${line('Reserved',cash(m.reserved))}${line('Restricted',cash(m.restricted))}${line('Total',cash(m.position))}
    ${line('ADA in transit',amount(m.transitAda+m.committedAda,'tADA'))}
    ${line('USDCx reserved',amount(m.committedUsdcx,'USDCx'))}</section>
    <section class="tile">${subhead('Controls')}${btn('reconcile','Reconcile balances','pill wide','check')}
    ${d.rights.manage?btn('pause',d.space.paused?'Resume funding':'Pause funding','pill wide','pause'):''}</section></div>`
}

function activity(d) {
  return `<section class="tile">${d.activityLog.map(log=>line(when(log.created),
    (log.name ?? 'System')+' · '+log.action.replaceAll('.',' '))).join('') || empty('No activity yet')}</section>`
}

function help(d) {
  return `<section class="tile">${subhead('Cases',btn('case','Get help','pill','plus'))}
    ${d.cases.map(c=>row('case-detail',c.id,ico('help'),title(c.topic),when(c.created),title(c.state))).join('')||empty('No open cases')}</section>`
}
