const $ = id => document.getElementById(id);
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
const timestamp = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23' });
const list = new Intl.ListFormat('en', { type: 'conjunction' });
const networks = { emulator: 'Local emulator', yaci: 'Yaci · Local network', preprod: 'Cardano · Preprod' };
const defaultMerchants = ['Studio Pro', 'Music'];
const ownerActions = ['inspect', 'create', 'withdraw', 'revoke', 'reclaim', 'close'];
const roleButtons = [];
const urlId = new URLSearchParams(location.hash.slice(1)).get('id') ?? new URLSearchParams(location.search).get('id');
const ada = value => Number.isFinite(Number(value)) && value != null ? number.format(Number(value) / 1e6) : '—';
const money = value => value == null ? '—' : ada(value) + ' tADA';
const short = hash => hash.slice(0, 9) + '…' + hash.slice(-6);
const time = value => value && Number.isFinite(new Date(value).getTime()) ? timestamp.format(new Date(value)) : '';
const storageKey = () => 'kado.shared.' + network;
const openingFunds = 8_000_000;
const openingFloor = 3_500_000;
const collateral = 5_000_000;

let network;
let confirmationTimer;
let confirmationChecks = 0;
let boundaryTimer;
let id;
let snapshot;
let role = -1;
let busy = false;
let stale = false;
let mayStart = false;
let wallet;
let checkedAccount;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function notice(title, detail, tone, recoverText) {
  $('notice').hidden = !title;
  $('notice').dataset.tone = tone ?? '';
  $('notice-title').textContent = title ?? '';
  $('notice-text').textContent = detail ?? '';
  $('recover').hidden = !recoverText;
  $('recover').textContent = recoverText ?? '';
}

async function request(body) {
  let response;
  try {
    response = await fetch('/api/shared', {
      redirect: 'error',
      signal: AbortSignal.timeout(280_000),
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    });
  } catch (cause) {
    throw new Error('Could not reach the lab. Check your connection.', { cause });
  }
  const data = await response.json().catch(() => null);
  if (!response.ok)
    throw Object.assign(new Error(data?.error ?? `The lab returned HTTP ${response.status}.`), { status: response.status });
  if (!data) throw new Error('The lab returned an incomplete response.');
  return { data, status: response.status };
}

function setSnapshot(data, showOutcome = false) {
  if (typeof data.id !== 'string' || !Number.isSafeInteger(data.revision) ||
      !Array.isArray(data.permits) || !Array.isArray(data.holds) || !Array.isArray(data.events) || !Array.isArray(data.actions))
    throw new Error('The lab returned an incomplete response.');
  const last = showOutcome && data.events.length > (snapshot?.events.length ?? 0) && data.events.at(-1);
  clearTimeout(confirmationTimer);
  clearTimeout(boundaryTimer);
  if (data.pendingHash !== snapshot?.pendingHash) confirmationChecks = 0;
  snapshot = data;
  id = data.id;
  sessionStorage.setItem(storageKey(), id);
  if (urlId && (location.hash || location.search)) history.replaceState(null, '', location.pathname);
  stale = false;
  mayStart = false;
  // Only refresh the snapshot. A change of period must never issue a payment or request a signature.
  if (network === 'preprod' && !data.pendingHash) {
    const end = data.stage === 'active' ? data.permits[0]?.windows[data.periodIndex]?.end
      : data.holds.find(hold => hold.status === 'pending')?.end;
    if (end > data.now) {
      boundaryTimer = setTimeout(() => {
        if (!busy && !stale && snapshot === data) refresh();
      }, end - data.now + 1000);
    }
  }
  if (snapshot.pendingHash) {
    notice('Waiting for confirmation', `Check transaction ${short(snapshot.pendingHash)} before trying another payment.`);
    if (network === 'preprod' && confirmationChecks < 18) {
      confirmationTimer = setTimeout(() => {
        if (busy || stale || document.hidden || snapshot.pendingHash !== data.pendingHash) return;
        confirmationChecks++;
        operate('confirm');
      }, 10000);
    }
  } else if (snapshot.warning) {
    notice('Review activity outside this session', snapshot.warning, 'error');
  } else if (last?.reason) {
    notice('Transaction rejected', last.reason, 'error');
  } else if (last?.block != null) {
    const { kind, name, permit, hold } = describe(last.action);
    const details = {
      create: 'Both permissions are active. Funds stay available until a merchant authorizes a payment.',
      withdraw: 'You withdrew 2 tADA to your wallet, before fees.',
      authorize: `${name} authorized ${money(permit?.price)}. The payment is pending collection.`,
      revoke: `You stopped future payments to ${name}. Existing authorizations can still be collected.`,
      capture: `${name} signed and collected ${money(hold?.amount)}.`,
      close: 'You recovered the available balance and minimum deposit. Existing payments keep their deadlines.',
      reclaim: `You reclaimed ${money(hold?.amount)} from ${name}, before fees.`
    };
    notice(`Confirmed in block ${last.block}`, details[kind] ?? 'See transaction history.');
  } else {
    notice();
  }
}

function failure(error, opening = false) {
  stale = true;
  mayStart = error.status === 410 && network != null && (network !== 'preprod' || !snapshot?.recovery);
  if (error.status === 409) {
    notice('Session changed', error.message, 'error', 'Refresh status');
  } else if (mayStart) {
    notice('Session expired', error.message, 'error', 'Start a new session');
  } else {
    const detail = opening ? error.message : `${error.message} Check the status before trying again.`;
    notice(opening ? 'Could not open the session' : 'Check the transaction', detail, 'error', 'Check status');
  }
}

function describe(action) {
  const separator = action.indexOf(':');
  const kind = separator < 0 ? action : action.slice(0, separator);
  const arg = separator < 0 ? '' : action.slice(separator + 1);
  const hold = snapshot?.holds.find(hold => hold.id === arg);
  const permitIndex = hold?.permitIndex ?? (['offer', 'revoke', 'authorize'].includes(kind) ? Number(arg) : null);
  const permit = permitIndex != null ? snapshot?.permits[permitIndex] : null;
  const name = permit?.name ?? defaultMerchants[permitIndex];
  return { kind, hold, permitIndex, permit, name };
}

function buttonLabel({ kind, hold, permit, name }) {
  if (kind === 'inspect') return 'Connect Lace and check funds';
  const amount = hold ? money(hold.amount) : '';
  if (kind === 'create') return network === 'preprod' ? 'Review and open account' : 'Open shared account';
  if (kind === 'withdraw') return 'Withdraw 2 tADA';
  if (kind === 'revoke') return `Stop future ${name} payments`;
  if (kind === 'authorize') {
    const attempt = permit?.revoked || (permit && snapshot.free < permit.price);
    return attempt ? `Try to authorize ${money(permit?.price)}` : `Authorize ${money(permit?.price)}`;
  }
  if (kind === 'capture') return `Collect ${amount} for ${name}`;
  if (kind === 'reclaim') return name ? `Reclaim ${amount} from ${name} (period ${hold.periodIndex + 1})` : `Reclaim ${amount}`;
  if (kind === 'redirect') return 'Test a different recipient';
  if (kind === 'advance') return 'Advance to the next period';
  if (kind === 'close') return 'Close account and withdraw';
  if (kind === 'confirm') return 'Check confirmation';
}

function renderBalances() {
  const ready = !snapshot || snapshot.stage === 'ready';
  $('free').textContent = ready ? '—' : ada(snapshot.free);
  $('pending').textContent = ready ? '—' : money(snapshot.locked);
  $('paid').textContent = ready ? '—' : money(snapshot.paid);
  $('withdrawn').textContent = ready ? '—' : money(snapshot.returned);
  $('floor-detail').hidden = ready;
  $('floor-detail').textContent = ready ? '' : snapshot.stage === 'closed'
    ? `Closing the account returned the ${money(openingFloor)} minimum deposit in addition to the withdrawn balance. Amounts exclude fees.`
    : `You get the ${money(snapshot.floor)} minimum deposit back when you close the account. Amounts exclude fees.`;
  const pending = snapshot?.holds.filter(h => h.status === 'pending') ?? [];
  const expired = snapshot?.holds.filter(h => h.status === 'expired') ?? [];
  const amounts = holds => list.format(holds.map(h => `${snapshot.permits[h.permitIndex].name} (${money(h.amount)})`));
  $('balance-detail').textContent = stale || snapshot?.warning ? 'Last known balance. Refresh before making changes.'
    : expired.length ? `Choose Account holder to reclaim expired payments from ${amounts(expired)}.`
    : pending.length === 1 ? `${amounts(pending)} can collect until ${time(pending[0].end)}.`
    : pending.length > 1 ? `Pending payments for ${amounts(pending)}. Check each payment deadline.`
    : snapshot?.stage === 'closed' ? 'Account closed. No payments are pending.'
    : ready && snapshot ? 'The balance appears when the account opening is confirmed.'
    : 'Available to withdraw or authorize a payment.';
}

function renderPermissions() {
  const permits = snapshot?.permits ?? [];
  $('permissions').replaceChildren(...defaultMerchants.map((fallback, index) => {
    const permit = permits[index];
    const name = permit?.name ?? fallback;
    const row = el('li', null, 'permit');
    const icon = el('span', name.slice(0, 1), 'merchant-icon');
    icon.setAttribute('aria-hidden', 'true');
    const summary = el('div');
    const used = permit?.used?.length ?? 0;
    const windows = permit?.windows?.length || 3;
    const terms = `${permit ? money(permit.price) : '3 tADA'} per period`;
    summary.append(el('strong', name), el('small', snapshot?.stage === 'active'
      ? `${terms} · ${used} of ${windows} used` : `${terms} · ${windows} periods`));
    if (snapshot?.stage === 'active' && !permit?.revoked) {
      const window = permit?.windows?.[snapshot.periodIndex];
      if (window && time(window.start) && time(window.end))
        summary.append(el('small', `Current window ${time(window.start)} to ${time(window.end)}`));
    }
    const status = snapshot?.stage === 'closed' ? 'Closed' : permit?.revoked ? 'Stopped'
      : snapshot?.stage !== 'active' ? 'Inactive' : snapshot.periodIndex < 0 ? 'Expired' : 'Active';
    const badge = el('span', status, 'permit-state');
    if (status !== 'Active') badge.dataset.tone = 'muted';
    row.append(icon, summary, badge);
    return row;
  }));

  const holds = snapshot?.holds ?? [];
  $('hold-panel').hidden = holds.length === 0;
  $('holds').replaceChildren(...[...holds].reverse().map(hold => {
    const row = el('li', null, 'hold');
    const name = permits[hold.permitIndex]?.name ?? defaultMerchants[hold.permitIndex];
    const detail = el('div');
    const deadline = ['pending', 'expired'].includes(hold.status) && time(hold.end);
    const period = `Period ${hold.periodIndex + 1}`;
    const timing = hold.status === 'expired' ? 'Reclaim from ' : 'Collect until ';
    detail.append(el('strong', (name ?? 'Merchant') + ' · ' + money(hold.amount)),
      el('small', deadline ? period + ' · ' + timing + deadline : period));
    const labels = { pending: 'Pending', expired: 'Expired', paid: 'Paid', reclaimed: 'Reclaimed' };
    const badge = el('span', labels[hold.status] ?? hold.status, 'permit-state');
    if (hold.status === 'expired') badge.dataset.tone = 'warn';
    row.append(detail, badge);
    return row;
  }));
}

function renderOperations() {
  const names = ['Account holder', ...defaultMerchants.map((name, index) => snapshot?.permits[index]?.name ?? name)];
  const active = snapshot?.stage === 'active' && snapshot.periodIndex >= 0 && snapshot.periodIndex < 3;
  const expired = snapshot?.stage === 'active' && snapshot.now >= snapshot.permits[0]?.windows?.at(-1)?.end;
  $('period').hidden = !(active || expired);
  $('period').textContent = active ? `Period ${snapshot.periodIndex + 1} of 3` : 'Periods ended';
  roleButtons.forEach((button, index) => {
    button.textContent = names[index];
    button.setAttribute('aria-pressed', String(role === index - 1));
    button.disabled = busy || !snapshot;
  });
  $('reload').hidden = !id || mayStart;
  $('reload').disabled = busy;
  $('recover').disabled = busy;
  $('copy-session').hidden = !id || network !== 'preprod';
  $('backup').hidden = network !== 'preprod' || !snapshot?.recovery;
  $('backup').disabled = busy || stale;
  const finished = snapshot?.stage === 'closed' && !snapshot.locked && !snapshot.pendingHash && !snapshot.warning;
  $('restart').hidden = network === 'emulator' ? !snapshot || snapshot.stage === 'ready' : network !== 'preprod' || !finished;
  $('restart').textContent = network === 'preprod' ? 'Start a new session' : 'Reset demo';
  $('restart').disabled = busy;
  $('lab-link').hidden = network !== 'yaci';
  $('card-link').hidden = network !== 'emulator';
  $('network').textContent = networks[network] ?? 'Cardano · Demo';
  $('guide-time').textContent = network === 'preprod'
    ? 'Each period lasts 15 minutes. Sign once to open the account. Withdrawals, stops, closure, and reclaims each need your signature. Merchants use test accounts.'
    : network === 'emulator' ? 'To test expiry, advance the period under More actions. All accounts are simulated.'
    : 'Each period lasts 5 minutes in Yaci. Refresh after the period ends.';
  const title = $('operation-title');
  const hint = $('operation-hint');
  const actions = $('actions');
  actions.replaceChildren();
  if (!snapshot) {
    title.textContent = busy ? 'Starting the session…' : 'Your test session';
    hint.textContent = busy ? 'Loading the lab.' : 'Refresh to get started.';
    return;
  }
  const merchant = role >= 0;
  if (snapshot.stage === 'ready') {
    title.textContent = merchant ? 'Waiting for the account' : 'Open the account';
    hint.textContent = merchant ? 'The account holder must open the account first.'
      : 'Add 8 tADA of available funds. Each merchant can authorize up to 3 tADA per period for three periods.';
    if (!merchant && network === 'preprod') {
      title.textContent = checkedAccount ? 'Review the two permissions' : 'Connect your test wallet';
      hint.textContent = checkedAccount
        ? `Preprod verified. Address ${short(checkedAccount.address)} has ${money(checkedAccount.available)} available. Opening the account deposits 8 tADA of available funds and a refundable 3.5 tADA minimum. Review the fee before signing.`
        : 'Open Lace in Brave and choose Cardano Preprod under Testnet. You need 18 tADA at one address. Checking the balance requires no signature and moves no funds.';
    }
  } else {
    title.textContent = merchant ? `Manage ${names[role + 1]} payments` : snapshot.stage === 'closed' ? 'Account closed' : 'Manage your balance';
    if (merchant) {
      const permit = snapshot.permits[role];
      const payable = snapshot.holds.find(h => h.permitIndex === role && snapshot.actions.includes('capture:' + h.id));
      hint.textContent = payable ? (permit.revoked ? 'Future authorizations are stopped. ' : '') +
        `Collect the authorized ${money(payable.amount)} by ${time(payable.end)} using the merchant signature.`
        : permit?.revoked ? 'Future authorizations are stopped. No payments are available to collect.'
        : snapshot.free < permit?.price ? 'The available balance is too low for another payment. No payments are available to collect.'
        : 'Authorize a payment from the shared balance or collect a pending payment.';
    } else {
      hint.textContent = snapshot.stage === 'closed' ? (snapshot.locked
        ? 'Reclaim any uncollected payment after its deadline.'
        : 'The balance has been returned and all payments are resolved. You can review the transaction history.')
        : 'Withdraw available funds or stop a permission. Existing payments keep their deadlines.';
    }
  }
  if (snapshot.pendingHash) {
    title.textContent = 'Check the pending transaction';
    hint.textContent = 'Wait for confirmation before making another transaction.';
  }
  const options = [];
  for (const action of snapshot.actions) {
    if (action === 'inspect' && checkedAccount) continue;
    if (action === 'create' && network === 'preprod' && !checkedAccount) continue;
    const info = describe(action);
    const common = ['confirm', 'advance'].includes(info.kind);
    if (!common && (merchant ? ownerActions.includes(info.kind) || info.permitIndex !== role : !ownerActions.includes(info.kind)))
      continue;
    const label = buttonLabel(info);
    if (!label) continue;
    options.push({ action, label, secondary: ['advance', 'redirect', 'close'].includes(info.kind) });
  }
  const hasPrimary = options.some(option => !option.secondary);
  const more = el('details');
  more.append(el('summary', 'More actions'));
  for (const { action, label, secondary } of options) {
    const target = secondary && hasPrimary ? more : actions;
    const button = el('button', label, 'button' + (target === actions && !actions.children.length ? ' button-primary' : ''));
    button.type = 'button';
    button.disabled = busy || stale;
    button.addEventListener('click', () => operate(action));
    target.append(button);
  }
  if (more.children.length > 1) actions.append(more);
  if (!actions.children.length && snapshot.stage !== 'ready') actions.append(el('p', 'There are no actions for this role right now.', 'subtext'));
}

function renderReceipts() {
  const log = snapshot?.events ?? [];
  $('empty-receipts').hidden = log.length > 0;
  const names = {
    offer: 'Rate published', create: 'Shared account opened', withdraw: 'Funds withdrawn',
    revoke: 'Permission stopped', authorize: 'Payment authorized', capture: 'Payment collected',
    reclaim: 'Payment reclaimed', redirect: 'Recipient change test', advance: 'Period advanced',
    close: 'Account closed', confirm: 'Confirmation checked'
  };
  $('receipts').replaceChildren(...[...log].reverse().map(event => {
    const { kind, name } = describe(event.action ?? '');
    const row = el('li', null, 'event');
    const detail = el('div');
    const label = names[kind] ?? event.action ?? 'Transaction';
    detail.append(el('strong', name ? label + ' · ' + name : label));
    if (event.reason) {
      row.dataset.tone = 'error';
      detail.append(el('small', event.reason));
    }
    const payer = ownerActions.includes(kind) ? 'account holder' : 'merchant';
    const meta = [event.block != null ? `Block ${event.block}` : '',
      event.fee != null ? `${money(event.fee)} fee paid by ${payer}` : '', time(event.at)].filter(Boolean).join(' · ');
    if (meta) detail.append(el('small', meta));
    row.append(detail);
    if (event.hash) {
      const receipt = el('details');
      receipt.append(el('summary', short(event.hash)), el('code', event.hash));
      if (network === 'preprod' && /^[a-f0-9]{64}$/.test(event.hash)) {
        const link = el('a', 'View on Preprod');
        link.href = 'https://preprod.cexplorer.io/tx/' + event.hash;
        link.target = '_blank';
        link.rel = 'noreferrer';
        receipt.append(link);
      }
      row.append(receipt);
    }
    return row;
  }));
}

function render() {
  renderBalances();
  renderOperations();
  renderPermissions();
  renderReceipts();
}

async function refresh({ restart = false } = {}) {
  if (busy) return;
  busy = true;
  notice(id ? 'Checking status' : 'Starting the session',
    id ? 'Loading recent transactions.' : 'Loading the test merchant offers.');
  render();
  try {
    if (!network) {
      const { data } = await request();
      const mode = typeof data.network === 'string' ? data.network.toLowerCase() : '';
      if (!Object.hasOwn(networks, mode)) throw new Error('The lab network is unavailable.');
      network = mode;
      id = urlId || sessionStorage.getItem(storageKey());
    }
    if (restart) {
      sessionStorage.removeItem(storageKey());
      checkedAccount = undefined;
      wallet = undefined;
      const route = new URL(location.href);
      route.hash = '';
      route.searchParams.delete('id');
      history.replaceState(null, '', route);
      id = undefined;
      snapshot = undefined;
      role = -1;
    }
    const { data } = await request({ action: 'open', ...(id && { id }) });
    setSnapshot(data);
  } catch (error) {
    failure(error, true);
  } finally {
    busy = false;
    render();
  }
}

async function approve(action, prepared) {
  if (!/^(?:[a-f0-9]{2})+$/i.test(prepared.cbor ?? '') || !/^[a-f0-9]{64}$/.test(prepared.hash ?? '') ||
      !Number.isSafeInteger(prepared.fee) || prepared.fee <= 0 || prepared.fee >= 1000000 ||
      !Number.isSafeInteger(prepared.expiresAt) || prepared.expiresAt <= Date.now())
    throw new Error('The signing request is incomplete or expired. Refresh and try again.');
  const info = describe(action);
  $('approval-action').textContent = `${buttonLabel(info)}. Check the amounts and recipient in Lace.`;
  const fields = [['Network fee', money(prepared.fee)], ['Expires', time(prepared.expiresAt)]];
  if (action === 'create') {
    if (!checkedAccount || prepared.windows?.length !== 3) throw Error('Check the account and payment periods again.');
    fields.push(['Per merchant', '3 tADA per period'],
      ['First period starts', time(prepared.windows[0].start)], ['Last period ends', time(prepared.windows[2].end)]);
    fields.unshift(['Total to contract', money(openingFunds + openingFloor)], ['Available balance', money(openingFunds)],
      ['Refundable minimum deposit', money(snapshot.floor || openingFloor)],
      ['Wallet collateral', money(collateral)], ['Your address', short(checkedAccount.address)]);
  } else if (info.kind === 'revoke') {
    const pending = snapshot.holds.filter(h => h.permitIndex === info.permitIndex && h.status === 'pending')
      .reduce((sum, h) => sum + h.amount, 0);
    fields.unshift(['Future authorizations', 'Stopped'], ['Existing payments still collectible', money(pending)]);
  } else {
    const returned = action === 'close' ? snapshot.free + snapshot.floor : action === 'withdraw' ? 2000000 : info.hold.amount;
    fields.unshift(['To your wallet before fees', money(returned)], ['Your address', short(snapshot.recovery.owner)]);
    if (action === 'close') fields.push(['Payments that stay pending', money(snapshot.locked)]);
  }
  $('approval-details').replaceChildren(...fields.filter(([, value]) => value).map(([key, value]) => {
    const row = el('div');
    row.append(el('dt', key), el('dd', value));
    return row;
  }));
  const dialog = $('approval');
  dialog.returnValue = 'cancel';
  dialog.showModal();
  await new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
  if (dialog.returnValue !== 'sign') return false;
  if (Date.now() >= prepared.expiresAt) throw Error('The signing request expired. Refresh and prepare a new one.');
  return true;
}

async function operate(action) {
  if (busy || stale || !snapshot?.actions.includes(action)) return;
  busy = true;
  const focus = document.activeElement;
  notice('Processing transaction', network === 'preprod' ? 'Checking Cardano may take a moment.' : 'Checking the payment conditions.');
  render();
  try {
    const { revision } = snapshot;
    const body = { id, revision, action };
    if (network === 'preprod' && ownerActions.includes(describe(action).kind)) {
      const { connectLace } = await import('/shared-wallet.js');
      wallet ??= await connectLace();
      body.wallet = await wallet.inputs();
    }
    const result = await request(body);
    if (action === 'inspect') {
      if (!result.data.address?.startsWith('addr_test1') || !Number.isSafeInteger(result.data.available) || result.data.available < 18000000)
        throw Error('Could not verify the Preprod balance.');
      checkedAccount = result.data;
      notice('Lace connected', 'Balance verified. Review the permissions before signing.');
    } else if (result.status === 201) {
      if (!await approve(action, result.data)) {
        notice('Signing canceled', 'The transaction was not sent.');
        return;
      }
      const witness = await wallet.sign(result.data.cbor);
      const { data } = await request({ id, revision, action: 'submit', hash: result.data.hash, witness });
      setSnapshot(data, true);
    } else {
      setSnapshot(result.data, true);
    }
  } catch (error) {
    if (action === 'inspect' || action === 'create') {
      wallet = undefined;
      checkedAccount = undefined;
    }
    failure(error);
  } finally {
    busy = false;
    render();
    if (focus && !focus.isConnected) $('operation-title').focus({ preventScroll: true });
  }
}

for (let index = -1; index < defaultMerchants.length; index++) {
  const button = el('button');
  button.type = 'button';
  button.addEventListener('click', () => {
    role = index;
    renderOperations();
  });
  roleButtons.push(button);
}
$('roles').append(...roleButtons);
$('reload').addEventListener('click', () => refresh());
$('recover').addEventListener('click', () => refresh({ restart: mayStart }));
$('restart').addEventListener('click', () => refresh({ restart: true }));
$('backup').addEventListener('click', () => {
  if (busy || stale || network !== 'preprod' || !snapshot?.recovery) return;
  const { owner, seed, account, holds } = snapshot.recovery;
  const data = { owner, seed, account: account ?? null, holds: holds.map(({ id, ref }) => ({ id, ref })) };
  const blob = new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = el('a');
  link.href = url;
  link.download = 'cardo-preprod-backup.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
  notice('Backup ready', 'Keep this file to identify your Preprod outputs.');
});
$('copy-session').addEventListener('click', async () => {
  const route = new URL(location.href);
  route.searchParams.delete('id');
  route.hash = new URLSearchParams({ id }).toString();
  try {
    await navigator.clipboard.writeText(route.href);
    notice('Private link copied', 'Keep this link private. Anyone with it on this device can see the history and act as a test merchant.');
  } catch {
    history.replaceState(null, '', route);
    notice('Session link', 'Copy the address from your browser and keep it private.');
  }
});
refresh();
