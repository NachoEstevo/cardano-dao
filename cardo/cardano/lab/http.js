import { randomUUID } from 'node:crypto';
import { createSession } from './session.js';
import { verifyProof } from './verify.js';

// Each tab owns an in-memory emulator. A stale request must never spend a
// different cycle, even when the same button becomes available again.
export function labHandler(port, yaci = false, start = createSession) {
  const sessions = new Map();
  const host = '127.0.0.1:' + port;
  let verification;
  return async (req, res) => {
    const reply = (status, data) => res.writeHead(status, {
      'Content-Type': 'application/json', 'Cache-Control': 'no-store'
    }).end(JSON.stringify(data));
    if (req.method !== 'POST' || req.headers.host !== host ||
        req.headers.origin !== 'http://' + host || req.headers['content-type'] !== 'application/json')
      return reply(403, { error: 'Use the local Cardo app.' });
    const chunks = [];
    let size = 0;
    let body;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1024) return reply(413, { error: 'Request too large.' });
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      return reply(400, { error: 'Invalid request.' });
    }
    if (req.url === '/api/lab/proof') {
      try {
        verification ??= verifyProof().finally(() => { verification = undefined; });
        return reply(200, { steps: await verification });
      } catch {
        return reply(502, { error: 'Unable to verify the full Preprod proof. Try again.' });
      }
    }
    if (req.url !== '/api/lab/session' || typeof body?.action !== 'string')
      return reply(400, { error: 'Invalid action.' });
    let { id, action, revision } = body;
    const now = Date.now();
    for (const [token, entry] of sessions)
      if (!entry.busy && now - entry.touched > 3_600_000) sessions.delete(token);
    if (action === 'open' && id == null) {
      if (sessions.size >= 32) return reply(429, { error: 'Too many open sessions.' });
      id = randomUUID();
      sessions.set(id, { revision: 0, touched: now });
    }
    const entry = sessions.get(id);
    if (!entry) return reply(410, { error: 'The local session expired. Start another demo.' });
    if (entry.busy || (action !== 'open' && revision !== entry.revision))
      return reply(409, { error: 'The demo state changed. Refresh to see the latest status.' });
    entry.busy = true;
    try {
      if (action === 'reset' && entry.engine?.snapshot().pendingHash)
        return reply(409, { error: 'Confirm the pending transaction before resetting.' });
      if (!entry.engine || action === 'reset') entry.engine = await start(yaci);
      const before = entry.engine.snapshot().cycles;
      await entry.engine.refresh();
      const current = entry.engine.snapshot();
      if (current.cycles.some((cycle, i) => cycle.status !== before[i].status)) {
        entry.revision++;
        if (action !== 'open')
          return reply(409, { error: 'The Yaci cycle changed. Refresh before selecting a reserve.' });
      }
      if (action !== 'open' && action !== 'reset') {
        if (!current.actions.includes(action))
          return reply(422, { error: 'This action is no longer available.' });
        await entry.engine.act(action);
      }
      if (action !== 'open') entry.revision++;
      entry.touched = Date.now();
      return reply(200, { id, revision: entry.revision, yaci, ...entry.engine.snapshot() });
    } catch (error) {
      console.error('Cardo lab', error.name);
      if (entry.engine?.snapshot().pendingHash) {
        entry.revision++;
        return reply(202, { id, revision: entry.revision, yaci, ...entry.engine.snapshot() });
      }
      if (!entry.engine) sessions.delete(id);
      return reply(500, { error: 'Unable to complete the operation. Check its status before trying again.' });
    } finally {
      entry.busy = false;
    }
  };
}
