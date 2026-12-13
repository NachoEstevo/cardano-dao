import { randomUUID } from 'node:crypto';

// The card account runs without a compiled Aiken blueprint.
const loadSession = (...args) => import('./session.js').then(module => module.loadSession(...args));

const endpoint = '/api/shared';
const sessionLimit = 32;
const sessionIdleMs = 3_600_000;
const requestLimit = 131_072;
const sessionId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const conflict = { error: 'The session changed. Refresh to see the latest state.' };
const expired = { error: 'The session expired. Start a new session.' };

export function sharedHandler(port, network, load = loadSession, route = endpoint) {
  const host = '127.0.0.1:' + port;
  const origin = 'http://' + host;
  const sessions = new Map();

  return async (req, res) => {
    const reply = (status, body, headers) => res.writeHead(status, {
      'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers
    }).end(JSON.stringify(body));
    const rejectSize = () => reply(413, { error: 'The request is too large.' }, { Connection: 'close' });

    if (req.url !== route) return reply(404, { error: 'Route not found.' });
    if (req.headers.host !== host ||
        (req.headers.origin !== origin && (req.method !== 'GET' || req.headers.origin !== undefined)))
      return reply(403, { error: 'Open the local Cardo app to continue.' });
    if (req.method === 'GET') return reply(200, { network });
    if (req.method !== 'POST') return reply(405, { error: 'Method not allowed.' }, { Allow: 'GET, POST' });
    if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json')
      return reply(415, { error: 'Send the request as JSON.' });
    if (Number(req.headers['content-length']) > requestLimit) return rejectSize();

    const chunks = [];
    let size = 0;
    let body;
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > requestLimit) return rejectSize();
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
    } catch {
      return reply(400, { error: 'Invalid request.' });
    }
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.action !== 'string' || !body.action)
      return reply(400, { error: 'Invalid action.' });

    const { action } = body;
    const create = action === 'open' && body.id == null;
    if (!create && (typeof body.id !== 'string' || !sessionId.test(body.id))) return reply(410, expired);
    const id = create ? randomUUID() : body.id;
    const now = Date.now();
    for (const [token, entry] of sessions) {
      if (!entry.busy && now - entry.touched >= sessionIdleMs) {
        entry.session?.close?.();
        sessions.delete(token);
      }
    }

    let entry = sessions.get(id);
    if (entry?.busy) return reply(409, conflict);
    if (!entry) {
      if (sessions.size >= sessionLimit) return reply(429, { error: 'Too many open sessions.' });
      entry = { touched: now };
      sessions.set(id, entry);
    }

    entry.busy = true;
    const sendSnapshot = (snapshot = entry.session.snapshot()) => reply(snapshot.pendingHash ? 202 : 200, snapshot);
    try {
      entry.session ??= await load(network, id, { create });
      if (!entry.session) return reply(410, expired);
      await entry.session.refresh();
      const snapshot = entry.session.snapshot();
      if (action === 'open') return sendSnapshot(snapshot);
      if (body.revision !== snapshot.revision) return reply(409, conflict);
      if (action !== 'submit' && !snapshot.actions.includes(action))
        return reply(422, { error: 'This action is no longer available.' });

      const quote = await entry.session.act(body);
      if (action === 'inspect') return reply(200, quote);
      return quote ? reply(201, quote) : sendSnapshot();
    } catch (error) {
      const snapshot = entry.session?.snapshot();
      if (snapshot?.pendingHash) return sendSnapshot(snapshot);
      if (typeof error?.publicMessage === 'string' && error.publicMessage)
        return reply(422, { error: error.publicMessage });
      return reply(500, { error: 'Could not complete the operation. Check its status before retrying.' });
    } finally {
      if (!entry.session) sessions.delete(id);
      else {
        entry.busy = false;
        entry.touched = Date.now();
      }
    }
  };
}
