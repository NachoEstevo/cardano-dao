import { chatgpt, icon, mark, wordmark } from './icons.js';
import { checkNetwork, enableWallet } from './wallet.js';

const $ = id => document.getElementById(id);
const isHex = value => typeof value === 'string' && /^(?:[a-f0-9]{2})+$/i.test(value);
const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const short = value => value.slice(0, 8) + '…' + value.slice(-6);
const timestamp = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const ada = value => (value / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 6 });
const offerNames = { missing: 'Unpublished', pending: 'Waiting for confirmation', expired: 'Offer publication expired', ready: 'Published' };
const cycleNames = { available: 'Active', future: 'Upcoming', expired: 'Expired', spent: 'Output spent' };
const spendNames = { collect: 'Collected', reclaim: 'Reclaimed' };
const storageKey = addressHex => 'kado.lace.preprod:' + addressHex;

$('brand').innerHTML = wordmark;
$('refresh').innerHTML = icon('reset');
const examples = { chatgpt, spotify: mark('spotify') };
let example = 'chatgpt';
for (const [id, logo] of Object.entries(examples)) {
  $(id).insertAdjacentHTML('afterbegin', logo);
  $(id).addEventListener('click', () => {
    if (funding || readOnly || busy) return;
    example = id;
    renderExample();
  });
}

function renderExample() {
  $('examples').hidden = !!funding || readOnly;
  for (const id of Object.keys(examples)) $(id).setAttribute('aria-pressed', String(id === example));
  $('service').textContent = readOnly ? 'Receipt' : funding ? 'Cardo test merchant' : $(example).textContent;
  if (!funding && !readOnly) $('service').insertAdjacentHTML('afterbegin', examples[example]);
}

const pendingSpends = new Map();
let wallet, state, funding, previousFunding, signed;
const receiptId = new URLSearchParams(location.hash.slice(1)).get('recibo');
const readOnly = isHash(receiptId);
if (readOnly) funding = receiptId.toLowerCase();
let busy = false;
let polling = false;

function node(tag, text, css) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (css) el.className = css;
  return el;
}

function explorer(hash) {
  const link = node('a', short(hash) + ' ↗');
  link.href = 'https://preprod.cexplorer.io/tx/' + hash;
  link.title = hash;
  link.target = '_blank';
  link.rel = 'noreferrer';
  return link;
}

function message(text = '', error = false, hash) {
  $('message').textContent = text;
  $('message').classList.toggle('error', error);
  if (isHash(hash)) {
    $('last-ref').replaceChildren('Recent transaction ', explorer(hash));
    $('last-ref').hidden = false;
  }
}

async function request(path, data) {
  const response = await fetch('/api/lace/' + path, {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(path === 'status' ? 30_000 : 90_000), body: JSON.stringify(data)
  });
  if (response.status === 404) throw new Error('Unable to reach the Lace lab.');
  const result = await response.json();
  if (!response.ok || result.error) throw new Error(result.error || 'Unable to reach Cardano Preprod.');
  return result;
}

function action(label, handler) {
  const button = node('button', label);
  button.type = 'button';
  button.disabled = busy;
  button.addEventListener('click', handler);
  return button;
}

function renderCycles() {
  const receipt = state?.funding;
  const cycles = receipt?.cycles;
  const expired = receipt?.status === 'expired';
  $('duration').hidden = !!funding;
  const unspent = cycles?.filter(c => c.status !== 'spent');
  const reclaimable = unspent?.length && unspent.every(c => c.status === 'expired' && c.canReclaim && !c.pending && !pendingSpends.has(c.outputIndex));
  $('balance-label').textContent = reclaimable ? 'Reclaimable' : expired ? 'Expired'
    : funding ? (cycles ? 'Reserved' : 'Confirming') : 'To reserve';
  $('balance').textContent = cycles ? ada(cycles.reduce((total, cycle) =>
    total + (cycle.status === 'spent' ? 0 : cycle.amount), 0)) : expired ? '0' : funding ? '—' : '6';
  $('cycles').replaceChildren(...(cycles ?? [{ index: 1 }, { index: 2 }]).map(cycle => {
    const { index, outputIndex, status, start, end, spend, amount = 3_000_000 } = cycle;
    const row = node('div', '', 'cycle');
    const title = node('div', 'Renewal ' + index, 'cycle-title');
    const pending = pendingSpends.get(outputIndex);
    const proven = status === 'spent' && isHash(spend?.hash) && spendNames[spend?.action];
    const label = proven || (pending ? (status === 'spent' ? 'Output spent · verifying transaction' : 'Confirmation pending')
      : cycleNames[status] ?? (expired ? 'Unfunded' : funding ? 'Unconfirmed' : ''));
    const annotation = node('small', label);
    if (proven) annotation.append(' · ', explorer(spend.hash));
    if (label) title.append(annotation);
    if (isHash(pending)) {
      const reference = node('small', 'Submission pending · ');
      reference.append(explorer(pending));
      title.append(reference);
    }
    if (start && end) title.append(node('small', timestamp.formatRange(start, end)));
    const controls = node('div', '', 'cycle-controls');
    controls.append(node('span', ada(amount) + ' tADA'));
    if (wallet && !pending && cycle.canCollect)
      controls.append(action('Collect as merchant', () => run('Submitting the merchant payment…', () => collect(outputIndex))));
    if (wallet && !pending && !signed && cycle.canReclaim) {
      const label = status === 'future' ? 'Cancel and reclaim' : 'Reclaim with Lace';
      controls.append(action(label, () => run('Preparing the reclaim transaction…', () => sign('reclaim', outputIndex))));
    }
    const badge = node('span', '', 'number');
    badge.innerHTML = icon('calendar');
    row.append(badge, title, controls);
    return row;
  }));
}

function hintFor(offer, cycles) {
  if (readOnly) return cycles ? 'Preprod · Cardo test merchant' : state?.funding?.status === 'expired' ? 'Funding expired.' : 'Awaiting confirmation';
  if (!wallet) return '';
  if (funding) {
    if (state?.funding?.status === 'expired') return 'Funding expired before confirmation.';
    if (!cycles?.length) return 'Waiting for confirmation…';
    if (cycles.every(c => c.status === 'spent')) return pendingSpends.size ? 'Verifying payments…' : 'Complete';
    return cycles.some(c => c.canReclaim) ? 'Preprod · Network fee applies' : '';
  }
  if (offer === 'pending') return 'Waiting for offer confirmation…';
  if (!state?.merchantEnabled && offer !== 'ready') return 'Offer unavailable. Refresh to retry.';
  return 'Preprod · Cardo test merchant';
}

function canRestart() {
  const receipt = state?.funding;
  return !!wallet && !!funding && receipt?.hash === funding && (receipt.status === 'expired' ||
    (receipt.status === 'confirmed' && !pendingSpends.size && receipt.cycles?.length === 2 &&
      receipt.cycles.every(c => c.status === 'spent')));
}

function render() {
  const offer = state?.offer;
  renderExample();
  $('hint').textContent = hintFor(offer?.status, state?.funding?.cycles);
  $('wallet-state').textContent = readOnly ? 'Read-only' : !wallet ? 'Disconnected' : wallet.hasMagic
    ? 'Lace · Preprod' : 'Lace · network checked during preparation';
  $('offer-state').textContent = offerNames[offer?.status] ?? 'Awaiting lookup';
  if (isHash(offer?.hash)) $('offer-state').append(' ', explorer(offer.hash));
  $('funding-row').hidden = !funding;
  $('funding-ref').replaceChildren(...(funding ? [explorer(funding)] : []));
  const showPrevious = isHash(previousFunding) && previousFunding !== funding;
  $('previous-row').hidden = !showPrevious;
  $('previous-ref').replaceChildren(...(showPrevious ? [explorer(previousFunding)] : []));
  $('connect').hidden = readOnly || !!wallet;
  $('receipt-link').hidden = !readOnly && (!funding || state?.funding?.status !== 'confirmed');
  if (funding) $('receipt-link').href = readOnly ? '/lace' : '/lace#recibo=' + funding;
  $('receipt-link').textContent = readOnly ? 'Back to Lace' : 'View receipt ↗';
  $('receipt-link').target = readOnly ? '_self' : '_blank';
  $('receipt-link').classList.toggle('secondary', !readOnly);
  $('disconnect').hidden = !wallet;
  const publish = $('publish');
  publish.hidden = !wallet || !state?.merchantEnabled || !offer || offer.status === 'ready' || !!funding;
  publish.textContent = offer?.status === 'pending' ? 'Resend the offer' : 'Publish a 3 tADA offer';
  $('fund').hidden = !wallet || !!funding || offer?.status !== 'ready';
  $('resend').hidden = !wallet || !signed || signed.expiresAt <= Date.now();
  $('restart').hidden = !canRestart();
  $('restore').hidden = !wallet || !!funding;
  for (const button of document.querySelectorAll('button')) button.disabled = busy;
  renderCycles();
}

function applyState(next, transactions) {
  if (state?.offer?.status === 'pending' && next.offer?.status === 'ready')
    message('Offer confirmed on Preprod.', false, next.offer.hash);
  state = next;
  if (state.funding?.status === 'confirmed' && signed?.action === 'fund') {
    message('Both reserves are confirmed on Preprod.', false, funding);
    signed = undefined;
  }
  if (state.funding?.status === 'expired' && signed?.action === 'fund') signed = undefined;
  const cycles = state.funding?.cycles ?? [];
  for (const { outputIndex, pending } of cycles) {
    if (!readOnly && isHash(pending?.hash) && !pendingSpends.has(outputIndex)) recordSpend(outputIndex, pending.hash);
  }
  for (const [outputIndex, hash] of pendingSpends) {
    const cycle = cycles.find(item => item.outputIndex === outputIndex);
    const observed = transactions.find(transaction => transaction?.hash === hash)?.status;
    const confirmed = cycle?.status === 'spent' && (observed === 'confirmed' || cycle.spend?.hash === hash);
    if (!confirmed && observed !== 'expired') continue;
    message(confirmed ? 'Transaction confirmed on Preprod.'
      : 'The transaction expired. Check which actions are available.', false, hash);
    pendingSpends.delete(outputIndex);
    if (signed?.hash === hash) signed = undefined;
    rememberSpends();
  }
  if (signed?.expiresAt <= Date.now()) signed = undefined;
}

async function readStatus(reference) {
  const [transaction, ...others] = pendingSpends.values();
  const body = reference ? { funding: reference } : {};
  const [next, ...related] = await Promise.all([
    request('status', transaction ? { ...body, transaction } : body),
    ...others.map(hash => request('status', { transaction: hash }))
  ]);
  return [next, [next, ...related].map(result => result.transaction)];
}

async function refresh() {
  applyState(...await readStatus(funding));
}

async function poll() {
  if (document.hidden || busy || polling || !wallet) return;
  const { status, cycles } = state?.funding ?? {};
  if (state?.offer?.status !== 'pending' && (!funding || status === 'expired' ||
      (status === 'confirmed' && !pendingSpends.size && cycles?.every(c => c.status === 'spent')))) return;
  const currentWallet = wallet;
  const currentFunding = funding;
  const base = state;
  polling = true;
  try {
    const next = await readStatus(currentFunding);
    if (!busy && wallet === currentWallet && funding === currentFunding && state === base) {
      applyState(...next);
      render();
    }
  } catch { /* Explicit refresh still reports indexer errors. */ }
  finally { polling = false; }
}

async function run(label, callback) {
  if (busy) return;
  busy = true;
  message(label);
  render();
  try {
    await callback();
    if ($('message').textContent === label) message();
  } catch (error) {
    const text = error?.name === 'TimeoutError' ? 'Preprod took too long to respond. Refresh the status.'
      : error?.message || error?.info || 'Unable to complete the Lace transaction.';
    message(text, true);
  } finally {
    busy = false;
    render();
  }
}

async function connect() {
  const lace = window.cardano?.lace;
  if (typeof lace?.enable !== 'function') throw new Error('Open Cardo in a browser with Lace installed and unlocked.');
  const api = await enableWallet(lace);
  const network = await checkNetwork(api);
  const key = await accountKey(api, network.addressHex);
  wallet = { api, ...network, key };
  try {
    const source = await storedKey(api, key, network.addressHex);
    const saved = localStorage.getItem(source);
    previousFunding = localStorage.getItem(source + ':previous');
    if (isHash(saved)) funding = saved;
    if (source !== key) {
      if (funding) localStorage.setItem(key, funding);
      if (isHash(previousFunding)) localStorage.setItem(key + ':previous', previousFunding);
      const spent = localStorage.getItem(source + ':pending:' + funding);
      if (spent) localStorage.setItem(key + ':pending:' + funding, spent);
    }
    restoreSpends();
  } catch { /* The browser may restrict access to local storage. */ }
  await refresh();
}

async function accountKey(api, addressHex) {
  try {
    const rewards = await api.getRewardAddresses?.();
    const reward = rewards?.filter(value => typeof value === 'string' && /^e0[a-f0-9]{56}$/i.test(value)).sort()[0];
    if (reward) return storageKey('stake:' + reward.toLowerCase());
  } catch { /* Legacy connectors can omit or reject this optional read. */ }
  return storageKey(addressHex);
}

async function storedKey(api, key, addressHex) {
  if (localStorage.getItem(key) || localStorage.getItem(key + ':previous')) return key;
  const original = storageKey(addressHex);
  if (localStorage.getItem(original) || localStorage.getItem(original + ':previous')) return original;
  const used = await api.getUsedAddresses?.();
  return used?.filter(isHex).map(address => storageKey(address.toLowerCase()))
    .find(candidate => localStorage.getItem(candidate)) ?? key;
}

async function checkAccount() {
  const network = await checkNetwork(wallet.api);
  if (network.addressHex !== wallet.addressHex && await accountKey(wallet.api, network.addressHex) !== wallet.key)
    throw new Error('Your account changed. Disconnect and reconnect Lace.');
  Object.assign(wallet, network);
}

function disconnect() {
  wallet = funding = previousFunding = signed = undefined;
  pendingSpends.clear();
  if (state) delete state.funding;
  $('restore').open = false;
  $('lookup').reset();
  $('last-ref').hidden = true;
  message();
  render();
}

function checkQuote(quote, action, outputIndex) {
  const { hash, cbor, fee, amount, expiresAt, cycles } = quote;
  const validCycles = Array.isArray(cycles) && cycles.length === 2 &&
    cycles.every(c => Number.isSafeInteger(c.outputIndex) && c.outputIndex >= 0 && c.amount === 3_000_000 &&
      Number.isSafeInteger(c.start) && Number.isSafeInteger(c.end) && c.start < c.end) &&
    cycles[0].outputIndex !== cycles[1].outputIndex && cycles[0].end === cycles[1].start;
  if (quote.action !== action || !isHash(hash) || !isHex(cbor) || !Number.isSafeInteger(fee) || fee <= 0 || fee > 1_000_000 ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || !quote.owner?.startsWith('addr_test1') ||
      (action === 'fund' ? amount !== 6_000_000 || !validCycles
        : amount !== 3_000_000 || cycles?.length !== 1 || cycles[0].outputIndex !== outputIndex))
    throw new Error('The prepared transaction does not match the reserve details.');
}

async function sign(action, outputIndex) {
  await checkAccount();
  const { api, addressHex } = wallet;
  const utxos = await api.getUtxos();
  if (!Array.isArray(utxos) || !utxos.length || !utxos.every(isHex))
    throw new Error('Lace needs available test funds on Cardano Preprod.');
  const reservation = action === 'reclaim' ? { funding, outputIndex } : {};
  const quote = await request('prepare', { action, addressHex, utxos: utxos.slice(0, 64), ...reservation });
  checkQuote(quote, action, outputIndex);
  await checkAccount();
  message('Preprod · Review ' + (action === 'fund' ? 'the 6 tADA reserve' : 'the 3 tADA reclaim') +
    ' and the network fee of ' + ada(quote.fee) + ' tADA.');
  let witness;
  try { witness = await api.signTx(quote.cbor, true); }
  catch (error) {
    if (error?.code === 2) throw new Error('Signing was canceled in Lace.');
    throw error;
  }
  if (!isHex(witness)) throw new Error('Lace did not return a valid signature.');
  await checkAccount();
  if (Date.now() >= quote.expiresAt) throw new Error('The transaction expired before submission. Check the reserve again.');
  signed = { action, outputIndex, hash: quote.hash, witness, expiresAt: quote.expiresAt };
  if (action === 'fund') rememberFunding(quote.hash);
  else recordSpend(outputIndex, quote.hash);
  render();
  await submit();
}

async function submit() {
  const { hash, witness, expiresAt } = signed;
  if (Date.now() >= expiresAt) throw new Error('The signing window expired. Refresh the transaction status.');
  await checkAccount();
  let result;
  try { result = await request('submit', { hash, witness }); }
  catch (error) {
    message('Submission could not be verified. Check the status or resend the same signature. ' +
      (error?.name === 'TimeoutError' ? '' : (error?.message || '')), true, hash);
    return;
  }
  if (result.hash !== hash) throw new Error('The server returned a different reference. Check the hash before continuing.');
  message('Transaction submitted. Waiting for confirmation on Preprod.', false, hash);
  await refresh();
}

async function publish() {
  const { hash } = await request('publish', {});
  state = { ...state, offer: { hash, status: 'pending' } };
  message('Offer submitted. Waiting for confirmation on Preprod.', false, hash);
  await refresh();
}

async function collect(outputIndex) {
  await checkAccount();
  const { hash } = await request('collect', { addressHex: wallet.addressHex, funding, outputIndex });
  recordSpend(outputIndex, hash);
  message('Payment submitted with the merchant’s signature.', false, hash);
  await refresh();
}

function rememberFunding(hash) {
  funding = hash;
  try { localStorage.setItem(wallet.key, funding); }
  catch { message('Copy the funding hash before closing this page.', true, funding); }
}

function restoreSpends() {
  if (!funding) return;
  try {
    const record = JSON.parse(localStorage.getItem(wallet.key + ':pending:' + funding));
    for (const [index, hash] of record ?? []) {
      if (Number.isSafeInteger(index) && index >= 0 && isHash(hash)) pendingSpends.set(index, hash);
    }
  } catch { /* Invalid local metadata can be restored by its public hash. */ }
}

function rememberSpends() {
  try {
    const key = wallet.key + ':pending:' + funding;
    if (pendingSpends.size) localStorage.setItem(key, JSON.stringify([...pendingSpends]));
    else localStorage.removeItem(key);
  } catch { /* The references stay available while this page is open. */ }
}

function recordSpend(outputIndex, hash) {
  if (!isHash(hash)) throw new Error('The server did not return a transaction hash.');
  pendingSpends.set(outputIndex, hash);
  rememberSpends();
}

function restart() {
  if (busy || !canRestart()) return;
  previousFunding = funding;
  funding = signed = undefined;
  delete state.funding;
  pendingSpends.clear();
  try {
    const key = wallet.key;
    localStorage.setItem(key + ':previous', previousFunding);
    localStorage.removeItem(key);
  } catch { /* The public reference stays available while this page is open. */ }
  $('lookup-hash').value = previousFunding;
  $('last-ref').hidden = true;
  message();
  render();
  ($('fund').hidden ? $('refresh') : $('fund')).focus();
}

$('connect').addEventListener('click', () => run('Opening Lace…', connect));
$('disconnect').addEventListener('click', disconnect);
$('publish').addEventListener('click', () => run('Publishing on Preprod…', publish));
$('fund').addEventListener('click', () => run('Preparing funding…', () => sign('fund')));
$('resend').addEventListener('click', () => run('Resending the same signature…', submit));
$('restart').addEventListener('click', restart);
$('refresh').addEventListener('click', () => run('Checking Preprod…', refresh));
$('lookup').addEventListener('submit', event => {
  event.preventDefault();
  const hash = $('lookup-hash').value.trim().toLowerCase();
  if (!wallet || funding || !isHash(hash)) return;
  run('Looking up funding…', async () => {
    const result = await request('status', { funding: hash });
    if (!['confirmed', 'expired'].includes(result.funding?.status))
      throw new Error('No confirmed reserve was found for this hash.');
    rememberFunding(hash);
    restoreSpends();
    if (pendingSpends.size) await refresh();
    else applyState(result, []);
  });
});
setInterval(poll, 15_000);
if (readOnly) run('', refresh);
else render();
