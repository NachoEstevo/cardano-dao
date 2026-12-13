const $ = id => document.getElementById(id);
const storageKey = 'kado.card-demo.session';
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0 });
const money = cents => usd.format(cents / 100);
const actionButton = name => document.querySelector(`button[data-action="${name}"]`);
const stageNames = {
  purchase: ["Editor's first payment", 'The first month counts once the payment settles.'],
  choose: ['Choose how long to keep Editor', 'The first month is paid. Each renewal can charge up to $20.'],
  renewals: ['Try the renewals', 'Editor and Music share a card. Music already has a $10 monthly permission.']
};
const reasons = {
  INSUFFICIENT_FUNDS: 'Insufficient funds', PRICE_LIMIT: 'Above your price limit',
  CYCLE_RESERVED: 'A payment is already pending', CYCLE_PAID: 'This renewal is already paid',
  EXPIRED: 'Your permission has expired', CYCLE_USED: 'This renewal was already authorized',
  REVOKED: 'You stopped future Editor charges'
};
const merchantNames = { editor: 'Editor', musica: 'Music', music: 'Music', raise: 'Editor' };
let model;
let busy = false;
let failed;

function element(tag, text, css) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (css) node.className = css;
  return node;
}

function describe(item) {
  switch (item.action) {
    case 'purchase': return ["Editor's first payment", 'Settled · Counts as the first month'];
    case 'permit': {
      const duration = item.totalMonths === null ? 'No end date' : item.totalMonths === 1
        ? 'This month only' : '3 months total';
      return ['Editor permission', `${duration} · No hold`];
    }
    case 'spend': return ['Purchase on the same card', item.applied ? 'Debited from your balance' : 'Insufficient funds'];
    case 'settle': return [`${merchantNames[item.merchantId]} charge`, `Settled · Month ${item.month}`];
    case 'topup': return ['Test funds added', 'Available to spend'];
    case 'advance': return [`Advanced to month ${item.month}`, 'Simulated clock'];
    case 'stop': return ['Future Editor charges stopped', 'Pending charges can still settle'];
    default: return [`${merchantNames[item.action]} renewal · Month ${item.month}`, item.approved
      ? 'Approved · Awaiting settlement' : reasons[item.reason] ?? item.reason];
  }
}

function amountFor(item) {
  if (!item.amountCents && !item.debitedCents) return '';
  return money(item.amountCents ?? item.debitedCents);
}

function render() {
  $('demo').hidden = !model;
  $('activity').hidden = !model?.activity.length;
  if (model) {
    const { balances, stage, spent, pending, month, plan, activity } = model;
    const [heading, hint] = stageNames[stage];
    $('step-title').textContent = heading;
    $('step-hint').textContent = hint;
    for (const id of Object.keys(stageNames)) $(id).hidden = id !== stage;
    $('available').textContent = money(balances.availableCents);
    $('held').textContent = money(balances.heldCents);
    $('book').textContent = money(balances.bookCents);
    $('exposure').textContent = money(balances.exposureCents);
    $('exposure-row').hidden = !balances.exposureCents;
    $('cycle-label').textContent = `Month ${month}${plan?.status === 'REVOKED' ? ' · Editor stopped' : ''}`;
    actionButton('spend').hidden = spent;
    const ended = plan?.totalMonths != null && month > plan.totalMonths;
    const status = plan?.status === 'REVOKED' ? 'Charges stopped' : ended ? 'Permission expired'
      : plan?.totalMonths == null ? 'No end date' : `Through month ${plan.totalMonths}`;
    $('permission').hidden = !plan;
    if (plan) $('permission').textContent = `Editor · ${status} · ${money(plan.capCents)} monthly limit`;
    actionButton('stop').hidden = ended || plan?.status === 'REVOKED';
    $('pending').hidden = !pending.length;
    $('pending').replaceChildren(...pending.map(item => {
      const button = element('button', `Settle ${merchantNames[item.merchantId]} · Month ${item.cycle} · ${money(item.amountCents)}`);
      button.type = 'button';
      button.dataset.action = 'settle';
      button.dataset.authorizationId = item.authorizationId;
      return button;
    }));
    $('events').replaceChildren(...activity.slice().reverse().map(item => {
      const [title, detail] = describe(item);
      const line = element('li', '');
      const words = element('div', '');
      words.append(element('strong', title), element('span', detail, item.approved === false ? 'declined' : ''));
      line.append(words, element('span', amountFor(item), 'line-amount'));
      return line;
    }));
  }
  $('retry').hidden = !failed;
  for (const control of document.querySelectorAll('main button, main input'))
    control.disabled = busy || (Boolean(failed) && control !== $('retry') && control !== $('restart'));
}

function savedSession() {
  try { return sessionStorage.getItem(storageKey); }
  catch { return null; }
}

function remember(id) {
  try {
    if (id) sessionStorage.setItem(storageKey, id);
    else sessionStorage.removeItem(storageKey);
  } catch { /* The demo still works until the page reloads. */ }
}

function announce(message, error = false) {
  $('notice').textContent = message;
  $('notice').classList.toggle('declined', error);
}

async function send(input) {
  if (busy) return;
  const previous = model?.stage;
  busy = true;
  failed = undefined;
  announce(input.action === 'open' ? 'Opening your test account…' : 'Checking your balance and permission…');
  render();
  try {
    const response = await fetch('/api/card-demo', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
      signal: AbortSignal.timeout(10_000)
    });
    const data = await response.json();
    if (response.status === 410) {
      remember(null);
      model = undefined;
      failed = { action: 'open' };
      announce(data.error, true);
      return;
    }
    if (!response.ok) {
      failed = response.status >= 500 ? input : { action: 'open', id: model?.id ?? savedSession() };
      announce(data.error ?? 'Unable to update the demo.', true);
      return;
    }
    model = data;
    remember(data.id);
    const last = data.activity.at(-1);
    announce('');
    $('decision').textContent = last ? describe(last).join('. ') + '.' : '';
    $('decision').classList.toggle('declined', last?.approved === false || last?.applied === false);
  } catch {
    failed = input;
    announce('The demo did not respond. Retry the same action.', true);
  } finally {
    busy = false;
    render();
    if (previous && model && previous !== model.stage) $('step-title').focus({ preventScroll: true });
  }
}

function act(action, fields) {
  if (model) send({ action, id: model.id, operation: crypto.randomUUID(), month: model.month, ...fields });
}

$('control').addEventListener('click', event => {
  const button = event.target.closest('button[data-action]');
  if (button) act(button.dataset.action, { authorizationId: button.dataset.authorizationId });
});
$('choose').addEventListener('submit', event => {
  event.preventDefault();
  const value = new FormData(event.target).get('duration');
  act('permit', { totalMonths: value === 'unlimited' ? null : Number(value) });
});
$('restart').addEventListener('click', () => send({ action: 'open' }));
$('retry').addEventListener('click', () => { if (failed) send(failed); });
send({ action: 'open', id: savedSession() });
