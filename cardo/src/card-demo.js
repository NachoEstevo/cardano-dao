import { randomUUID } from 'node:crypto';
import { openCardAccountStore } from './card-account.js';

const accountId = 'holder';
const cardToken = 'tarjeta-de-prueba';
const firstPaidAt = '2026-01-01T12:00:00Z';
const editor = 'editor';
const music = 'musica';
const operationId = /^[a-z0-9-]{1,64}$/;
const sessionLifetime = 3_600_000;

class DemoError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function createDemo() {
  const store = openCardAccountStore();
  const activity = new Map();
  let month = 2;
  store.createAccount({ accountId, cardToken, openingCents: 10_000 });
  store.createPermission({ cardToken, merchantId: music, firstPaidAt, totalMonths: null, maxCents: 1_000 });

  const getAccount = () => store.getAccount(accountId);
  const move = (id, kind, amountCents) => store.moveFunds({ accountId, id, kind, amountCents });
  const clock = () => new Date(Date.UTC(2026, month - 1, 1, 12)).toISOString();
  const authorize = (id, merchantId, amountCents) => store.authorize({ id, cardToken, merchantId,
    at: clock(), amountCents, currency: 'USD' });

  function snapshot() {
    const { bookCents, heldCents, availableCents, exposureCents, permissions, events, authorizations } = getAccount();
    const firstPaid = events.some(item => item.event.id === 'first-payment' && item.result.applied);
    const spent = events.some(item => item.event.id === 'ordinary-spend' && item.result.applied);
    const plan = permissions.find(item => item.merchantId === editor);
    const pending = authorizations.filter(item => item.holdCents > 0).map(item => ({
      authorizationId: item.request.id, merchantId: item.request.merchantId,
      amountCents: item.holdCents, cycle: item.result.cycle
    }));
    return {
      balances: { bookCents, heldCents, availableCents, exposureCents },
      stage: plan ? 'renewals' : firstPaid ? 'choose' : 'purchase',
      plan: plan ? { totalMonths: plan.totalMonths, capCents: plan.maxCents, status: plan.status } : null,
      month, spent, pending, activity: [...activity.values()].map(item => item.step)
    };
  }

  function act({ action, operation, totalMonths, authorizationId, month: observedMonth }) {
    if (typeof operation !== 'string' || !operationId.test(operation))
      throw new DemoError(400, 'The request needs an operation ID.');
    const input = JSON.stringify({ action, totalMonths, authorizationId, observedMonth });
    const prior = activity.get(operation);
    if (prior) {
      if (prior.input !== input)
        throw new DemoError(409, 'That ID belongs to another operation.');
      return snapshot();
    }
    if (activity.size >= 64) throw new DemoError(409, 'Start a new demo to continue.');
    const state = snapshot();
    const stage = action === 'purchase' ? 'purchase' : action === 'permit' ? 'choose' : 'renewals';
    if (stage !== state.stage) throw new DemoError(409, 'This action is no longer available. Refresh the demo.');
    let step;
    switch (action) {
      case 'purchase':
        step = { action, amountCents: 2_000, ...move('first-payment', 'DEBIT', 2_000) };
        break;
      case 'permit':
        if (![1, 3, null].includes(totalMonths)) throw new DemoError(400, 'Choose how long to allow charges.');
        store.createPermission({ cardToken, merchantId: editor, firstPaidAt, totalMonths, maxCents: 2_000 });
        step = { action, totalMonths, renewals: totalMonths === null ? null : totalMonths - 1 };
        break;
      case 'spend':
        if (state.spent) throw new DemoError(409, 'The $65 purchase is already recorded.');
        step = { action, amountCents: 6_500, ...move('ordinary-spend', 'DEBIT', 6_500) };
        break;
      case 'topup':
        step = { action, amountCents: 5_000, ...move('topup-' + operation, 'CREDIT', 5_000) };
        break;
      case 'advance':
        if (observedMonth !== month) throw new DemoError(409, 'The month changed. Refresh the demo.');
        month++;
        step = { action, month };
        break;
      case 'stop':
        store.setPermissionStatus(cardToken, editor, 'REVOKED');
        step = { action };
        break;
      case 'editor':
      case 'raise':
      case 'music': {
        if (observedMonth !== month) throw new DemoError(409, 'The month changed. Refresh the demo.');
        const amountCents = action === 'music' ? 1_000 : action === 'raise' ? 2_100 : 2_000;
        step = { action, month, amountCents, ...authorize(operation, action === 'music' ? music : editor, amountCents) };
        break;
      }
      case 'settle': {
        const item = state.pending.find(hold => hold.authorizationId === authorizationId);
        if (!item) throw new DemoError(409, 'The authorization is no longer pending.');
        step = { action, merchantId: item.merchantId, month: item.cycle,
          ...store.reconcile({ accountId, id: 'clearing-' + operation, authorizationId,
            merchantId: item.merchantId, at: clock(), kind: 'CLEARING', amountCents: item.amountCents }) };
        break;
      }
      default: throw new DemoError(400, 'Invalid action.');
    }
    activity.set(operation, { input, step });
    return snapshot();
  }
  return { snapshot, act, close: store.close };
}

async function readRequest(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 2_048) throw new DemoError(413, 'The request is too large.');
    chunks.push(chunk);
  }
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.action !== 'string')
      throw new Error();
    return input;
  } catch {
    throw new DemoError(400, 'Invalid request.');
  }
}

export function cardDemoHandler(port) {
  const host = '127.0.0.1:' + port;
  const sessions = new Map();
  return async (req, res) => {
    const reply = (status, body) => res.writeHead(status, {
      'Content-Type': 'application/json', 'Cache-Control': 'no-store'
    }).end(JSON.stringify(body));
    if (req.url !== '/api/card-demo') return reply(404, { error: 'Page not found.' });
    if (req.method !== 'POST' || req.headers.host !== host || req.headers.origin !== 'http://' + host ||
        req.headers['content-type'] !== 'application/json')
      return reply(403, { error: 'Open the demo from your local server.' });
    try {
      const body = await readRequest(req);
      const now = Date.now();
      for (const [id, entry] of sessions) {
        if (now - entry.touched > sessionLifetime) {
          entry.demo.close();
          sessions.delete(id);
        }
      }
      let { id, action } = body;
      if (action === 'open' && id == null) {
        if (sessions.size >= 32) throw new DemoError(429, 'Too many demo sessions are open.');
        id = randomUUID();
        sessions.set(id, { demo: createDemo(), touched: now });
      }
      const entry = sessions.get(id);
      if (!entry) throw new DemoError(410, 'This demo session expired. Start a new one.');
      const view = action === 'open' ? entry.demo.snapshot() : entry.demo.act(body);
      entry.touched = now;
      return reply(200, { id, ...view });
    } catch (error) {
      if (error instanceof DemoError) return reply(error.status, { error: error.message });
      return reply(500, { error: 'Unable to update the demo.' });
    }
  };
}
