import { pathToFileURL } from 'node:url';
import { clearAndReconcile, simulateClearing } from './asa-clearing.js';
import { cursorMid } from './first-payment.js';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { asaServer } from './asa.js';
import { sandbox } from './lithic.js';
import { openPermissionStore } from './permission-store.js';
import { openCardAccountStore } from './card-account.js';
import { cardAuthorizer } from './card-asa.js';

const type = 'AUTH_STREAM_ACCESS';
const endpoint = '/v1/responder_endpoints';
const status = endpoint + '?type=' + type;
const editor = 'KADOEDITOR00001';
const music = 'KADOMUSIC000001';
export async function runClearing({ bridge, register, beforeClearing, onSettled, merchantId = editor,
  at = () => new Date().toISOString() }) {
  if (merchantId !== editor && merchantId !== cursorMid) throw new Error('Test merchant not allowed');
  if (typeof bridge?.authorize !== 'function' || typeof bridge?.get !== 'function' ||
      typeof bridge?.reconcile !== 'function' || typeof register !== 'function')
    throw new TypeError('The bridge and reserve record are required');
  const clock = typeof at === 'function' ? at : () => at;
  return execute({ bridge, register, clock, beforeClearing, onSettled, merchantId });
}

async function execute(clearing, shared = false) {
  const api = sandbox(process.env.LITHIC_SANDBOX_API_KEY);
  if (process.env.CARDO_ALLOW_TEST_TUNNEL !== 'yes') throw new Error('This test requires separate approval for a temporary tunnel and a sandbox responder.');
  const run = randomUUID();
  const memo = 'Kado-ASA-' + run.slice(0, 8);
  const route = '/' + randomUUID();
  const ledger = shared && openCardAccountStore();
  const store = ledger ? cardAuthorizer(ledger, run) : clearing?.bridge ?? openPermissionStore();
  let submitted;
  const decisions = new Map();
  const sent = new Set();
  const pending = new Set();
  let at = '2026-02-28T12:00:00Z';
  let card, server, tunnel, target, enrolling = false, interrupted = false;

  function check(condition, message) {
    if (!condition) throw new Error(message);
  }

  async function preflight() {
    const asa = await api('GET', status);
    check(asa.enrolled === false && !asa.url, 'An ASA responder exists or its state cannot be verified');
    const cards = await api('GET', '/v1/cards?page_size=100');
    check(cards.has_more === false && cards.data.every(c => c.state === 'CLOSED' || c.token === card?.token),
      'Use an isolated sandbox without any other active cards');
  }

  async function publish(port) {
    const origin = 'http://127.0.0.1:' + port;
    // The caller can have wallet or provider credentials. Pass only OS settings.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|PROGRAMFILES|PROGRAMDATA|PATHEXT|COMSPEC)$/i.test(key)));
    tunnel = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', origin],
      { windowsHide: true, env, stdio: ['ignore', 'ignore', 'pipe'] });
    const address = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Could not get a test tunnel')), 30000);
      let reason = 'desconocido';
      const stop = () => { clearTimeout(timer); reject(new Error('Cloudflared did not start · ' + reason)); };
      tunnel.once('error', stop);
      tunnel.once('exit', stop);
      tunnel.stderr.on('data', data => {
        if (/429|Too Many Requests/i.test(data)) reason = 'rate limit';
        else if (/timeout|timed out/i.test(data)) reason = 'timeout';
        else if (/failed to request quick tunnel/i.test(data)) reason = 'tunnel request failed';
        const url = String(data).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
        if (url) { clearTimeout(timer); resolve(url[0]); }
      });
    });
    let lastStatus;
    for (let i = 0; i < 20 && !interrupted; i++) {
      try {
        const res = await fetch(address + route, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000), body: '{}'
        });
        if (res.status === 401) return address + route;
        lastStatus = res.status;
      } catch (error) { lastStatus = error.cause?.code ?? 'timeout'; }
      await sleep(1500);
    }
    throw new Error('Tunnel unavailable for signature checks · ' + lastStatus);
  }

  async function exercise(mid, cents, reason) {
    check(!interrupted, 'Stop requested');
    const { token } = await api('POST', '/v1/simulate/authorize', {
      pan: card.pan, descriptor: 'KADO ASA', amount: cents, billing_currency: 'USD',
      mcc: '5734', merchant_acceptor_id: mid, status: 'AUTHORIZATION'
    });
    check(token && !sent.has(token), 'Expected a unique authorization token');
    sent.add(token);
    const tx = await api('GET', '/v1/transactions/' + token);
    check(tx.token === token && tx.card_token === card.token, 'Unrelated transaction');
    if (tx.status === 'PENDING') pending.add(token);
    const auth = tx.events.filter(e => e.type === 'AUTHORIZATION');
    const event = auth[0];
    const decision = decisions.get(token);
    console.log('Sandbox decision', mid, cents, decision?.reason ?? 'NO_CALLBACK',
      tx.status, tx.result, event?.detailed_results, event?.decision_made_by ?? '-');
    check(auth.length === 1 && tx.merchant.acceptor_id.trim() === mid &&
      event.amounts.cardholder.amount === cents && event.amounts.cardholder.currency === 'USD' &&
      event.amounts.merchant.amount === cents && event.amounts.merchant.currency === 'USD', 'Data mismatch');
    check(decision?.reason === reason && decision.mid === mid && decision.amount === cents &&
      (clearing || decision.at === at), 'Unconfirmed Cardo decision');
    // ASA responses are translated into transaction results by Lithic.
    const [expected, detail] = decision.result === 'VELOCITY_EXCEEDED'
      ? ['USER_TRANSACTION_LIMIT', 'CARD_SPEND_LIMIT_EXCEEDED']
      : decision.result === 'INSUFFICIENT_FUNDS' ? ['DECLINED', 'INSUFFICIENT_FUNDS'] : [decision.result, decision.result];
    check((!event.decision_made_by || event.decision_made_by === 'CUSTOMER_ENDPOINT') &&
      event.rule_results.length === 0 && tx.result === expected && event.result === expected &&
      event.detailed_results.length === 1 && event.detailed_results[0] === detail &&
      tx.status === (reason === 'APPROVED' ? 'PENDING' : 'DECLINED'), 'Result differs from the signed decision');
    return { token, authorizationToken: event.token, cardToken: card.token, merchantId: mid };
  }

  async function main() {
    await preflight();
    console.log('Isolated Lithic sandbox');
    const { secret } = await api('GET', '/v1/auth_stream/secret');
    server = asaServer({ path: route, secret, currentCard: () => card?.token, store, clock: clearing?.clock ?? (() => at),
      decisions, report: console.error });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    // Retry only the disposable tunnel, before creating any card or authorization.
    for (let attempt = 1; attempt <= 2; attempt++) {
      try { target = await publish(server.address().port); break; }
      catch (error) {
        if (attempt === 2 || interrupted || !error.message.startsWith('Tunnel unavailable')) throw error;
        if (tunnel?.pid && tunnel.exitCode === null && tunnel.signalCode === null) {
          const ended = once(tunnel, 'exit');
          tunnel.kill();
          await ended;
        }
      }
    }
    card = await api('POST', '/v1/cards', { type: 'VIRTUAL', state: 'OPEN', memo }, run);
    check(card.token && card.pan && card.state === 'OPEN', 'Could not issue the temporary card');
    const selected = clearing?.merchantId ?? editor;
    if (ledger) {
      ledger.createAccount({ accountId: run, cardToken: card.token, openingCents: 3000 });
      for (const merchantId of [editor, music]) ledger.createPermission({
        cardToken: card.token, merchantId, firstPaidAt: '2026-01-31T12:00:00Z', totalMonths: 3, maxCents: 2000
      });
    } else if (clearing) await clearing.register(card.token, selected);
    else for (const merchantId of [editor, music]) store.create({
      cardToken: card.token, merchantId, firstPaidAt: '2026-01-31T12:00:00Z',
      totalMonths: merchantId === editor ? 3 : null, maxCents: 2000
    });
    await preflight();
    check(!interrupted, 'Stop requested');
    enrolling = true;
    await api('POST', endpoint, { type, url: target });
    const enrolled = await api('GET', status);
    check(enrolled.enrolled && enrolled.url === target, 'Enrollment unconfirmed');
    await exercise(selected, 2001, 'PRICE_LIMIT');
    const reference = await exercise(selected, 2000, 'APPROVED');
    await exercise(selected, 2000, 'CYCLE_RESERVED');
    if (ledger) {
      await exercise(music, 2000, 'INSUFFICIENT_FUNDS');
      await exercise(music, 1000, 'APPROVED');
      const { availableCents, heldCents } = ledger.getAccount(run);
      check(availableCents === 0 && heldCents === 3000, 'Card balance does not reconcile');
      check(!interrupted && reference.authorizationToken, 'Cannot start clearing');
      submitted = reference.token;
      pending.delete(submitted);
      const tx = await simulateClearing(api, reference);
      const result = store.settle(tx, reference, at);
      const account = ledger.getAccount(run);
      check(result.coveredCents === 2000 && account.bookCents === 1000 &&
        account.heldCents === 1000 && account.availableCents === 0, 'Settlement does not reconcile');
      console.log('SETTLED Editor USD 20 · Music USD 10 pending · USD 0 available');
      return;
    }
    if (clearing) {
      check(!interrupted && reference.authorizationToken, 'Cannot start clearing');
      await clearing.beforeClearing?.(reference);
      submitted = reference.token;
      pending.delete(submitted);
      const result = await clearAndReconcile(api, clearing.bridge, reference, clearing.clock);
      await clearing.onSettled?.(result);
      console.log('Settlement and clearing matched.');
      return result;
    }
    at = '2026-03-31T12:00:00Z';
    await exercise(editor, 2000, 'APPROVED');
    at = '2026-04-30T12:00:00Z';
    await exercise(editor, 2000, 'EXPIRED');
    await exercise(music, 2000, 'APPROVED');
  }

  async function cleanup() {
    const errors = [];
    async function tryStep(action) {
      try { await action(); } catch (e) { errors.push(e.message); }
    }
    if (enrolling) await tryStep(async () => {
      const current = await api('GET', status);
      if (current.enrolled) {
        check(current.url === target, 'URL mismatch. No change made');
        await api('DELETE', status);
      }
      const final = await api('GET', status);
      check(final.enrolled === false && !final.url, 'ASA removal could not be verified');
      console.log('ASA enrollment removed');
    });
    if (server?.listening) await tryStep(() => { server.close(); server.closeAllConnections(); });
    if (tunnel?.pid && tunnel.exitCode === null && tunnel.signalCode === null) await tryStep(async () => {
      const ended = once(tunnel, 'exit');
      tunnel.kill();
      await ended;
    });
    if (!clearing) await tryStep(() => (ledger || store).close());
    if (card?.token) {
      await tryStep(async () => {
        const txs = await api('GET', '/v1/transactions?page_size=100');
        for (const tx of txs.data.filter(t => t.card_token === card.token && t.status === 'PENDING' && t.token !== submitted))
          pending.add(tx.token);
      });
      for (const token of pending) await tryStep(() => api('POST', '/v1/simulate/void', { token }));
      await tryStep(async () => {
        const closed = await api('PATCH', '/v1/cards/' + card.token, { state: 'CLOSED' });
        check(closed.state === 'CLOSED' && closed.token === card.token, 'Card not closed');
        console.log('Card closed');
      });
      if (pending.size) await tryStep(async () => {
        for (let i = 0; i < 18 && pending.size; i++) {
          await sleep(5000);
          const txs = await api('GET', '/v1/transactions?page_size=100');
          for (const t of txs.data) if (t.card_token === card.token && t.status === 'VOIDED' &&
              t.amount === 0) pending.delete(t.token);
        }
        check(!pending.size, 'Reversals require verification');
        console.log('Reversals verified');
      });
    }
    if (errors.length) throw new Error(errors.join(' · '));
  }

  const interrupt = () => { interrupted = true; };
  const signals = ['SIGINT', 'SIGTERM'];
  for (const signal of signals) process.on(signal, interrupt);
  try {
    return await main();
  } finally {
    try { await cleanup(); }
    finally {
      for (const signal of signals) process.off(signal, interrupt);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await execute(undefined, process.argv.includes('--shared')); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
