import { chatgpt, icon, mark, wordmark } from './icons.js';

const $ = selector => document.querySelector(selector);
const app = $('#app'), modal = $('dialog'), sheet = $('#sheet');
const storageKey = 'kado.account.v1';
const cash = n => (n / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const date = (at, day = false) => new Date(at).toLocaleDateString('en-US', {
  month: 'short', ...(day ? { day: 'numeric' } : {}), year: 'numeric', timeZone: 'UTC'
});
const reasons = { SUSPENDED: 'Paused', EXPIRED: 'Expired', PRICE_LIMIT: 'Over limit', INSUFFICIENT_FUNDS: 'Low balance' };
const labels = { deposit: 'Add money', withdraw: 'Withdraw', direct: 'Cardano payment', card: 'Card payment',
  declined: 'Declined', released: 'Released' };
const role = { deposit: 'plus', withdraw: 'up', direct: 'wallet' };
let state, busy = false, timer, expanded = false, submit, selected;
$('#brand').innerHTML = wordmark;
const service = id => state.subscriptions.find(m => m.id === id);
const logo = id => id === 'chatgpt' ? chatgpt :
  id === 'spotify' ? mark(id) : '<span class="transfer">' + icon(role[id] || 'card') + '</span>';
const button = (action, label, cls = '') => '<button type="button" class="' + cls + '" data-do="' + action + '">' + label + '</button>';
const pair = (label, value) => '<div class="pair"><span>' + label + '</span><b>' + value + '</b></div>';
function notify(text) {
  clearTimeout(timer);
  const toast = $('.toast');
  toast.textContent = text;
  toast.hidden = false;
  timer = setTimeout(() => { toast.hidden = true; }, 3500);
}
function segments(count, paid) {
  if (!count) return '';
  return '<span class="segments" aria-hidden="true">' +
    Array.from({ length: count }, (_, i) => i < paid ? '<i class="paid"></i>' : '<i></i>').join('') + '</span>';
}
function status(m) {
  if (m.status === 'NEW') return 'First month paid';
  if (m.status !== 'ACTIVE') return reasons[m.status];
  return m.months ? m.paid + ' of ' + m.months + ' months paid' : 'Monthly';
}
function subscription(m) {
  const fresh = m.status === 'NEW';
  return button('service:' + m.id, '<span class="tiletop">' + logo(m.id) + icon('right') + '</span>' +
    '<span class="name">' + m.name + '</span><span class="price">' + cash(m.price) + '</span>' +
    (fresh ? '<span class="set">Set limit</span>' : '<span class="plan">' + status(m) +
      segments(m.months, m.paid) + '</span>'), 'tile');
}
function payment(e, index) {
  const posted = ['deposit', 'withdraw', 'direct', 'card'].includes(e.kind);
  const detail = e.reason ? 'Declined · ' + (reasons[e.reason] || 'Not allowed') : e.kind === 'released' ? 'Released' : date(e.at, true);
  return button('receipt:' + index, logo(e.merchant || e.kind) +
    '<span class="name">' + (service(e.merchant)?.name || labels[e.kind]) + '<small>' + detail + '</small></span>' +
    '<span class="amount ' + (posted ? e.kind : 'muted') + '">' +
    (posted ? e.kind === 'deposit' ? '+' : '−' : '') + cash(e.amount) + '</span>', 'row');
}
function render() {
  const s = state;
  $('#date').textContent = date(s.at);
  const amount = cash(s.availableCents).split('.');
  const action = (kind, title) => button(kind, '<span>' + icon(role[kind]) + '</span>' + title, 'quick');
  const due = s.pending.map(p => button('hold:' + p.ref, logo(p.merchant) +
    '<span class="name">' + service(p.merchant).name + '</span>' + cash(p.amount) + icon('right'), 'row')).join('');
  const next = s.actions.includes('advance') ? button('advance', icon('calendar') + 'Next month', 'next') : '';
  app.innerHTML = `<section class="funds" aria-label="Account">
    <div class="stack"><button class="metal" data-do="balance" aria-label="Balance details, ${cash(s.availableCents)} available">
      <span class="engraving" aria-hidden="true"></span>
      <span class="cardtop"><span>CARDO</span>${icon('wave')}</span>
      <span class="available">Available</span>
      <span class="balance">${s.frozen ? '—' : amount[0] + '<span>.' + amount[1] + '</span>'}</span>
      <span class="cardfoot"><span>•••• 4242</span><span>Pending &nbsp;${cash(s.heldCents)}</span></span>
    </button></div>
    <div class="shortcuts">${action('deposit', 'Add')}${action('withdraw', 'Withdraw')}${action('direct', 'Pay')}</div>
    </section>
    <div class="ledger">
      ${s.frozen || s.retiring ? '<div class="notice">' + (s.frozen ? 'Account locked. Settlement needs review.' : 'Demo limit reached. Withdraw or reset.') + button('demo', 'Details') + '</div>' : ''}
      <section class="subs"><div class="heading"><h1>Subscriptions</h1>${next}</div><div class="tiles">${s.subscriptions.map(subscription).join('')}</div></section>
      ${due ? '<section><div class="heading"><h2>Pending</h2>' + button('settle', 'Settle ' + cash(s.heldCents), 'next') + '</div>' + due + '</section>' : ''}
      <section class="transactions"><div class="heading"><h2>Transactions</h2>${s.history.length > 4 ? button('more', expanded ? 'Show less' : 'View all', 'plain') : ''}</div>
      ${s.history.slice(0, expanded ? undefined : 4).map(payment).join('')}</section>
    </div>`;
  for (const control of app.querySelectorAll('.quick')) control.disabled = !s.actions.includes(control.dataset.do);
  if (s.frozen) for (const b of app.querySelectorAll('button:not([data-do="demo"]):not([data-do^="receipt:"])')) b.disabled = true;
}
async function run(action, fields = {}) {
  if (busy) return;
  busy = true;
  app.setAttribute('aria-busy', 'true');
  const primary = sheet.querySelector('[type=submit]');
  if (primary) primary.disabled = true;
  try {
    const id = sessionStorage.getItem(storageKey);
    const r = await fetch('/api/account', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, revision: state?.revision, action, ...fields }) });
    const data = await r.json();
    if (!r.ok) {
      if (r.status === 422 && modal.open) { $('#error').textContent = data.error; return; }
      if (r.status === 410) sessionStorage.removeItem(storageKey);
      throw Error(data.error || 'Account unavailable.');
    }
    state = data;
    sessionStorage.setItem(storageKey, data.id);
    modal.close();
    render();
    if (action !== 'open') notify(action === 'advance' ? (data.heldCents ? cash(data.heldCents) + ' pending' : 'No payments approved')
      : action === 'settle' ? 'Payments settled' : action.startsWith('release:') ? 'Hold released'
      : labels[action] ? 'Transfer confirmed' : 'Subscription updated');
  } catch (e) {
    modal.close();
    app.innerHTML = '<section class="error"><h1>Account unavailable</h1><p></p>' + button('refresh', 'Refresh', 'primary') + '</section>';
    $('.error p').textContent = e.message;
  } finally {
    if (primary) primary.disabled = false;
    app.setAttribute('aria-busy', 'false');
    busy = false;
  }
}
function show(title, content, label, fn) {
  submit = fn;
  sheet.innerHTML = '<div class="heading"><h2 id="title">' + title + '</h2>' + button('close', icon('close'), 'close') + '</div>' +
    content + '<p role="alert" id="error"></p>' + (label ? '<button type="submit" class="primary">' + label + '</button>' : '');
  $('.close').setAttribute('aria-label', 'Close');
  if (!modal.open) modal.showModal();
  if (!sheet.querySelector('.choices')) sheet.querySelector('input')?.focus({ preventScroll: true });
}
const amountField = (label, value, limit) => '<label>' + label + '<span class="input">$<input required name="amount" inputmode="decimal" type="number" step=".01" min=".01" max="' + limit + '" value="' + value + '"></span></label>';
const cents = () => Math.round(sheet.elements.amount.valueAsNumber * 100);
function edit(m, changeLimits = false) {
  const summary = pair('Monthly price', cash(m.price));
  if (m.status === 'NEW' || changeLimits) {
    selected = changeLimits ? m.months || 0 : 3;
    const min = m.cycle || 1;
    const choices = [1, 3, 6].filter(n => n >= min);
    const other = Array.from({ length: 36 }, (_, i) => i + 1).filter(n => n >= min && !choices.includes(n));
    const custom = other.length ? '<select aria-label="Other duration in months"><option disabled value="">More</option>' +
      other.map(n => '<option value="' + n + '">' + n + '</option>').join('') + '</select>' : '';
    show(m.name, summary + pair('First month', 'Paid') + '<fieldset><legend>Total months</legend><div class="choices">' +
      choices.map(n => button('months:' + n, n)).join('') + custom + button('months:0', 'Ongoing') + '</div></fieldset><div id="duration"></div>' +
      amountField('Monthly limit', (m.cap ?? m.price) / 100, 1000) +
      (m.reserved ? '<p>This change applies to future payments.</p>' : ''), 'Save', () =>
      run((changeLimits ? 'edit:' : 'plan:') + m.id, { months: selected || null, cap: cents() }));
    sheet.dataset.merchant = m.id;
    choose(selected);
    sheet.querySelector('[aria-pressed=true], select.chosen')?.focus({ preventScroll: true });
  } else {
    const change = (m.status === 'SUSPENDED' ? 'resume:' : 'pause:') + m.id;
    show(m.name, summary + pair('Monthly limit', cash(m.cap)) + pair('Status', status(m)) +
      segments(m.months, m.paid) + pair('Ends', m.expiresAt ? date(m.expiresAt, true) : 'Ongoing') +
      (m.reserved ? pair('Pending', cash(m.price)) : '') +
      (state.actions.includes('edit:' + m.id) ? button('edit:' + m.id, 'Edit limits', 'secondary') : '') +
      (m.status === 'ACTIVE' ? '<p>Pausing blocks future payments. Existing holds can still settle. Cancel the subscription with the merchant.</p>' : ''),
      state.actions.includes(change) ? (m.status === 'ACTIVE' ? 'Pause payments' : 'Resume payments') : '', () => run(change));
  }
}
function choose(n) {
  selected = n;
  for (const option of sheet.querySelectorAll('.choices button')) option.setAttribute('aria-pressed', String(option.dataset.do === 'months:' + n));
  const other = sheet.querySelector('select');
  if (other) {
    other.value = sheet.querySelector('[aria-pressed=true]') ? '' : String(n);
    other.classList.toggle('chosen', other.value !== '');
  }
  const m = service(sheet.dataset.merchant);
  $('#duration').innerHTML = segments(n, m.paid || 1) + (n ? pair('Future months', n - (m.cycle || 1)) : pair('Renewals', 'Until paused'));
}
function handle(action) {
  const [kind, key] = action.split(':');
  if (busy) return;
  if (kind === 'close') return modal.close();
  if (kind === 'months') return choose(Number(key));
  if (kind === 'service') return edit(service(key));
  if (kind === 'edit') return edit(service(key), true);
  if (kind === 'more') { expanded = !expanded; render(); return; }
  if (kind === 'refresh') return run('open');
  if (kind === 'reset') {
    sessionStorage.removeItem(storageKey);
    expanded = false;
    return run('open');
  }
  if (kind === 'demo') return show('Demo', pair('Card', 'Simulated') + pair('Cardano', 'Local emulator') +
    pair('Test rate', '$1 = 1 test ADA') + pair('Network fees', 'Sponsored') +
    '<p>Test funds only. Reset clears this tab’s activity.</p>' + button('reset', 'Reset demo', 'secondary'));
  if (kind === 'balance') return show('Balance', pair('Cardano treasury', state.treasury / 100 + ' test ADA') +
    pair('Account', cash(state.bookCents)) + pair('Pending', cash(state.heldCents)) +
    pair('Available', cash(state.availableCents)) + pair('Network fees', 'Sponsored') + button('demo', 'Demo details', 'secondary'));
  if (kind === 'hold') {
    const p = state.pending.find(h => h.ref === key);
    return show(service(p.merchant).name, pair('Pending', cash(p.amount)) + pair('Date', date(p.at, true)) +
      '<p>Release returns this hold to your available balance.</p>', 'Release hold', () => run('release:' + key));
  }
  if (kind === 'receipt') {
    const e = state.history[Number(key)], receipt = state.receipts.find(r => r.hash === e.hash);
    return show(service(e.merchant)?.name || labels[e.kind], pair('Amount', cash(e.amount)) + pair('Date', date(e.at, true)) +
      pair('Status', reasons[e.reason] || labels[e.kind]) + (receipt ? pair('Cardano', 'Emulator · Block ' + receipt.block) +
      pair('Batch size', state.history.filter(h => h.hash === receipt.hash).length) +
      pair('Network fee', receipt.feeLovelace / 1e6 + ' test ADA') +
      pair('Paid by', 'Sponsor') + '<code>' + receipt.hash + '</code>' : ''));
  }
  if (role[kind]) {
    const max = kind === 'deposit' ? 1000 : Math.min(1000, state.availableCents / 100);
    return show(labels[kind], pair(kind === 'deposit' ? 'From' : 'To', kind === 'direct' ? 'Demo merchant' : 'Cardano test wallet') +
      pair('Available', cash(state.availableCents)) + (max ? amountField('Amount', Math.min(10, max), max) : '<p>No funds available.</p>'),
      max ? (kind === 'direct' ? 'Pay' : labels[kind]) : '', () => run(kind, { amount: cents() }));
  }
  if (kind === 'advance' || kind === 'settle') return run(kind);
}
document.addEventListener('click', e => {
  const target = e.target.closest('[data-do]');
  if (target) handle(target.dataset.do);
  if (e.target === modal) modal.close();
});
sheet.addEventListener('change', e => { if (e.target.matches('.choices select')) choose(Number(e.target.value)); });
sheet.addEventListener('submit', e => { e.preventDefault(); if (!busy) submit?.(); });
run('open');
