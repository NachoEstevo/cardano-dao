import { amount,cash,e,ico,btn,iconBtn,quick,logo,testBadge,avatar,subhead,empty,row,line,tag,requestRow,transactionRow,title,when,processing,paymentProgress } from './ui.js'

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
  const entries=[]
  if(company && (r.manage || r.reports || space.status!=='eligible')) entries.push(['Overview','home'])
  if(r.holder) entries.push(['Cards','card'])
  if(company && (r.manage || r.finance)) entries.push(['People','people'])
  if(company && !r.reports || r.finance || r.holder) entries.push([company?'Requests':'Funding','requests'])
  if(r.reports || r.holder) entries.push(['Transactions','activity'])
  if(company && r.finance) entries.push(['Treasury','wallet'])
  if(company && r.reports) entries.push(['Activity','clock'])
  entries.push(['Help','help'])
  return entries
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
  const nav=navigation(d).map(([name,symbol])=>`<button data-act="page" data-id="${name}" ${view===name?'aria-current="page"':''}>
    ${ico(symbol)}${name}</button>`)
  const role=company ? me.spaces.find(s=>s.id===space.id)?.roles.map(title).join(' · ') : 'Personal'
  const unread=d.notices.some(n=>!n.seen)||me.invites.length>0
  const pending=d.requests.filter(q=>q.state==='pending').length
  return `<div class="layout"><header><div class="brand">${logo}<span></span>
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
      ${['Overview','Transactions'].includes(view)?monthPicker(d.month):''}
      ${view==='Transactions' && r.finance ? iconBtn('export','Export CSV','download') : ''}
      ${view==='Requests' && pending ? tag(pending+' pending'):''}
      ${iconBtn('reload','Refresh','reset')}</div></div>
      ${space.paused?'<div class="alert">Funding paused</div>':''}
      ${main(d,filters)}
    </main>
    <nav class="mobile-nav" aria-label="Mobile">${nav.slice(0,3).join('')}<button data-act="menu" aria-label="More pages">${ico('more')}More</button></nav>
  </div>`
}

function allowance(d) {
  const b=d.budget
  if(!b) return d.rights.finance ? `<section class="tile">${subhead('Monthly budget')}
    ${d.rights.manage?btn('open-budget','Open budget','pill primary','plus'):empty('Waiting for the owner')}</section>`:''
  const month=new Date(b.period+'T00:00:00Z').toLocaleDateString('en-US',{month:'long',timeZone:'UTC'})
  return `<section class="tile budget">
    <div class="pair"><span>${e(month)} funding limit</span>${d.rights.finance?btn('preview-budget','Check amount','pill','shield'):''}</div>
    <strong>${cash(b.remaining)} left</strong>
    <progress aria-label="Funding used and reserved" max="${b.limit}" value="${b.used+b.committed}"></progress>
    <div class="pair"><small>${cash(b.used)} used${b.committed?' · '+cash(b.committed)+' reserved':''}</small>
    <small>${cash(b.limit)}</small></div></section>`
}

function overview(d) {
  const {summary:s,money:m,space}=d
  if(space.status!=='eligible') return `<section class="tile">
    ${subhead(space.name,tag(space.status))}
    ${line('Owner',d.members.find(m=>m.roles.includes('owner'))?.name ?? 'Assigned')}
    ${line('Independent approver',d.members.find(m=>m.roles.includes('approver'))?.name ?? 'Pending')}
    <div class="actions">${d.rights.manage?btn('invite','Invite','pill','plus'):''}
    ${space.status==='draft'&&d.rights.manage ? btn('submit-company','Submit for review','pill primary'):''}
    ${space.status==='review'&&d.rights.approver?btn('approve-company','Approve test company','pill primary'):''}</div>
  </section>`
  if(!m) return `<section class="tile">${subhead('Requests')}${d.requests.map(requestRow).join('')||empty('All caught up')}</section>`
  const pending=d.requests.filter(t=>t.state==='pending')
  const stat=(name,value,id)=>`<button type="button" data-act="metric" data-id="${id}">
    <span>${name}</span><strong>${cash(value)}</strong></button>`
  return `<div class="grid company">
    <section class="tile dark"><span>Available in treasury</span><div class="display">${cash(m.free)}</div>
      <div class="actions">${d.rights.finance?btn('deposit','Add money','pill primary','plus'):''}
      ${d.rights.manage?btn('invite','Invite','pill glass','people'):''}</div></section>
    ${allowance(d)}
    ${d.rights.reports?`<section class="tile stats">
      ${stat('Settled spend',s.spend,'spend')}${stat('Pending purchases',s.pending,'pending')}
      ${stat('Refunds',s.refunds,'refunds')}${stat('Fees',s.fees,'fees')}</section>
    <section class="tile">
      ${subhead('Transactions',btn('page','See all','link','','Transactions'))}
      ${s.missing?btn('metric',s.missing+' missing receipt'+(s.missing===1?'':'s'),'attention','receipt','missing'):''}
      ${d.activity.rows.slice(0,5).map(t=>transactionRow(t,false)).join('')||empty('No activity this month')}</section>`:''}
    <div class="stack">
      ${!d.rights.holder && !d.rights.manage && !d.rights.finance?'':`<section class="tile">
        ${subhead('Pending requests',btn('page','See all','link','','Requests'))}
        ${pending.slice(0,3).map(requestRow).join('') || empty('All caught up')}</section>`}
      <section class="tile">${subhead('Balances')}${line('On cards',cash(m.cards))}${line('Reserved',cash(m.reserved))}
      ${line('Under review',cash(m.restricted))}</section></div>
  </div>`
}

function cards(d) {
  const personal=d.space.kind==='personal'
  const card=d.cards.find(c=>c.holder===d.actor)
  const p=d.members.find(m=>m.person===d.actor)
  const pending=d.requests.find(q=>q.holder===d.actor && q.kind==='issue' &&
    (q.state==='pending'||['queued','sent','review'].includes(q.outcome)))
  const deposit=personal && d.requests.find(q=>q.kind==='fund' && (processing(q)||q.outcome==='review'))
  const funded=personal && d.money.free>=d.tariff.issue
  if(!card) return `<section class="get-card">
    <div class="product-img"><cardo-card angled></cardo-card></div>
    <div class="intro-copy">
      ${personal?`<small class="balance-label">Cardo balance</small><div class="display">${cash(d.money.free)}</div>`:'<h2>Virtual card</h2>'+line('Currency','USD')}
      ${line(personal?'Virtual card':'One-time fee',cash(d.tariff.issue))}${line('Monthly fee','$0.00')}
      ${pending?(processing(pending)?paymentProgress(pending):requestRow(pending)):
        deposit?(processing(deposit)?paymentProgress(deposit):btn('request','Payment under review','pill wide','clock',deposit.id)):
        personal?`<div class="start-actions">${funded?'':btn('deposit','Add money','pill primary wide','plus')}
          ${btn('issue','Get card',funded?'pill primary wide':'pill wide','card')}
          ${funded?btn('deposit','Add money','pill wide','plus'):''}</div>`:btn('issue','Request card','pill primary wide','plus')}
      </div></section>
      ${personal? personalBalances(d,true) : ''}`
  const active = !card.blocked && card.state==='active' && card.desired==='active'
  const status = card.blocked?'Review':card.state!==card.desired?(card.desired==='frozen'?'Freezing':'Updating'):title(card.state)
  const rows=d.activity.rows.filter(t=>t.card===card.id)
  const funds=d.requests.filter(q=>q.holder===d.actor && (q.outcome || q.state==='pending')).slice(0,3)
  const review=d.requests.find(q=>q.card===card.id && q.outcome==='review')
  const adding=d.requests.find(q=>q.card===card.id && q.kind==='load' && processing(q))
  return `<div class="grid">
    <section class="tile main-card">
      <div class="pair"><span>Card available</span>${tag(status.toLowerCase())}</div>
      <div class="display">${cash(card.available)}</div>
      ${adding?paymentProgress(adding):''}
      ${review?btn('request','Payment under review','pill wide','clock',review.id):''}
      <cardo-card class="account-card" data-act="${active?'details':'manage-card'}" data-id="${e(card.id)}" tail="${e(card.tail)}"></cardo-card>
      ${active && !review && !adding && !d.space.paused?btn('add',personal?'Add money':'Request funds','pill primary wide','plus',card.id):''}
      ${!active && !card.blocked && !d.space.paused && card.state==='frozen' && card.desired==='frozen' && (personal || d.rights.manage)
        ?btn('unfreeze','Unfreeze card','pill primary wide','play',card.id):''}
      <div class="quick-row">
        ${active?quick('details','Details','eye',card.id)+quick('freeze','Freeze','snow',card.id):''}
        ${quick('manage-card','More','more',card.id)}</div>
      ${active?btn('purchase','Make a purchase','link wide','shop',card.id):''}
    </section>
    <div class="stack">
      ${personal?personalBalances(d):`<section class="tile budget">
        <span>Monthly funding remaining</span><strong>${cash(p.remaining)}</strong>
        <progress aria-label="Personal funding used" max="${p.cap||1}" value="${Math.min(p.used,p.cap)}"></progress>
        <div class="pair"><small>${cash(p.used)} used</small><small>${cash(p.cap)} limit</small></div>
        ${p.remaining<Math.max(0,p.cap-p.used)?'<small>Limited by the remaining company budget.</small>':''}</section>`}
      ${card.held? `<section class="tile slim">${line('Pending purchases',cash(card.held))}<small>Already deducted from available funds.</small></section>`:''}
      <section class="tile">${subhead('Transactions',btn('page','See all','link','','Transactions'))}
        ${rows.slice(0,5).map(t=>transactionRow(t,personal,true)).join('')||empty('No purchases yet')}</section>
      <section class="tile">${subhead(personal?'Funding':'Requests',btn('page','See all','link','',personal?'Funding':'Requests'))}
        ${funds.map(r=>requestRow(r,personal)).join('')||empty('No requests yet')}</section>
    </div></div>`
}

function personalBalances(d,beforeIssue=false) {
  const m=d.money
  const retired=m.cards-d.cards.reduce((sum,c)=>sum+c.balance,0)
  const free=m.free>0 && !beforeIssue?`<section class="tile slim"><div class="pair"><div class="text"><small>Cardo balance</small>
    <b>${cash(m.free)}</b></div>${btn('withdraw','Withdraw','pill','up')}</div></section>`:''
  const held=retired?`<section class="tile slim">${line('Retired card',cash(retired))}
    <small>Under review · See Help</small></section>`:''
  const exit=beforeIssue && m.free>0?btn('withdraw','Withdraw balance','link wide','up'):''
  return free+walletStrip(m)+held+exit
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
    ${rows.map(t=>transactionRow(t,d.space.kind==='personal')).join('')||empty('No matching transactions')}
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
