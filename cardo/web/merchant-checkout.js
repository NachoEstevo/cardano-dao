import { createCardo } from '/kado-sdk.js';

const $ = id => document.getElementById(id);
const sdk = createCardo();
const sessionKey = 'kado.lab.session';
const amount = lovelace => (lovelace / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 6 });
const ada = lovelace => `${amount(lovelace)} ADA`;
const short = hash => `${hash.slice(0, 8)}…${hash.slice(-6)}`;

const statuses = {
  available: 'Active', future: 'Upcoming', paid: 'Collected', cancelled: 'Canceled and funds returned',
  locked: 'Price mismatch', expired: 'Expired', refunded: 'Returned'
};
const events = {
  published: 'The merchant published its price', funded: 'The account holder reserved two cycles with one signature',
  cancelled: 'The account holder reclaimed the upcoming reserve', paid: 'The merchant collected the current cycle payment',
  rejected: 'The contract rejected the payment', closed: 'The merchant closed the offer and burned the NFT',
  'price-proposed': 'The merchant proposed a new price', 'price-raised': 'The new price took effect',
  advanced: 'The emulator clock advanced', refunded: 'The account holder reclaimed an expired reserve'
};

let state;
let role = 'owner';
let busy = false;
let error = '';

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(action, label, primary = false) {
  const node = element('button', label, primary ? 'button primary' : 'button');
  node.type = 'button';
  node.dataset.action = action;
  node.disabled = busy || Boolean(error);
  return node;
}

function preferredRole({ actions }) {
  return actions.some(action => ['fund', 'cancel', 'refund'].includes(action)) ? 'owner' : 'merchant';
}

function renderControls(state) {
  const { stage, actions, cycles, price, pendingHash } = state;
  const has = action => actions.includes(action);
  const main = [];
  const extras = [];
  let title;
  let hint;

  if (has('confirm')) {
    title = 'Confirmation pending';
    hint = `Waiting for ${short(pendingHash)} to appear on-chain. Check the same transaction for updates.`;
    main.push(button('confirm', 'Check transaction', true));
  } else if (stage === 'ready') {
    title = 'One signature for both reserves';
    hint = 'The account holder reserves 3 ADA per renewal from their test account.';
    main.push(button('fund', `Sign and reserve ${ada(price * cycles.length)}`, true));
  } else if (stage === 'finished') {
    title = has('close') ? 'Close the merchant offer' : 'Demo complete';
    hint = has('close') ? 'The merchant can burn the pricing NFT on Yaci.' : 'See the transactions and results in Activity.';
    if (has('close')) main.push(button('close', 'Close the offer', true));
  } else if (role === 'owner') {
    title = 'Manage your reserves';
    hint = has('cancel') ? 'Reclaim the next renewal before its cycle starts.'
      : has('refund') ? 'Reclaim the funds from an expired cycle.'
        : 'Switch to the merchant view to try collecting the current renewal.';
    if (has('cancel')) main.push(button('cancel', 'Cancel the next renewal', true));
    if (has('refund')) main.push(button('refund', `Reclaim ${ada(price)}`, !main.length));
  } else {
    const locked = cycles.some(cycle => cycle.status === 'locked');
    title = 'Merchant payment';
    hint = locked ? 'The current price differs from the authorized amount. Try collecting it to see how the contract responds.'
      : has('collect') ? 'Collect the authorized amount for the current cycle.'
        : 'You can collect payment when a renewal starts.';
    if (has('collect')) main.push(button('collect', locked ? 'Try collecting at a different price' : `Collect ${ada(price)}`, true));
    if (has('redirect')) main.push(button('redirect', 'Try paying a different address'));
    if (has('raise')) extras.push(button('raise', 'Raise the price by 1 lovelace'));
    if (has('advance')) extras.push(button('advance', 'Advance the emulator clock'));
  }

  $('roles').hidden = stage !== 'funded' || Boolean(pendingHash);
  for (const node of $('roles').querySelectorAll('button')) {
    node.disabled = busy || Boolean(error);
    node.setAttribute('aria-pressed', String(node.dataset.role === role));
  }
  $('operation-title').textContent = title;
  $('operation-hint').textContent = hint;
  $('actions').replaceChildren(...main);
  $('extra-actions').replaceChildren(...extras);
  $('extras').hidden = !extras.length;
}

function renderOrder() {
  const { stage, cycles, offerPrice, yaci, events: log, actions } = state;
  const ready = stage === 'ready';
  $('network').textContent = yaci ? 'Yaci · Local network' : 'Local emulator';
  $('merchant-price').hidden = false;
  $('price').textContent = amount(offerPrice);
  $('order').hidden = false;
  $('operation').hidden = false;
  $('refresh').hidden = !yaci || ready || Boolean(state.pendingHash) || Boolean(error);
  $('refresh').disabled = busy;
  $('cycles').replaceChildren(...cycles.map(cycle => {
    const row = element('li');
    const status = element('span', ready ? 'Ready to reserve' : statuses[cycle.status], 'cycle-status');
    if (['paid', 'cancelled', 'refunded'].includes(cycle.status)) status.dataset.tone = 'good';
    if (['locked', 'expired'].includes(cycle.status)) status.dataset.tone = 'warn';
    row.append(element('span', `Renewal ${cycle.index}`), status, element('span', ada(cycle.amount), 'cycle-amount'));
    return row;
  }));

  const sum = (...statuses) => cycles.reduce((total, cycle) => total + (statuses.includes(cycle.status) ? cycle.amount : 0), 0);
  const reserved = sum('available', 'future', 'locked', 'expired');
  const totals = ready ? [['Total to reserve', reserved]]
    : [['Reserved', reserved], ['Collected', sum('paid')], ['Returned to the account holder', sum('cancelled', 'refunded')]];
  $('totals').replaceChildren(...totals.map(([title, value]) => {
    const entry = element('div');
    entry.append(element('dt', title), element('dd', ada(value)));
    return entry;
  }));

  renderControls(state);
  const last = log.at(-1);
  $('verdict').hidden = last?.kind !== 'rejected' || Boolean(state.pendingHash);
  $('verdict-reason').textContent = last?.reason ?? '';
  $('receipt').hidden = !log.length;
  $('reset').hidden = stage !== 'finished' || actions.includes('close') || Boolean(state.pendingHash) || Boolean(error);
  $('reset').disabled = busy;
  $('events').replaceChildren(...log.slice().reverse().map(event => {
    const row = element('li');
    const info = element('div', events[event.kind]);
    const note = event.reason ?? (event.block ? `Block ${event.block} · Yaci` : event.hash ? 'Emulator' : '');
    if (note) info.append(element('small', note));
    row.append(info);
    if (event.hash) {
      const transaction = element('details');
      transaction.append(element('summary', short(event.hash)), element('code', event.hash));
      row.append(transaction);
    }
    return row;
  }));
}

function render() {
  $('notice').classList.toggle('error', Boolean(error));
  $('retry').hidden = !error;
  $('retry').disabled = busy;
  if (!state) {
    for (const id of ['merchant-price', 'order', 'operation', 'verdict', 'receipt', 'refresh']) $(id).hidden = true;
    return;
  }
  renderOrder();
}

async function act(action) {
  if (busy) return;
  busy = true;
  error = '';
  const id = sessionStorage.getItem(sessionKey);
  const load = action === 'open';
  $('announcement').textContent = '';
  $('notice').textContent = load ? 'Checking the demo session…'
    : state.yaci ? 'Processing on Yaci…' : 'Evaluating the contract…';
  render();
  try {
    const result = load ? await (id ? sdk.resume(id) : sdk.start()) : await sdk.act(action);
    state = result;
    sessionStorage.setItem(sessionKey, result.id);
    if (load || action === 'reset' || action === 'cancel' || action === 'collect' || action === 'refund') role = preferredRole(result);
    $('notice').textContent = '';
    const last = result.events.at(-1);
    if (!load && last && !result.pendingHash) $('announcement').textContent = [events[last.kind], last.reason].filter(Boolean).join('. ');
  } catch (cause) {
    if (cause.status === 410) {
      state = undefined;
      sessionStorage.removeItem(sessionKey);
    }
    error = cause.message || 'Unable to check session status.';
    $('notice').textContent = error;
    $('retry').textContent = sessionStorage.getItem(sessionKey) ? 'Check status' : 'Start demo';
  } finally {
    busy = false;
    render();
    if (error) $('retry').focus();
    else if (!load) $('operation-title').focus({ preventScroll: true });
  }
}

$('roles').addEventListener('click', event => {
  const choice = event.target.closest('button[data-role]');
  if (!choice || busy || error) return;
  role = choice.dataset.role;
  renderControls(state);
});

$('operation').addEventListener('click', event => {
  const action = event.target.closest('button[data-action]')?.dataset.action;
  if (action && !error && state.actions.includes(action)) act(action);
});

$('refresh').addEventListener('click', () => act('open'));
$('retry').addEventListener('click', () => act('open'));
$('reset').addEventListener('click', () => act('reset'));
act('open');
