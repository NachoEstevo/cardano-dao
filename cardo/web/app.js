import { v2, receipts } from '/reserve-receipts.js';
import { createStudio } from './studio.js';
import { icon, mark, wordmark } from './icons.js';

const $ = selector => document.querySelector(selector);
const studio = createStudio();
const key = 'kado-studio-v1';
let actions = [];
try {
  actions = JSON.parse(sessionStorage.getItem(key) || '[]');
  for (const action of actions) studio.act(action);
} catch {
  actions = [];
  studio.act({ type: 'reset' });
}
let data = studio.snapshot();
let page = 'home', hidden = false, timer;
const dialog = $('dialog');
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const money = n => usd.format(n / 100);
const short = (s, year = false) => new Date(s+'T12:00:00Z').toLocaleDateString('en-US', {
  day:'numeric', month:'short', ...(year && { year:'numeric' }), timeZone:'UTC'
});
const status = {ACTIVE:'Active', PENDING:'Needs setup', EXPIRED:'Expired', SUSPENDED:'Paused'};
const reasons = {SETTLED:'Approved', SUSPENDED:'Paused', PRICE_LIMIT:'Above price limit', EXPIRED:'Permission expired', INSUFFICIENT_FUNDS:'Insufficient funds'};
const find = id => [...data.subscriptions, ...data.offers].find(s => s.id === id);
const symbol = (action, label, name) => `<button class="symbol" data-action="${action}" aria-label="${label}" title="${label}">${icon(name)}</button>`;
const btn = (action, label, style = 'primary') => `<button class="btn ${style}" data-action="${action}">${label}</button>`;
const headline = (id, title, sub) => `<div class="intro">${id ? mark(id) : ''}<h2 id="modal-title">${title}</h2><p>${sub}</p></div>`;
const pending = () => data.subscriptions.find(s => s.status === 'PENDING');

function toast(message) {
  clearTimeout(timer);
  $('#toast').textContent = message;
  timer = setTimeout(() => $('#toast').textContent = '', 3400);
}
function show(content) {
  $('#modal').innerHTML = symbol('close','Close','close') + content;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  dialog.querySelector('h2').tabIndex = -1;
  dialog.querySelector('h2').focus({preventScroll:true});
}
function act(action) {
  data = studio.act(action);
  actions = action.type === 'reset' ? [] : [...actions, action];
  try { sessionStorage.setItem(key, JSON.stringify(actions)); } catch { toast('Reloading this tab will reset the demo.'); }
  render();
}
function activity(events, full = false) {
  return events.map(e => `<div class="movement">
    ${mark(e.merchantId)}<div><b>${find(e.merchantId).name}</b><small>${short(e.date,full)}</small></div>
    <div class="end ${e.approved ? '' : 'denied'}"><b>${e.approved ? '−' : ''}${money(e.amountCents)}</b>
      <small>${e.approved ? 'Approved' : e.reason==='INSUFFICIENT_FUNDS' ? 'Insufficient funds' : `Blocked · ${reasons[e.reason]}`}</small></div></div>`).join('');
}
function subscription(s) {
  const limit = s.status === 'EXPIRED' ? 'Permission expired' : s.status === 'SUSPENDED' ? 'Payments paused' :
    s.remaining === null ? 'No end date' : s.remaining === 0 ? 'No renewals left' :
    s.remaining === 1 ? '1 renewal left' : `${s.remaining} renewals left`;
  const warning = s.nextDate && s.maxCents && s.priceCents > s.maxCents;
  return `<button class="service" data-action="detail:${s.id}">
    ${mark(s.id)}<span><b>${s.name}</b><small>${s.status === 'PENDING' ? 'Choose a duration' : limit}</small></span>
    <span class="service-state ${s.status}"><i></i>${status[s.status]}</span>
    <span class="end"><b>${money(s.priceCents)}</b><small class="${warning ? 'warning' : ''}">${warning ? 'Above price limit' : s.nextDate ? (s.remaining === 0 ? 'Ends ' : 'Next ')+short(s.nextDate) : 'No upcoming charge'}</small></span>
    ${icon('right')}</button>`;
}
function offers() {
  return `<section class="panel shops"><div class="section-title"><h2>Simulate a purchase</h2>${icon('card')}</div>
    <p>Pay for the first month and choose how many renewals to allow.</p>
    <div class="offers">${data.offers.map(s => `<button class="offer" data-action="shop:${s.id}">
      ${mark(s.id)}${icon('up')}<b>${s.name}</b><small>${money(s.priceCents)} / month</small></button>`).join('')}
    </div>${!data.offers.length ? btn('reset','Restart demo','secondary') : ''}</section>`;
}
function proof() {
  const renderReceipts = rows => `<div class="receipts">${rows.map(([label,value,hash]) =>
    `<a href="https://preprod.cexplorer.io/tx/${hash}" target="_blank" rel="noopener noreferrer">
      <b>${label}</b><strong>${value}</strong><code>${hash.slice(0,8)} ↗</code></a>`).join('')}</div>`;
  const records = [
    ['Feb 28', 'Editor', 2001, 'Above price limit'],
    ['Feb 28', 'Editor', 2000, 'Approved'],
    ['Feb 28', 'Editor', 2000, 'Payment already pending'],
    ['Mar 31', 'Editor', 2000, 'Approved'],
    ['Apr 30', 'Editor', 2000, 'Permission expired'],
    ['Apr 30', 'Music', 2000, 'Approved']
  ];
  return `<section class="panel evidence">
    <div class="recognized">${icon('shield')} V2 · Cardano Preprod and Lithic Sandbox</div>
    <h1>From signed permission to payment</h1>
    <p>On December 3, a local test wallet signed a reserve for Editor from this screen. Lithic declined $20.01, approved $20, and declined another attempt for the same renewal.</p>
    ${renderReceipts(v2)}
    <p>While the payment was pending, local contract evaluation rejected an early withdrawal. After checking settlement in Lithic, the operator and verifier signed the collection transaction.</p>
    <small>The links show public tADA transactions. The USD payments ran in Lithic Sandbox. Both test keys were managed on the same machine.</small>
    <div class="wallet-actions">${btn('wallet','Try a reserve '+icon('arrow'),'dark')}</div>
    </section><section class="panel evidence">
    <div class="recognized">${icon('shield')} V1 · Earlier test · Dec 3, 2026</div>
    <h2>Two reserves, one payment</h2>
    <p>The first month was already paid in the simulation. The cardholder reserved 3 tADA for December and 3 tADA for January. Each reserve could be spent once.</p>
    ${renderReceipts(receipts)}
    <p>Lithic Sandbox declined $20.01, approved $20, and declined the duplicate attempt. The earlier subscription prototype allowed the December collection after Lithic confirmed settlement. The cardholder recovered the January reserve early.</p>
    <small>Both reserves ended at 0 tADA. tADA is a test asset. The links open the public receipts in Cexplorer.</small>
    </section><section class="panel evidence">
    <div class="recognized">${icon('shield')} Lithic Sandbox · Dec 3, 2026</div>
    <h2>One card, six decisions</h2>
    <p>Lithic checked with the prototype before authorizing each payment. Editor had a $20 limit and permission for three months, including January, which was already paid. Music could keep renewing.</p>
    <div class="proof-rows">${records.map(([date,name,cents,reason]) =>
      `<div class="proof-row"><span>${date}</span><b>${name}</b><b>${money(cents)}</b>
        <span class="service-state ${reason==='Approved'?'ACTIVE':'EXPIRED'}">${reason}</span></div>`).join('')}</div>
    <p>The dates and first payment were simulated. All three approvals were voided, and the card was closed. This record comes from a separate run.</p>
    ${btn('home','Try the simulator '+icon('arrow'),'dark')}</section>`;
}
function render() {
  const nav = (id, text) => `<button data-action="${id}" ${page===id ? 'aria-current="page"' : ''}>${text}</button>`;
  $('#bar').innerHTML = `<button data-action="home" aria-label="Cardo home">${wordmark}</button>
    <nav>${nav('home','Overview')}${nav('history','Activity')}${nav('wallet','Reserve')}${nav('proof','Evidence')}</nav>
    <div class="tools"><button data-action="info" class="demo-badge"><i></i>Local demo ${icon('info')}</button><span class="avatar">IE</span></div>`;
  if (page==='wallet') {
    const root = document.createElement('section');
    root.className = 'wallet-page panel';
    root.textContent = 'Looking for wallets…';
    $('#main').replaceChildren(root);
    import('./wallet.js').then(({ renderWallet }) => {
      if (root.isConnected) renderWallet(root);
    }).catch(() => { root.textContent = 'Unable to open the reserve. Restart Cardo with npm run wallet.'; });
    return;
  }
  if (page==='proof') { $('#main').innerHTML = proof(); return; }
  const top = `<div class="top"><h1>${page==='home' ? 'Overview' : 'Activity'}</h1>
    <div class="clock"><span>${icon('calendar')}${short(data.date,true)}</span>${symbol('reset','Restart demo','reset')}
    ${btn('advance','Advance one month '+icon('forward'),'dark')}</div></div>`;
  const list = [...data.subscriptions].sort((a,b) => Number(b.status==='PENDING')-Number(a.status==='PENDING'));
  $('#main').innerHTML = top + (page === 'history' ?
    `<section class="panel ledger"><div class="section-title"><h2>Payments and attempts</h2><span>Total blocked · ${money(data.blockedCents)}</span></div>${activity(data.events,true)}</section>` :
    `<div class="dashboard">
      <div class="stack"><div class="card">
        <div class="card-head">${wordmark}${icon('wave')}</div>
        <div class="balance"><div>Available balance ${symbol('hide',hidden ? 'Show balance' : 'Hide balance',hidden?'hidden':'eye')}</div>
        <strong>${hidden ? '•••••' : money(data.balanceCents)}</strong></div>
        <div class="card-foot"><span>•••• &nbsp; 4829</span>${btn('fund',icon('plus')+'Add funds','glass')}</div>
      </div>
      <section class="panel recent"><div class="section-title"><h2>Activity</h2><button class="link" data-action="history">View all ${icon('arrow')}</button></div>
        ${activity(data.events.slice(0,3))}</section></div>
      <div class="stack"><section class="panel subscriptions">
        <div class="section-title"><h2>Subscriptions</h2><div class="end"><b>${money(data.spentCents)}</b><small>Paid this month</small></div></div>
        ${list.map(subscription).join('')}
      </section>
      ${offers()}</div>
    </div>`);
}
function purchase(id) {
  const s = find(id);
  show(headline(id,`Subscribe to ${s.name}`,'Test checkout · Monthly plan')+
    `<div class="method">${icon('card')} Cardo •••• 4829 <span>${money(data.balanceCents)}</span></div>
    <div class="pair">First month <b>${money(s.priceCents)}</b></div>`+
    btn('buy:'+id,`Pay ${money(s.priceCents)}${icon('arrow')}`)+'<p class="fine">This checkout uses test funds.</p>');
}
function configure(id) {
  const s = find(id);
  show(`<div class="recognized">${icon('check')} First payment approved · ${money(s.priceCents)}</div>`+
    headline(id,`How long do you want to pay for ${s.name}?`, 'This looks like a monthly subscription.')+
    `<fieldset><legend>Total duration</legend><div class="options">${[1,3,6,0].map(n =>
      `<label><input type="radio" name="period" value="${n}" ${n===3?'checked':''}>${n ? `${n} ${n===1?'month':'months'}` : 'No end date'}</label>`).join('')}</div></fieldset>
      <div id="timeline"></div><p id="outcome" aria-live="polite"></p>
      <label class="protect"><span>${icon('shield')} Block price increases <small>Up to ${money(s.priceCents)} per charge</small></span>
      <input type="checkbox" id="cap" role="switch" checked></label>`+
    btn('save:'+id,'Save permission'+icon('check'))+
    '<p class="fine">Contact the provider to cancel the subscription.</p>');
  explainPeriod();
}
function explainPeriod() {
  const n = Number($('[name=period]:checked').value);
  $('#timeline').innerHTML = Array.from({length:n ? n+1 : 4}, (_,i) => {
    const date = new Date(data.date+'T12:00:00Z');
    date.setUTCMonth(date.getUTCMonth()+i);
    const label = date.toLocaleDateString('en-US',{month:'short', timeZone:'UTC'});
    const stop = n > 0 && i === n;
    return `<span class="${stop?'stop':i===0?'paid':''}">${icon(stop?'close':i===0?'check':'clock')}${label}</span>`;
  }).join('');
  $('#outcome').textContent = n === 1 ? 'The first month is paid. The next renewal will be blocked.' :
    n ? `The first month is paid. ${n-1} renewals remain.` : 'The subscription can renew each month until you pause it.';
}
function detail(id) {
  const s = find(id);
  if (s.status === 'PENDING') return configure(id);
  const expired = s.status === 'EXPIRED';
  show(headline(id,s.name,`${status[s.status]} · ${money(s.priceCents)} per month`)+
    `<div class="pair">Duration <b>${s.totalMonths ? `${s.totalMonths} ${s.totalMonths===1 ? 'month' : 'months'}` : 'No end date'}</b></div>
    <div class="pair">Renewals left <b>${s.remaining ?? 'Unlimited'}</b></div>
    <div class="pair">Limit per charge <b>${s.maxCents ? money(s.maxCents) : 'No limit'}</b></div>`+
    (expired ? '<p>This permission has expired. Future charges are blocked.</p>' :
    `<label class="price">Price ${s.name} will try to charge (USD)<input type="number" id="price" min="0.01" max="9999" step="0.01" value="${(s.priceCents/100).toFixed(2)}" required></label>`+
    btn('price:'+id,'Simulate a new price','secondary')+
    (s.status==='ACTIVE'?btn('pause:'+id,icon('pause')+'Pause payments','dark'):btn('resume:'+id,icon('play')+'Resume payments')))+
    '<p class="fine">The block applies to the entire merchant. Contact the provider to cancel the subscription.</p>');
}
function advance() {
  if (pending()) return configure(pending().id);
  act({type:'advance'});
  const rows = data.events.filter(e => e.date === data.date).sort((a,b) => Number(a.approved)-Number(b.approved));
  const blocked = rows.filter(e => !e.approved).length;
  show(headline(null,short(data.date,true),`${money(data.spentCents)} paid · ${blocked} ${blocked===1?'decline':'declines'}`)+
    (rows.length ? activity(rows) : '<p>No new payment attempts.</p>')+
    btn('advance','Advance another month '+icon('forward'))+btn('close','Back to dashboard','plain'));
}

function run(command, id) {
  if (command==='close') return dialog.close();
  if (command==='home' || command==='history' || command==='proof' || command==='wallet') {
    page = command;
    render();
    window.scrollTo(0,0);
    return;
  }
  if (command==='hide') {
    hidden = !hidden;
    render();
    return $('[data-action=hide]').focus();
  }
  if (command==='info') return show(headline(null,'Try Cardo','This demo uses a test card and test funds.')+
    '<p>Choose Cursor, pay for the first month, and allow three months total. Advance the clock three times to see what happens to the fourth charge.</p><p>This tab simulates the catalog and payments locally.</p>'+btn('close','Close'));
  if (command==='advance') return advance();
  if (command==='shop') return pending() ? configure(pending().id) : purchase(id);
  if (command==='detail') return detail(id);
  if (command==='buy') {
    act({ type:'checkout', id });
    if (pending()) return configure(id);
    return show(headline(id,'Insufficient funds','The first payment was declined. Add test funds and try again.')+btn('fund','Add funds'));
  }
  if (command==='reset') return show(headline(null,'Restart the demo?','This restores December 3, the original three subscriptions, and the starting balance.')+btn('confirm','Restart demo','dark')+btn('close','Cancel','plain'));
  if (command==='fund') return show(headline(null,'Add funds','Add $100 in test funds to your card.')+btn('topup','Add $100')+btn('close','Cancel','plain'));
  let message;
  if (command==='save') {
    const totalMonths = Number($('[name=period]:checked').value) || null;
    act({type:'configure',id,totalMonths,maxCents:$('#cap').checked ? find(id).priceCents : null});
    message = 'Permission saved. Advance one month to try it.';
  } else if (command==='price') {
    if (!$('#price').reportValidity()) return;
    act({type:'price',id,priceCents:Math.round($('#price').valueAsNumber*100)});
    message = 'The next attempt will use the new test price.';
  } else if (command==='topup') {
    act({type:'topup',amountCents:10000});
    message = 'Added $100 in test funds.';
  } else if (command==='confirm') {
    page = 'home';
    act({type:'reset'});
    message = 'Demo restarted.';
  } else if (command==='pause'||command==='resume') {
    act({type:command,id});
    message = command==='pause'?'Payments paused.':'Payments resumed.';
  }
  dialog.close();
  if (command==='save' && window.innerWidth<=920) window.scrollTo(0,0);
  if (message) toast(message);
}
document.addEventListener('click', e => {
  const button = e.target.closest('button[data-action]');
  if (button) run(...button.dataset.action.split(':'));
  else if (e.target === dialog) dialog.close();
});
document.addEventListener('change', e => { if (e.target.name==='period') explainPeriod(); });
render();
