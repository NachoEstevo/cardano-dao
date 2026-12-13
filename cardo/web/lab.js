import { createCardo } from '/kado-sdk.js';

const sdk = createCardo();
const $ = id => document.getElementById(id);
const ada = lovelace => (lovelace / 1e6).toLocaleString('en-US', { maximumFractionDigits: 6 });
const short = hash => hash.slice(0, 7) + '…' + hash.slice(-6);
const key = 'kado.lab.session';
const statuses = {
  available: 'Active', future: 'Upcoming', paid: 'Paid', cancelled: 'Canceled · funds returned',
  expired: 'Expired · funds available to reclaim', refunded: 'Reclaimed', locked: 'Price mismatch'
};
const events = {
  published: 'The merchant published its price', funded: 'You reserved two renewals with one signature',
  cancelled: 'You reclaimed the second reserve', paid: 'The merchant collected one renewal payment',
  'price-proposed': 'The merchant proposed a new price', 'price-raised': 'The new price took effect',
  advanced: 'The emulator clock advanced', refunded: 'You reclaimed an expired reserve',
  rejected: 'The contract rejected the payment', closed: 'The merchant closed its offer'
};
const proofLabels = {
  publish: 'Price published', fund: 'Two 3 tADA reserves funded with one signature',
  cancel: 'The account holder reclaimed the second reserve', collect: 'The merchant collected the first reserve',
  close: 'Offer closed and token burned'
};
const labels = {
  fund: 'Sign and reserve 6 ADA', cancel: 'Cancel the second renewal',
  collect: 'Collect 3 ADA', raise: 'Raise the price by 1 lovelace', redirect: 'Try a different recipient',
  advance: 'Advance to the next cycle →', refund: 'Reclaim 3 ADA', close: 'Close the offer in Yaci',
  confirm: 'Check the same transaction'
};
let model;
let busy = false;
let checking = false;
const proofView = () => location.hash === '#preprod';

function el(tag, text, css) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (css) node.className = css;
  return node;
}

async function requestProof() {
  const response = await fetch('/api/lab/proof', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    signal: AbortSignal.timeout(25_000)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function row(title, note, end) {
  const li = el('li', null, 'row');
  const detail = el('div', title);
  if (note) detail.append(el('small', note));
  li.append(detail, end);
  return li;
}

function guide({ stage, actions, cycles, events: log }) {
  const has = name => actions.includes(name);
  if (has('confirm')) return ['Yaci', 'Confirmation pending',
    'Waiting to confirm ' + short(model.pendingHash) + '. Check its status before signing or sending another payment.', 'confirm'];
  if (stage === 'ready') return ['Your permission', 'Two renewals, one signature',
    'Reserve 3 ADA per cycle. Then cancel the next renewal and see what the merchant can collect.', 'fund'];
  if (has('close')) return ['Merchant', 'Close the offer', 'Both reserves have been spent. Burn the pricing token to finish the local network demo.', 'close'];
  if (stage === 'finished') return ['Demo complete', 'Both reserves are closed',
    'Review the activity or verify the separate run on the Cardano public test network.', 'proof'];
  if (has('refund')) return ['Your balance', 'Reclaim the expired reserve',
    'The merchant missed the deadline. Sign with the test account to reclaim those funds.', 'refund'];
  if (cycles.some(c => c.status === 'locked')) {
    const declined = log.at(-1)?.kind === 'rejected';
    return declined
      ? ['Payment rejected', 'Your funds remain reserved', 'Advance to the deadline to reclaim the funds.', 'advance']
      : ['Price change', 'The price has changed', 'Try collecting at the original price. The contract checks the current offer against the terms you signed.', 'collect'];
  }
  if (has('cancel') && has('collect')) return ['Your permission', 'Cancel the second renewal',
    'Reclaim 3 ADA now. Then check whether the merchant can still collect the first renewal.', 'cancel'];
  if (has('collect')) return ['Merchant view', 'Try collecting the current renewal',
    'The merchant can collect the agreed amount with its own signature. You can also try paying a different address.', 'collect'];
  if (!has('advance')) return ['Next cycle', 'One renewal remains',
    'Cancel before the next five-minute cycle starts, or wait and refresh to keep the renewal.', 'cancel'];
  return ['Next cycle', 'One renewal remains',
    'Before the next payment, you can advance the clock, cancel the reserve, or change the price.', 'advance'];
}

function render() {
  const { stage, cycles, price, offerPrice, actions, events: log } = model;
  const ready = stage === 'ready';
  $('network').textContent = model.yaci ? 'Yaci · Local network' : 'Local emulator';
  $('funds').textContent = model.yaci ? 'Test ADA · Five-minute cycles' : 'Simulated funds · Cardano';
  const total = (...states) => cycles.reduce((sum, c) => sum + (states.includes(c.status) ? c.amount : 0), 0);
  $('balance-label').textContent = ready ? 'Total to reserve' : 'Reserved balance';
  $('balance').textContent = ada(total('available', 'future', 'locked', 'expired'));
  $('cycles').replaceChildren(...cycles.map(c => {
    const item = el('div', null, 'cycle');
    const text = el('div', 'Renewal ' + c.index);
    text.append(el('small', ready ? 'Ready to reserve' : statuses[c.status],
      ['paid', 'cancelled', 'refunded'].includes(c.status) ? 'good' : ''));
    item.append(el('span', '0' + c.index, 'number'), text, el('span', ada(c.amount) + ' ADA'));
    return item;
  }));
  const [role, title, hint, primary] = guide(model);
  $('eyebrow').textContent = role;
  $('heading').textContent = title;
  $('hint').textContent = hint;
  const terms = ready ? [['Price per cycle', ada(price) + ' ADA'], ['Signature', 'Local test account']]
    : [['Paid to the merchant', ada(total('paid')) + ' ADA'], ['Returned to your account', ada(total('cancelled', 'refunded')) + ' ADA']];
  if (offerPrice !== price) terms.push(['New price', ada(offerPrice) + ' ADA']);
  $('terms').replaceChildren(...terms.map(([name, value]) => {
    const pair = el('div');
    pair.append(el('dt', name), el('dd', value));
    return pair;
  }));
  const button = name => {
    let caption = labels[name];
    if (name === 'proof') caption = 'Verify on Preprod ↗';
    if (name === 'advance' && !cycles.some(c => c.status === 'future')) caption = 'Advance to expiry →';
    if (name === 'collect' && cycles.some(c => c.status === 'locked')) caption = 'Try collecting payment';
    const b = el('button', caption, name === primary ? 'primary' : '');
    b.dataset.action = name;
    return b;
  };
  const main = el('div', null, 'group');
  main.append(button(primary));
  $('actions').replaceChildren(main);
  for (const [group, names] of [['Account holder', ['cancel', 'refund']], ['Merchant', ['collect', 'raise', 'redirect']], ['Local clock', ['advance']]]) {
    const extra = names.filter(n => n !== primary && actions.includes(n));
    if (!extra.length) continue;
    const container = el('div', null, 'group');
    container.append(el('span', group, 'role'), ...extra.map(button));
    $('actions').append(container);
  }
  const last = log.at(-1);
  $('result').className = last?.kind === 'rejected' ? 'error' : '';
  $('result').textContent = last && !model.pendingHash ? (last.reason ? 'Rejected. ' + last.reason : events[last.kind]) : '';
  $('events').replaceChildren(...log.slice().reverse().map(event => {
    const end = event.hash ? el('code', short(event.hash), 'hash') : el('span', event.reason ? 'Rejected' : 'Local', event.reason ? 'negative' : '');
    if (event.hash) end.title = event.hash;
    return row(events[event.kind], event.block ? 'Block ' + event.block + ' · Yaci' : event.reason, end);
  }));
  $('workspace').hidden = false;
  $('history').hidden = !log.length;
  $('reset').hidden = ready && !model.pendingHash;
}

function notice(text, error = false) {
  $('notice').textContent = text;
  $('notice').className = error ? 'error' : '';
  $('retry').hidden = !error;
}

async function act(action) {
  if (busy) return;
  busy = true;
  const id = sessionStorage.getItem(key);
  for (const b of $('demo').querySelectorAll('button')) b.disabled = true;
  if (!proofView()) notice(action === 'open' ? 'Loading the demo…' : 'Evaluating the contract…');
  if (model?.yaci && action !== 'open') $('result').textContent = 'Waiting for Yaci confirmation…';
  try {
    model = action === 'open' ? await (id ? sdk.resume(id) : sdk.start()) : await sdk.act(action);
    sessionStorage.setItem(key, model.id);
    render();
    if (!proofView()) notice('');
  } catch (error) {
    if (error.status === 410) sessionStorage.removeItem(key);
    $('result').textContent = '';
    $('workspace').hidden = true;
    $('reset').hidden = true;
    $('history').hidden = true;
    if (!proofView()) notice(error.message || 'Unable to reach the emulator.', true);
  } finally {
    busy = false;
    for (const b of $('demo').querySelectorAll('button')) b.disabled = false;
  }
}

function showProof(steps, verified) {
  const list = el('ol');
  for (const s of steps) {
    const link = el('a', short(s.hash) + ' ↗');
    link.href = 'https://preprod.cexplorer.io/tx/' + s.hash;
    link.target = '_blank';
    link.rel = 'noreferrer';
    link.title = s.hash;
    const note = verified ? 'Block ' + s.block + ' · Signed by ' + ({ titular: 'the account holder', comercio: 'the merchant' }[s.signer] ?? s.signer) + ' · Fee ' + ada(s.fee) + ' tADA' : '';
    list.append(row(proofLabels[s.step], note, link));
  }
  const title = verified ? '5 transactions verified' : 'Unverified references';
  $('proof-data').replaceChildren(el('h2', title, verified ? 'positive' : ''), list);
  if (verified) $('proof-data').append(el('p', 'Last verified · ' + new Date().toLocaleString('en-US'), 'timestamp'));
}

async function verify() {
  if (checking) return;
  checking = true;
  $('verify').disabled = true;
  notice('Checking Koios and verifying signatures…');
  try {
    if (!$('proof-data').childElementCount) {
      const refs = await (await fetch('/proof.json')).json();
      showProof(Object.keys(proofLabels).map(step => ({ step, hash: refs[step] })), false);
    }
    const { steps } = await requestProof();
    showProof(steps, true);
    if (proofView()) notice('');
  } catch {
    if (proofView()) notice('Unable to verify all five transactions on Preprod. Check your connection and try again.', true);
  } finally {
    $('verify').disabled = false;
    checking = false;
  }
}

function route() {
  const proof = proofView();
  $('proof').hidden = !proof;
  $('demo').hidden = proof;
  $(proof ? 'proof-link' : 'demo-link').setAttribute('aria-current', 'page');
  $(proof ? 'demo-link' : 'proof-link').removeAttribute('aria-current');
  notice('');
  if (proof) verify();
  else act('open');
}
$('actions').onclick = event => {
  const name = event.target.dataset.action;
  if (name === 'proof') location.hash = 'preprod';
  else if (name) act(name);
};
$('reset').onclick = () => act('reset');
$('retry').onclick = route;
$('verify').onclick = verify;
window.addEventListener('hashchange', route);
route();
