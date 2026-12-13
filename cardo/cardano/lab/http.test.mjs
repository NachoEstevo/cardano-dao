import { Readable } from 'node:stream';
import assert from 'node:assert/strict';
import test from 'node:test';
import { labHandler } from './http.js';

function client(handler) {
  return async (body, origin = 'http://127.0.0.1:4184') => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST', url: '/api/lab/session',
      headers: { host: '127.0.0.1:4184', origin, 'content-type': 'application/json' }
    });
    let reply;
    await handler(req, { writeHead: status => ({ end: raw => { reply = { status, data: JSON.parse(raw) }; } }) });
    return reply;
  };
}

test('solo el cliente local puede operar la sesión y nunca recibe claves', async () => {
  const send = client(labHandler(4184));
  assert.equal((await send({ action: 'open' }, 'https://example.org')).status, 403);
  assert.equal((await send({ action: 'open', id: 'unknown' })).status, 410);
  assert.equal((await send({ action: 'x'.repeat(1100) })).status, 413);
  const { data } = await send({ action: 'open' });
  assert.equal(data.yaci, false);
  assert.ok(!JSON.stringify(data).includes('privateKey'));
  assert.equal((await send({ action: 'collect', id: data.id, revision: data.revision })).status, 422);
});

test('una pestaña conserva el fondeo, los reintentos se rechazan y las sesiones quedan aisladas', async () => {
  const send = client(labHandler(4184));
  const { data: { id, revision } } = await send({ action: 'open' });
  const fund = () => send({ action: 'fund', id, revision });
  const replies = await Promise.all([fund(), fund()]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
  assert.equal((await fund()).status, 409);
  const { data: resumed } = await send({ action: 'open', id });
  assert.equal(resumed.stage, 'funded');
  assert.equal(resumed.events.filter(e => e.kind === 'funded').length, 1);
  assert.equal((await send({ action: 'open' })).data.stage, 'ready');
  assert.equal((await send({ action: 'reset', id, revision: resumed.revision })).data.stage, 'ready');
  assert.equal((await send({ action: 'cancel', id, revision: resumed.revision })).status, 409);
});

test('un envío incierto conserva su hash aunque un cliente intente reiniciar', async () => {
  let pendingHash;
  const send = client(labHandler(4184, true, async () => ({
    refresh() {},
    snapshot: () => ({ actions: pendingHash ? ['confirm'] : ['fund'], cycles: [], pendingHash }),
    act(action) {
      if (action === 'fund') {
        pendingHash = 'a'.repeat(64);
        throw new Error('Transporte interrumpido');
      }
      assert.equal(action, 'confirm');
      pendingHash = undefined;
    }
  })));
  const { data: { id, revision } } = await send({ action: 'open' });
  const pending = await send({ id, revision, action: 'fund' });
  assert.equal(pending.status, 202);
  assert.equal((await send({ id, revision: pending.data.revision, action: 'reset' })).status, 409);
  const { data: resumed } = await send({ id, action: 'open' });
  assert.equal(resumed.pendingHash, 'a'.repeat(64));
  assert.equal((await send({ id, revision: resumed.revision, action: 'confirm' })).status, 200);
});

test('cambiar de ventana entre la pantalla y el clic no cobra el ciclo siguiente', async () => {
  let tick = 0;
  const send = client(labHandler(4184, true, async () => ({
    refresh() { tick++; },
    snapshot() {
      return { actions: ['collect'], cycles: (tick < 2 ? ['available', 'future'] : ['expired', 'available']).map(status => ({ status })) };
    },
    act() { assert.fail('no debe enviar una transacción'); }
  })));
  const { data: { id, revision } } = await send({ action: 'open' });
  assert.equal((await send({ id, revision, action: 'collect' })).status, 409);
  const { data } = await send({ action: 'open', id });
  assert.equal(data.cycles[1].status, 'available');
  assert.ok(data.revision > revision);
});
