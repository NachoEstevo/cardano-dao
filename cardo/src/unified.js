import { openCardAccountStore } from './card-account.js';
import { permissionAt } from './permissions.js';
import { createRail } from '../cardano/shared/rail.js';

const merchants = [
  { id: 'chatgpt', name: 'ChatGPT Plus', price: 2000 },
  { id: 'spotify', name: 'Spotify', price: 1200 }
];
const accountId = 'demo';
const cardToken = 'virtual';
const fail = publicMessage => { throw Object.assign(new Error(publicMessage), { publicMessage }); };

export async function loadUnified(network, id, { create }) {
  if (network !== 'emulator' || !create) return null;
  return createUnified(id, await createRail());
}

// The issuer simulator can only spend the confirmed treasury principal.
// The HTTP adapter serializes the session. A revision is single use even after a lost response.
export async function createUnified(id, rail) {
  const store = openCardAccountStore();
  store.createAccount({ accountId, cardToken, openingCents: 0 });
  const read = () => store.getAccount(accountId);
  const history = [];
  const receipts = new Map();
  let revision = 0, month = 0, treasury = 0, frozen = false, busy = false, deposited = 0;
  const at = () => new Date(Date.UTC(2026, month, 1, 12)).toISOString();
  const firstPaidAt = at();
  const log = (kind, amount, extra = {}) => history.unshift({ kind, amount, at: at(), ...extra });
  const move = (key, kind, amountCents) => {
    if (!store.moveFunds({ accountId, id: key, kind, amountCents }).applied) throw Error('Unfunded debit');
  };

  async function transfer(kind, amount, book) {
    try {
      const receipt = await rail.transfer(kind, amount);
      if (!/^[a-f0-9]{64}$/.test(receipt.hash) || receipts.has(receipt.hash) ||
          !Number.isSafeInteger(receipt.feeLovelace) || receipt.feeLovelace <= 0 ||
          !Number.isSafeInteger(receipt.block) || receipt.block < 1) throw Error('Invalid confirmation');
      receipts.set(receipt.hash, receipt);
      if (kind === 'deposit') deposited += amount;
      if (kind === 'withdraw') deposited -= amount;
      book(receipt);
      treasury = await rail.balance();
      if (treasury !== read().bookCents) throw Error('Treasury mismatch');
    } catch (error) {
      // A submit timeout may mean the transfer already landed. Never replay it blindly.
      frozen = true;
      throw error;
    }
  }

  function snapshot() {
    const { bookCents, heldCents, availableCents, permissions, authorizations } = read();
    const subscriptions = merchants.map(m => {
      const plan = permissions.find(p => p.merchantId === m.id);
      return { ...m, ...(plan ? { ...permissionAt(plan, at()), months: plan.totalMonths, cap: plan.maxCents,
        paid: 1 + plan.attempts.filter(a => a.outcome === 'SETTLED').length }
        : { status: 'NEW' }) };
    });
    const pending = authorizations.filter(a => a.holdCents).map(a => ({
      ref: a.request.id, merchant: a.request.merchantId, amount: a.holdCents, at: a.request.at
    }));
    const actions = ['deposit', 'withdraw', 'direct'];
    for (const m of subscriptions) {
      if (m.status === 'NEW') actions.push('plan:' + m.id);
      if (['ACTIVE', 'SUSPENDED'].includes(m.status)) actions.push('edit:' + m.id);
      if (m.status === 'ACTIVE') actions.push('pause:' + m.id);
      if (m.status === 'SUSPENDED') actions.push('resume:' + m.id);
    }
    if (pending.length) actions.push('settle', ...pending.map(p => 'release:' + p.ref));
    if (!pending.length && month < 60 && subscriptions.every(m => m.status !== 'NEW')) actions.push('advance');
    const retiring = revision >= 250;
    return { id, revision, at: at(), frozen, retiring, bookCents, heldCents,
      availableCents: frozen ? 0 : availableCents, treasury: frozen ? null : treasury,
      subscriptions, pending, history: [...history], receipts: [...receipts.values()],
      actions: frozen ? [] : retiring ? actions.filter(a => a === 'withdraw' || a === 'settle' || a.startsWith('release:')) : actions };
  }

  const plan = (m, totalMonths, maxCents) => store.createPermission({
    cardToken, merchantId: m.id, firstPaidAt, totalMonths, maxCents
  });
  function resolve(p, kind) {
    const payment = kind === 'CLEARING';
    store.reconcile({ accountId, id: kind + '-' + p.ref, authorizationId: p.ref, at: at(),
      merchantId: p.merchant, kind, ...(payment && { amountCents: p.amount, final: true }) });
  }

  async function execute(input, state) {
    const [kind, key] = input.action.split(':');
    const amount = input.amount;
    const merchant = merchants.find(m => m.id === key);
    if (kind === 'plan' || kind === 'edit') {
      if ((input.months !== null && (!Number.isInteger(input.months) || input.months < 1 || input.months > 36))
        || !Number.isSafeInteger(input.cap) || input.cap < 1 || input.cap > 100000)
        fail('Check the duration and monthly limit.');
      if (kind === 'edit') {
        if (input.months !== null && input.months < month + 1) fail('Choose at least the current month.');
        store.updateLimits(cardToken, key, input.months, input.cap);
      } else plan(merchant, input.months, input.cap);
    } else if (kind === 'pause' || kind === 'resume') {
      store.setPermissionStatus(cardToken, key, kind === 'pause' ? 'SUSPENDED' : 'ACTIVE');
    } else if (kind === 'advance') {
      month++;
      for (const m of merchants) {
        const result = store.authorize({ id: month + '-' + m.id, cardToken, merchantId: m.id,
          amountCents: m.price, currency: 'USD', at: at() });
        if (!result.approved) log('declined', m.price, { merchant: m.id, reason: result.reason });
      }
    } else if (kind === 'release') {
      const p = state.pending.find(p => p.ref === key);
      resolve(p, 'REVERSED');
      log('released', p.amount, { merchant: p.merchant });
    } else if (kind === 'settle') {
      // One net payment to the clearing account, one ledger entry per authorization.
      await transfer(kind, state.heldCents, receipt => {
        for (const p of state.pending) {
          resolve(p, 'CLEARING');
          log('card', p.amount, { merchant: p.merchant, hash: receipt.hash });
        }
      });
    } else {
      if (!Number.isSafeInteger(amount) || amount < 1 || amount > 100000) fail('Enter $0.01 to $1,000.');
      if (kind !== 'deposit' && amount > state.availableCents) fail('Amount exceeds available balance.');
      if (kind === 'deposit' && state.bookCents + amount > 500000) fail('Demo balance limit reached.');
      if (kind === 'deposit' && deposited + amount > 1000000) fail('Test wallet balance exceeded.');
      await transfer(kind, amount, receipt => {
        move(receipt.hash, kind === 'deposit' ? 'CREDIT' : 'DEBIT', amount);
        log(kind, amount, { hash: receipt.hash });
      });
    }
  }

  async function act(input) {
    if (busy || input.revision !== revision) fail('Refresh the account before retrying.');
    const state = snapshot();
    if (!state.actions.includes(input.action)) fail('Action unavailable.');
    busy = true;
    try {
      await execute(input, state);
      revision++;
    } catch (error) {
      if (!error.publicMessage) { frozen = true; revision++; }
      throw error;
    } finally { busy = false; }
  }

  try {
    // Replay a funded demo account immediately after the first two posted purchases.
    await transfer('deposit', 15000, receipt => {
      move(receipt.hash, 'CREDIT', 15000);
      log('deposit', 15000, { hash: receipt.hash });
    });
    await transfer('settle', merchants.reduce((sum, m) => sum + m.price, 0), receipt => {
      for (const m of [...merchants].reverse()) {
        move('initial-' + m.id, 'DEBIT', m.price);
        log('card', m.price, { merchant: m.id, hash: receipt.hash });
      }
    });
    plan(merchants[1], null, merchants[1].price);
    return { snapshot, act, async refresh() {}, close: () => store.close() };
  } catch (error) { store.close(); throw error; }
}
