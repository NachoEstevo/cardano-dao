import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { settledEvent } from './asa-clearing.js';

import { listedPrice } from './catalog.js';
const review = 'Purchase unconfirmed. Check Lithic before trying again.';
const midFor = id => 'KADO' + id.toUpperCase().padEnd(11, '0');
export const cursorMid = midFor('cursor');

class PaymentError extends Error {}

async function stage(name, action) {
  try { return await action(); }
  catch (error) {
    if (error instanceof PaymentError) throw error;
    const status = Number.isInteger(error?.status) ? ' HTTP ' + error.status : '';
    throw new PaymentError(name + status + '. ' + review);
  }
}

function match(existing, input) {
  if (existing.purchaseId !== input.purchaseId || existing.merchantId !== input.merchantId ||
      existing.amountCents !== input.amountCents) throw new Error('The purchase details conflict.');
}

function previous(file, input) {
  let lines;
  try { lines = readFileSync(file, 'utf8').trim().split('\n'); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  if (lines.length !== 2) throw new Error(review);
  const [intent, result] = lines.map(line => JSON.parse(line));
  match(intent, input);
  match(result, input);
  if (result.status !== 'SETTLED' || !/^[a-f0-9]{8}$/i.test(result.reference)) throw new Error(review);
  return Object.freeze({ ...input, reference: result.reference, status: 'SETTLED' });
}

async function isolated(api, ownToken) {
  const asa = await api('GET', '/v1/responder_endpoints?type=AUTH_STREAM_ACCESS');
  const cards = await api('GET', '/v1/cards?page_size=100');
  if (asa.enrolled !== false || asa.url || cards.has_more !== false ||
      cards.data.some(c => c.state !== 'CLOSED' && (!ownToken || c.token !== ownToken)))
    throw new PaymentError('Use an isolated sandbox with ASA disabled and no other active cards.');
}

async function readTransaction(api, token, clearing = false) {
  for (let i = 0; i < (clearing ? 25 : 5); i++) {
    if (i) await sleep(clearing ? 3000 : 500);
    try {
      const tx = await api('GET', '/v1/transactions/' + token);
      if (tx.events?.length && !(clearing && tx.status === 'PENDING')) return tx;
    } catch (error) {
      if (error.status !== 404 && !(error.status >= 500)) throw error;
    }
  }
  throw new Error(review);
}

async function pay(api, input, directory) {
  const { purchaseId, merchantId, amountCents } = input;
  const key = createHash('sha256').update('kado-first:' + purchaseId).digest('hex');
  const file = directory && join(directory, key + '.jsonl');
  if (file) {
    const result = await stage('Read payment record', () => previous(file, input));
    if (result) return result;
  }
  await stage('Sandbox preflight', () => isolated(api));
  // Exclusive, durable intent before the first write. An incomplete journal
  // blocks automatic replay even after a crash or loss of the HTTP response.
  if (file) await stage('Record purchase', () =>
    writeFileSync(file, JSON.stringify(input) + '\n', { flag: 'wx', flush: true, mode: 0o600 }));
  const memo = 'Kado-first-' + key.slice(0, 12);
  const card = await stage('Card issuance', () =>
    api('POST', '/v1/cards', { type: 'VIRTUAL', state: 'OPEN', memo }, key));
  if (!card?.token) throw new PaymentError('Card issuance failed. ' + review);
  let result;
  try {
    if (!card.pan || card.state !== 'OPEN' || card.type !== 'VIRTUAL')
      throw new PaymentError('Unexpected card status. ' + review);
    await stage('Check card status', () => isolated(api, card.token));
    const mid = midFor(merchantId);
    const { token } = await stage('Authorization', () => api('POST', '/v1/simulate/authorize', {
      pan: card.pan, merchant_acceptor_id: mid, descriptor: 'KADO ' + merchantId.toUpperCase(),
      amount: amountCents, mcc: '5734', billing_currency: 'USD', status: 'AUTHORIZATION'
    }));
    if (!/^[a-f0-9]{8}-/i.test(token)) throw new PaymentError('Authorization failed. ' + review);
    const tx = await stage('Verify authorization', () => readTransaction(api, token));
    const auth = tx.events[0];
    if (tx.token !== token || tx.card_token !== card.token || tx.merchant?.acceptor_id?.trim() !== mid ||
        tx.status !== 'PENDING' || tx.result !== 'APPROVED' || tx.events.length !== 1 ||
        !auth.token || auth.type !== 'AUTHORIZATION' || auth.result !== 'APPROVED' ||
        auth.effective_polarity !== 'DEBIT' || auth.decision_made_by === 'ASA_FALLBACK_RULES' ||
        ![auth.amounts?.merchant, auth.amounts?.cardholder].every(a =>
          a?.amount === amountCents && a.currency === 'USD'))
      throw new PaymentError('Could not verify authorization. ' + review);
    await stage('Settlement', async () => {
      try {
        await api('POST', '/v1/simulate/clearing', { token, amount: amountCents });
      } catch (error) {
        if (error.status >= 400 && error.status < 500) throw error;
        // A timeout is ambiguous. Only GET can establish whether this posted.
      }
      settledEvent(await readTransaction(api, token, true), {
        token, cardToken: card.token, merchantId: mid, authorizationToken: auth.token
      }, amountCents);
    });
    result = Object.freeze({ ...input, reference: token.slice(0, 8), status: 'SETTLED' });
  } finally {
    const closed = await stage('Close card', () => api('PATCH', '/v1/cards/' + card.token, { state: 'CLOSED' }));
    if (closed?.token !== card.token || closed.state !== 'CLOSED') throw new PaymentError('Could not confirm card closure. ' + review);
  }
  if (file) await stage('Record settlement', () =>
    writeFileSync(file, JSON.stringify(result) + '\n', { flag: 'a', flush: true }));
  return result;
}

export function createFirstPayment(api, directory) {
  if (directory) mkdirSync(directory, { recursive: true, mode: 0o700 });
  const attempts = new Map();
  let tail = Promise.resolve();
  return async ({ purchaseId, merchantId, amountCents }) => {
    if (typeof purchaseId !== 'string' || !purchaseId.trim() || purchaseId.length > 160 ||
        !listedPrice(merchantId,amountCents))
      throw new Error('Invalid test purchase.');
    const input = { purchaseId, merchantId, amountCents };
    const prior = attempts.get(purchaseId);
    if (prior) {
      match(prior.input, input);
      return prior.result;
    }
    const result = tail.then(() => stage('Purchase', () => pay(api, input, directory)));
    attempts.set(purchaseId, { input, result });
    tail = result.catch(() => {});
    return result;
  };
}
