import {
  authorize, createPermission, permissionAt, resolveAuthorization, setStatus
} from './permissions.js';

// Simulated, direct-billed merchants. An ID match suggests a subscription;
// the user must confirm its terms before the demo clock advances.
const catalog = [
  { id: 'spotify', name: 'Spotify', priceCents: 800 },
  { id: 'notion', name: 'Notion', priceCents: 1200 },
  { id: 'figma', name: 'Figma', priceCents: 1600 },
  { id: 'cursor', name: 'Cursor', priceCents: 2000 },
  { id: 'linear', name: 'Linear', priceCents: 1000 },
  { id: 'dropbox', name: 'Dropbox', priceCents: 1200 }
];
const cardToken = 'studio';

function nextMonth(at) {
  // All demo merchants bill on the 3rd. The permission engine owns expiry.
  const date = new Date(at);
  date.setUTCMonth(date.getUTCMonth() + 1);
  return date.toISOString();
}

function addEvent(state, merchantId, amountCents, reason) {
  const approved = reason === 'SETTLED';
  if (approved) state.balanceCents -= amountCents;
  else if (reason !== 'INSUFFICIENT_FUNDS') {
    const total = state.blockedCents + amountCents;
    if (!Number.isSafeInteger(total)) throw new Error('The total exceeds the demo limit');
    state.blockedCents = total;
  }
  state.events.unshift({
    id: String(state.events.length + 1), merchantId, amountCents,
    date: state.at.slice(0, 10), approved, reason
  });
}

function checkout(state, id) {
  const offer = catalog.find(item => item.id === id);
  if (!offer) throw new Error('Unknown merchant');
  if (state.subscriptions.some(item => item.id === id)) throw new Error('Purchase already recorded');
  if (offer.priceCents > state.balanceCents) {
    addEvent(state, id, offer.priceCents, 'INSUFFICIENT_FUNDS');
    return;
  }
  addEvent(state, id, offer.priceCents, 'SETTLED');
  state.subscriptions.push({ ...offer, firstPaidAt: state.at, permission: null });
}

function configure(item, totalMonths, maxCents) {
  if (item.permission) throw new Error('Permission already configured');
  if (![1, 3, 6, null].includes(totalMonths)) throw new Error('Choose a valid duration');
  if (maxCents === undefined) throw new Error('Enter the cap or select no limit');
  item.permission = createPermission({
    cardToken, merchantId: item.id, firstPaidAt: item.firstPaidAt, totalMonths, maxCents
  });
}

function initialState() {
  const state = {
    at: '2026-12-03T12:00:00.000Z', balanceCents: 30000, blockedCents: 0,
    subscriptions: [], events: []
  };
  for (const id of ['spotify', 'notion', 'figma']) {
    checkout(state, id);
    const item = state.subscriptions.at(-1);
    configure(item, null, item.priceCents);
  }
  return state;
}

function renew(state, item) {
  const id = item.id + '-' + state.at;
  const decision = authorize(item.permission, {
    id, cardToken, merchantId: item.id, at: state.at, amountCents: item.priceCents, currency: 'USD'
  });
  item.permission = decision.state;
  let reason = decision.reason;
  if (decision.approved) {
    const funded = item.priceCents <= state.balanceCents;
    item.permission = resolveAuthorization(item.permission, { id, outcome: funded ? 'SETTLED' : 'REVERSED' });
    reason = funded ? 'SETTLED' : 'INSUFFICIENT_FUNDS';
  }
  addEvent(state, item.id, item.priceCents, reason);
}

function apply(state, action) {
  const { type, id } = action;
  if (type === 'checkout') return checkout(state, id);
  if (type === 'topup') {
    if (action.amountCents !== 10000 || !Number.isSafeInteger(state.balanceCents + action.amountCents))
      throw new Error('The test top-up is USD 100');
    state.balanceCents += action.amountCents;
    return;
  }
  if (type === 'advance') {
    if (state.subscriptions.some(item => !item.permission))
      throw new Error('Configure pending permissions before proceeding');
    const previous = state.at;
    state.at = nextMonth(previous);
    for (const item of state.subscriptions) {
      // Present the first expired renewal once, without inventing ongoing retries.
      if (permissionAt(item.permission, previous).status !== 'EXPIRED') renew(state, item);
    }
    return;
  }
  const item = state.subscriptions.find(item => item.id === id);
  if (!item) throw new Error('Unknown subscription');
  if (type === 'configure') return configure(item, action.totalMonths, action.maxCents);
  if (!item.permission) throw new Error('Set up the permission first');
  if (permissionAt(item.permission, state.at).status === 'EXPIRED') throw new Error('Permission expired');
  if (type === 'price') {
    if (!Number.isSafeInteger(action.priceCents) || action.priceCents <= 0)
      throw new Error('Price must be a positive amount in cents');
    item.priceCents = action.priceCents;
  } else if (type === 'pause' || type === 'resume') {
    item.permission = setStatus(item.permission, type === 'pause' ? 'SUSPENDED' : 'ACTIVE');
  } else throw new Error('Unknown action');
}

function present(state) {
  const date = state.at.slice(0, 10);
  const subscriptions = state.subscriptions.map(({ id, name, priceCents, permission }) => {
    const view = permission && permissionAt(permission, state.at);
    return {
      id, name, priceCents, maxCents: permission?.maxCents ?? null,
      totalMonths: permission?.totalMonths ?? null, remaining: view?.remaining ?? null,
      status: view?.status ?? 'PENDING',
      nextDate: view?.status === 'ACTIVE' ? nextMonth(state.at).slice(0, 10) : null
    };
  });
  return {
    date, balanceCents: state.balanceCents, blockedCents: state.blockedCents,
    spentCents: state.events.reduce((sum, e) => sum + (e.date === date && e.approved ? e.amountCents : 0), 0),
    subscriptions,
    offers: catalog.filter(offer => !subscriptions.some(s => s.id === offer.id)).map(offer => ({ ...offer })),
    events: state.events.map(event => ({ ...event }))
  };
}

export function createStudio() {
  let state = initialState();
  function snapshot() {
    if (!state) throw new Error('Demo closed');
    return present(state);
  }
  return {
    snapshot,
    act(action) {
      if (!state) throw new Error('Demo closed');
      if (!action || typeof action.type !== 'string') throw new Error('Invalid action');
      // Stage the whole month before publishing it. Permissions are immutable.
      if (action.type === 'reset') state = initialState();
      else {
        const next = {
          ...state, subscriptions: state.subscriptions.map(item => ({ ...item })), events: [...state.events]
        };
        apply(next, action);
        state = next;
      }
      return snapshot();
    },
    close() { state = null; }
  };
}
