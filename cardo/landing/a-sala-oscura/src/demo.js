// The HTML includes a static example of a one-month plan.
const MONTHS = ['December 2026', 'January 2027', 'February 2027', 'March 2027', 'April 2027', 'May 2027', 'June 2027', 'July 2027', 'August 2027', 'September 2027', 'October 2027', 'November 2027', 'December 2027'];
const SHORT = ['Dec', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LAST = MONTHS.length - 1;
const CUSTOM_MIN = 3;
const CUSTOM_MAX = 12;
const START_BALANCE = 280;       // $300 after the first $20 charge.

const MAIN = { name: 'Writing plan', amt: 20, logo: 'gpt' };
const SUNO = { name: 'Music plan', amt: 10, logo: 'suno' };
const CAFE = { name: 'Coffee', amt: 4, logo: 'cafe' };
const LOGO = {
  gpt: '<i class="logo l-gpt"><span aria-hidden="true">W</span></i>',
  suno: '<i class="logo l-suno"><span aria-hidden="true">M</span></i>',
  cafe: '<i class="logo l-cafe"><svg viewBox="0 0 256 256" aria-hidden="true"><use href="#logo-cafe"/></svg></i>',
};

const money = (n, cents = true) => {
  const d = cents ? 2 : 0;
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
};
const monthsWord = (n) => (n === 1 ? 'month' : 'months');

// A plan includes the first paid month. Zero means no end date.
const renewalsOf = (plan) => (plan === 0 ? Infinity : plan - 1);
const planName = (plan) => (plan === 0 ? 'No end date' : `${plan} ${monthsWord(plan)}`);
function chosenText(plan) {
  if (plan === 0) return 'Renewals are allowed with no end date.';
  if (plan === 1) return 'The next Writing plan charge will be declined.';
  const more = plan - 1;
  return `You allowed ${more} more ${monthsWord(more)} if the balance covers it.`;
}

export function initDemo(root) {
  const $ = (s) => root.querySelector(s);
  const sheet = $('[data-sheet]');
  const msg = $('[data-msg]');
  const ruleState = $('[data-rule-state]');
  const advance = $('[data-advance]');
  const reset = $('[data-reset]');
  const balanceEl = $('[data-balance]');
  const planNameEl = $('[data-plan-name]');
  const note = $('[data-lg-note]');
  const monthTitle = $('[data-lg-month]');
  const slots = $('[data-slots]');
  const count = $('[data-count]');
  const months = $('[data-months]');
  const customVal = $('[data-custom-val]');
  const customUnit = $('[data-custom-unit]');
  let s;
  let confirmTimer;
  let custom = 3;
  let ruleOk = true;

  function fresh() {
    s = { plan: null, month: 0, blocked: 0, balance: START_BALANCE, history: [[{ ...MAIN, kind: 'paid', why: 'first' }]] };
  }

  function view(step) {
    sheet.classList.toggle('is-done', step === 'done');
    sheet.classList.toggle('is-custom', step === 'custom');
  }

  function choose(plan) {
    s.plan = plan;
    view('done');
    ruleOk = false;
    clearTimeout(confirmTimer);
    confirmTimer = setTimeout(() => { ruleOk = true; paintRule(); }, 1200);
    advance.disabled = false;
    render(true);
    advance.focus({ preventScroll: true });
  }

  function step() {
    if (s.plan === null || s.month >= LAST) return;
    s.month += 1;
    const rows = [];
    function pay(service, terms) {
      if (s.balance < service.amt) {
        rows.push({ ...service, kind: 'blocked', why: 'funds' });
        return;
      }
      s.balance -= service.amt;
      rows.push({ ...service, kind: 'ok', ...terms });
    }
    if (s.month <= renewalsOf(s.plan)) {
      pay(MAIN, { why: s.plan === 0 ? 'nolimit' : 'count', n: s.month + 1, of: s.plan });
    } else {
      s.blocked += 1;
      rows.push({ ...MAIN, kind: 'blocked', why: s.blocked === 1 ? 'ended' : 'retry' });
    }
    pay(SUNO, { why: 'nolimit' });
    pay(CAFE, { why: 'buy' });
    s.history.push(rows);
    render(false);
  }

  const why = (r) => ({
    first: 'First charge.',
    nolimit: 'No end date.',
    funds: 'Insufficient funds.',
    count: `Month ${r.n} of ${r.of}.`,
    ended: 'Your plan ended.',
    retry: 'Retried. Declined again.',
    buy: 'Regular purchase.',
  })[r.why];

  const ICO = {
    ok: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>',
    no: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>',
    dot: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="2.2"/></svg>',
  };
  // Show actual outcomes for past months and permission status for future months.
  function monthState(m) {
    if (m <= s.month) return s.history[m][0].kind === 'blocked' ? 'is-blocked' : 'is-paid';
    if (s.plan === null) return 'is-unknown';
    return m <= renewalsOf(s.plan) ? 'is-will-pay' : 'is-will-block';
  }
  const stateText = (st) => ({
    'is-paid': 'paid', 'is-blocked': 'declined', 'is-will-pay': 'allowed',
    'is-will-block': 'outside the plan', 'is-unknown': 'no plan yet',
  })[st];

  function countText() {
    if (s.plan === null) return 'First month paid.';
    if (s.plan === 0) return 'No end date.';
    if (s.blocked) return 'Plan ended.';
    const left = renewalsOf(s.plan) - s.month;
    if (left === 0) return 'No months left.';
    return `${left} ${monthsWord(left)} left.`;
  }
  function noteText() {
    if (s.plan === null) return 'Your choice applies to future charges.';
    if (s.plan === 0) return 'Each payment requires available funds.';
    if (s.blocked) return 'Other merchants keep their permissions.';
    return renewalsOf(s.plan) === s.month
      ? 'The next charge falls outside the plan.'
      : 'The balance must cover the renewal.';
  }

  function paintRule() {
    ruleState.textContent = ruleOk ? 'Permission active in the demo.' : 'Activating the permission…';
    ruleState.classList.toggle('is-ok', ruleOk);
  }

  function paintCustom() {
    customVal.textContent = custom;
    customUnit.textContent = monthsWord(custom);
    $('[data-custom-minus]').disabled = custom <= CUSTOM_MIN;
    $('[data-custom-plus]').disabled = custom >= CUSTOM_MAX;
  }

  function render(chosen) {
    balanceEl.textContent = money(s.balance);
    const last = s.history[s.history.length - 1][0];

    if (s.plan !== null) {
      msg.textContent = s.month === 0
        ? chosenText(s.plan)
        : `${MONTHS[s.month].split(' ')[0]}: Writing plan ${last.kind === 'blocked' ? 'declined' : 'paid'}. ${why(last)}`;
    }
    paintRule();
    const end = s.month >= LAST;
    advance.disabled = s.plan === null || end;
    advance.textContent = end ? 'End of demo' : 'Next month';
    paintCustom();

    planNameEl.textContent = s.plan === null ? 'No plan' : planName(s.plan);
    planNameEl.classList.toggle('is-empty', s.plan === null);
    count.textContent = countText();
    note.textContent = noteText();
    const start = Math.max(0, Math.min(s.month - 2, LAST - 5));
    let strip = '';
    for (let m = start; m < start + 6; m++) {
      const st = monthState(m);
      const ico = st === 'is-paid' || st === 'is-will-pay' ? ICO.ok : st === 'is-unknown' ? ICO.dot : ICO.no;
      const pop = !chosen && m === s.month ? ' is-pop' : '';
      strip += `<li class="lg-m ${st}${m === s.month ? ' is-now' : ''}${pop}" aria-label="${MONTHS[m]}: ${stateText(st)}"><span class="lg-ico">${ico}</span><span class="lg-mn">${SHORT[m]}</span></li>`;
    }
    slots.innerHTML = strip;

    monthTitle.textContent = MONTHS[s.month];
    const reason = (r) => why(r).replace(/\.$/, '');
    months.innerHTML = s.history[s.month].map(r => `
      <li class="lg-row${!chosen && s.month > 0 ? ' is-new' : ''}">
        ${LOGO[r.logo]}<span class="lg-rn">${r.name}<small>${reason(r)}</small></span>
        <span class="lg-ra">${money(r.amt, false)}</span>
        <span class="lg-pill ${r.kind === 'blocked' ? 'is-blocked' : 'is-paid'}">${r.kind === 'blocked' ? 'Declined' : 'Paid'}</span>
      </li>`).join('');
    Array.from(months.children).forEach((row, i) => row.style.setProperty('--i', i));
  }

  function backToStart() {
    fresh();
    clearTimeout(confirmTimer);
    ruleOk = true;
    view('ask');
    render(true);
  }

  function bump(d) {
    const next = Math.min(CUSTOM_MAX, Math.max(CUSTOM_MIN, custom + d));
    if (next === custom) return;
    custom = next;
    paintCustom();
    customVal.classList.remove('is-up', 'is-down');
    void customVal.offsetWidth;                       // Restart the number animation.
    customVal.classList.add(d > 0 ? 'is-up' : 'is-down');
  }

  root.querySelectorAll('[data-plan]').forEach((b) => b.addEventListener('click', () => choose(Number(b.dataset.plan))));
  $('[data-custom-open]').addEventListener('click', () => { view('custom'); $('[data-custom-plus]').focus({ preventScroll: true }); });
  $('[data-custom-back]').addEventListener('click', () => { view('ask'); $('[data-custom-open]').focus({ preventScroll: true }); });
  $('[data-custom-minus]').addEventListener('click', () => bump(-1));
  $('[data-custom-plus]').addEventListener('click', () => bump(1));
  $('[data-custom-ok]').addEventListener('click', () => choose(custom));
  advance.addEventListener('click', step);
  reset.addEventListener('click', () => {
    backToStart();
    root.querySelector('[data-plan="2"]').focus({ preventScroll: true });
  });
  backToStart();
}
