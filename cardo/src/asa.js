import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

// Verify the raw bytes before parsing. The signing timestamp is real even when
// a test advances the subscription calendar.
function signed(headers, body, key) {
  const id = headers['webhook-id'];
  const time = headers['webhook-timestamp'];
  if (!id || !/^\d+$/.test(time) || Math.abs(Date.now() / 1000 - Number(time)) > 300) return false;
  const expected = createHmac('sha256', key).update(id + '.' + time + '.').update(body).digest('base64');
  return (headers['webhook-signature'] ?? '').split(' ').some(value => {
    const signature = Buffer.from(value);
    const actual = Buffer.from('v1,' + expected);
    return signature.length === actual.length && timingSafeEqual(signature, actual);
  });
}

export function asaServer({ path, secret, currentCard, store, clock, decisions, report }) {
  if (!secret?.startsWith('whsec_') || Buffer.from(secret.slice(6), 'base64').length < 16)
    throw new Error('Missing ASA signing key');
  const key = Buffer.from(secret.slice(6), 'base64');
  return createServer({ requestTimeout: 5000, headersTimeout: 5000 }, async (req, res) => {
    if (req.method !== 'POST' || req.url !== path) return res.writeHead(404).end();
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 65536) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      const raw = Buffer.concat(chunks);
      if (!signed(req.headers, raw, key)) return res.writeHead(401).end();
      const body = JSON.parse(raw);
      const cardToken = currentCard();
      const mid = typeof body.merchant?.acceptor_id==='string' ? body.merchant.acceptor_id.trim() : '';
      const amount = body.amounts?.cardholder;
      if (body.event_type !== 'card_authorization.approval_request' ||
          body.status !== 'AUTHORIZATION' || !cardToken || body.card?.token !== cardToken ||
          typeof body.token!=='string' || !body.token.trim()) {
        report?.('Signed event outside the expected scope or schema');
        return res.writeHead(422).end();
      }
      // A signed request for this test card needs a decision. A transport
      // error could instead select a program-level fallback at the issuer.
      const reply = result => res.writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ result }));
      if (!mid || !Number.isSafeInteger(amount?.amount) ||
          amount.amount <= 0 || amount.currency !== 'USD' || amount.amount !== body.amount ||
          body.amounts.merchant?.currency !== 'USD' || body.amounts.merchant.amount !== amount.amount) {
        return reply('UNAUTHORIZED_MERCHANT');
      }
      const prior = decisions.get(body.token);
      if (prior) {
        if (prior.mid !== mid || prior.cardToken !== cardToken) return res.writeHead(409).end();
        if (prior.amount !== amount.amount) return res.writeHead(400).end();
        return reply(prior.result);
      }
      const at = clock();
      const { approved, reason } = store.get(cardToken, mid) ? store.authorize({
        id: body.token, cardToken, merchantId: mid, at, currency: 'USD', amountCents: amount.amount
      }) : { approved: false, reason: 'UNAUTHORIZED_MERCHANT' };
      const result = approved ? 'APPROVED' : reason === 'INSUFFICIENT_FUNDS' ? reason
        : ['CYCLE_PAID', 'CYCLE_RESERVED', 'PRICE_LIMIT'].includes(reason)
          ? 'VELOCITY_EXCEEDED' : 'UNAUTHORIZED_MERCHANT';
      decisions.set(body.token, { at, mid, cardToken, amount: amount.amount, reason, result });
      return reply(result);
    } catch {
      report?.('Could not process the event');
      res.writeHead(400).end();
    }
  });
}
