const sessionPath = '/api/lab/session';
const timeoutMs = 280_000;

export function createKado({ baseUrl, fetch: send = globalThis.fetch?.bind(globalThis) } = {}) {
  const browserOrigin = globalThis.location?.origin;
  const origin = baseUrl ?? browserOrigin;
  if (!origin) throw new TypeError('Set baseUrl to connect to the Cardo lab.');
  if (typeof send !== 'function') throw new TypeError('Cardo requires a fetch implementation.');
  const url = new URL(sessionPath, origin);
  if (!['http:', 'https:'].includes(url.protocol) || (browserOrigin && url.origin !== browserOrigin))
    throw new TypeError('Use the lab’s HTTP URL and open the page on the same origin.');

  let session;
  let busy = false;

  async function request(body) {
    if (busy) throw new Error('A Cardo operation is already in progress.');
    busy = true;
    // An uncertain response can leave the session at a different revision.
    session = undefined;
    try {
      const headers = { 'Content-Type': 'application/json' };
      // Browsers set Origin on POST. Node fetch needs it for the local server.
      if (!browserOrigin) headers.Origin = url.origin;
      let response;
      try {
        response = await send(url, {
          method: 'POST', headers, body: JSON.stringify(body),
          redirect: 'error', signal: AbortSignal.timeout(timeoutMs)
        });
      } catch (cause) {
        throw new Error('Unable to reach Cardo. Check the session status.', { cause });
      }

      const snapshot = await response.json().catch(() => undefined);
      if (!response.ok) {
        const message = typeof snapshot?.error === 'string' && snapshot.error
          ? snapshot.error : 'The Cardo lab returned HTTP ' + response.status + '.';
        throw Object.assign(new Error(message), { status: response.status });
      }

      const { id, revision } = snapshot ?? {};
      if (typeof id !== 'string' || !id.trim() || (body.id && id !== body.id) ||
          !Number.isSafeInteger(revision) || revision < 0 || (body.revision != null && revision <= body.revision))
        throw new Error('Cardo returned an invalid session state. Check the status again.');
      session = { id, revision };
      return snapshot;
    } finally {
      busy = false;
    }
  }

  return {
    async start() {
      return request({ action: 'open' });
    },
    async resume(id) {
      if (typeof id !== 'string' || !id.trim()) throw new TypeError('Provide the Cardo session ID.');
      return request({ action: 'open', id });
    },
    async act(action) {
      if (busy) throw new Error('A Cardo operation is already in progress.');
      if (!session) throw new Error('Resume the Cardo session with resume(id) or start a new one with start().');
      if (typeof action !== 'string' || !action.trim() || action === 'open')
        throw new TypeError('Choose an action listed in the Cardo session state.');
      return request({ ...session, action });
    }
  };
}

// Older integrations still import createKado from this file.
export { createKado as createCardo };
