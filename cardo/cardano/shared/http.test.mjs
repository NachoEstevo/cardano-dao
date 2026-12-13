import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { sharedHandler } from './http.js';

async function client(t, load, network = 'Preprod', route) {
  let handler;
  const server = createServer((req, res) => handler(req, res).catch(error => res.destroy(error)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const { port } = server.address();
  handler = sharedHandler(port, network, load, route);

  return (body, { method = 'POST', headers, path = '/api/shared', raw = body === undefined ? undefined : JSON.stringify(body) } = {}) =>
    new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method, headers: {
        ...(method === 'POST' && { Origin: 'http://127.0.0.1:' + port, 'Content-Type': 'application/json' }),
        ...headers
      } }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, headers: res.headers, data: JSON.parse(Buffer.concat(chunks)) });
          } catch (error) {
            reject(error);
          }
        });
      });
      req.on('error', reject);
      req.end(raw);
    });
}

const idleSession = (id, network) => ({
  async refresh() {},
  snapshot: () => ({ id, network, revision: 0, actions: [] }),
  async act() { assert.fail('La sesión no debe ejecutar acciones.'); }
});

test('la consulta previa de Lace devuelve saldo sin emitir una solicitud de firma', async t => {
  const send = await client(t, async (network, id) => ({
    async refresh() {},
    snapshot: () => ({ id, network, revision: 0, actions: ['inspect', 'create'] }),
    async act({ action }) {
      assert.equal(action, 'inspect');
      return { available: 23000000, address: 'addr_test1fixture' };
    }
  }), 'preprod');
  const { data: { id } } = await send({ action: 'open' });
  const check = await send({ id, action: 'inspect', revision: 0 });
  assert.equal(check.status, 200);
  assert.deepEqual(check.data, { available: 23000000, address: 'addr_test1fixture' });
  assert.equal((await send({ id, action: 'open' })).data.revision, 0);
});

test('GET solo informa la red y los POST inválidos quedan fuera de la sesión', async t => {
  const send = await client(t, async () => assert.fail('No debe cargar sesiones.'));
  const read = await send(undefined, { method: 'GET' });
  assert.equal(read.status, 200);
  assert.deepEqual(read.data, { network: 'Preprod' });
  assert.equal(read.headers['cache-control'], 'no-store');
  assert.equal((await send(undefined, { method: 'GET', headers: { Origin: 'https://example.test' } })).status, 403);
  assert.equal((await send({ action: 'open' }, { headers: { Host: 'example.test' } })).status, 403);
  assert.equal((await send({ action: 'open' }, { headers: { Origin: 'https://example.test' } })).status, 403);
  assert.equal((await send({ action: 'open' }, { headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await send(undefined, { raw: '{' })).status, 400);
  assert.equal((await send([])).status, 400);
  assert.equal((await send({ action: 'x'.repeat(131_072) })).status, 413);
  assert.equal((await send(undefined, { raw: 'x'.repeat(131_073), headers: { 'Transfer-Encoding': 'chunked' } })).status, 413);
  assert.equal((await send({ action: 'open', id: '../unknown' })).status, 410);
});

test('a custom route replaces the default route for that handler', async t => {
  const send = await client(t, async () => assert.fail('GET must not load a session.'), 'preprod', '/api/account');
  const configured = await send(undefined, { method: 'GET', path: '/api/account' });
  assert.equal(configured.status, 200);
  assert.deepEqual(configured.data, { network: 'preprod' });
  const original = await send(undefined, { method: 'GET' });
  assert.equal(original.status, 404);
  assert.deepEqual(original.data, { error: 'Route not found.' });
});

test('evicting an idle session closes its resources once', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const closed = [];
  const send = await client(t, async (network, id, { create }) => create ? {
    ...idleSession(id, network),
    close() { closed.push(id); }
  } : null);
  const { data: first } = await send({ action: 'open' });
  t.mock.timers.tick(3_600_000);
  const { data: next } = await send({ action: 'open' });
  assert.notEqual(next.id, first.id);
  assert.deepEqual(closed, [first.id]);
  assert.equal((await send({ action: 'open', id: first.id })).status, 410);
  assert.deepEqual(closed, [first.id]);
});

test('open crea y restaura por UUID sin ejecutar act', async t => {
  const stored = new Map();
  const calls = [];
  const load = async (network, id, options) => {
    calls.push({ network, id, ...options });
    if (options.create) stored.set(id, idleSession(id, network));
    return stored.get(id) ?? null;
  };
  const send = await client(t, load);
  const opened = await send({ action: 'open' }, { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  const { id } = opened.data;
  assert.equal(opened.status, 200);
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(await send({ action: 'open', id }).then(reply => reply.data), opened.data);

  const afterRestart = await client(t, load);
  assert.deepEqual(await afterRestart({ action: 'open', id }).then(reply => reply.data), opened.data);
  const unknown = randomUUID();
  assert.equal((await afterRestart({ action: 'open', id: unknown })).status, 410);
  assert.deepEqual(calls, [
    { network: 'Preprod', id, create: true }, { network: 'Preprod', id, create: false },
    { network: 'Preprod', id: unknown, create: false }
  ]);
});

test('una segunda petición concurrente recibe 409 y no repite la operación', async t => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let committed = 0;
  const send = await client(t, async (network, id) => ({
    async refresh() {},
    snapshot: () => ({ id, network, revision: committed, actions: ['fund'] }),
    async act() {
      entered.resolve();
      await release.promise;
      committed++;
    }
  }));
  const { data } = await send({ action: 'open' });
  const first = send({ action: 'fund', id: data.id, revision: data.revision });
  await Promise.race([entered.promise, first.then(() => assert.fail('El fondeo no quedó en curso.'))]);
  try {
    assert.equal((await send({ action: 'fund', id: data.id, revision: data.revision })).status, 409);
  } finally {
    release.resolve();
  }
  assert.equal((await first).data.revision, 1);
  assert.equal((await send({ action: 'fund', id: data.id, revision: data.revision })).status, 409);
  assert.equal(committed, 1);
});

test('compara la revisión y la disponibilidad después de refrescar', async t => {
  let revision = 0;
  let changed = false;
  const send = await client(t, async (network, id) => ({
    async refresh() { if (changed) revision = 1; },
    snapshot: () => ({ id, network, revision, actions: revision ? ['revoke'] : ['authorize'] }),
    async act() { assert.fail('No debe actuar con una revisión vieja o una acción inválida.'); }
  }));
  const { data } = await send({ action: 'open' });
  changed = true;
  assert.equal((await send({ action: 'authorize', id: data.id, revision: 0 })).status, 409);
  const current = await send({ action: 'open', id: data.id });
  assert.equal(current.data.revision, 1);
  assert.equal((await send({ action: 'authorize', id: data.id, revision: 1 })).status, 422);
});

test('devuelve la cotización y conserva el hash si queda incierto un submit', async t => {
  let pendingHash;
  let revision = 0;
  const quote = { cbor: 'a0', hash: 'f'.repeat(64), fee: 183_000, expiresAt: 1_797_000_000_000 };
  const send = await client(t, async (network, id) => ({
    async refresh() {},
    snapshot: () => ({ id, network, revision, pendingHash, actions: pendingHash ? ['confirm'] : ['fund'] }),
    async act(body) {
      if (body.action === 'fund') {
        assert.deepEqual(body.wallet, { changeAddress: 'aabb' });
        return quote;
      }
      if (body.action === 'submit') {
        assert.equal(body.hash, quote.hash);
        assert.equal(body.witness, 'a0');
        pendingHash = quote.hash;
        revision++;
        throw new Error('Error interno del proveedor');
      }
      assert.equal(body.action, 'confirm');
      pendingHash = undefined;
      revision++;
    }
  }));
  const { data: { id } } = await send({ action: 'open' });
  const prepared = await send({ action: 'fund', id, revision: 0, wallet: { changeAddress: 'aabb' } });
  assert.equal(prepared.status, 201);
  assert.deepEqual(prepared.data, quote);
  const pending = await send({ action: 'submit', id, revision: 0, hash: quote.hash, witness: 'a0' });
  assert.equal(pending.status, 202);
  assert.equal(pending.data.pendingHash, quote.hash);
  assert.equal((await send({ action: 'open', id })).status, 202);
  const confirmed = await send({ action: 'confirm', id, revision: pending.data.revision });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.data.pendingHash, undefined);
});

test('expone solo los mensajes de error declarados públicos', async t => {
  const send = await client(t, async (network, id) => ({
    async refresh() {},
    snapshot: () => ({ id, network, revision: 0, actions: ['fund', 'revoke'] }),
    async act({ action }) {
      const error = new Error('Detalle interno del proveedor');
      if (action === 'fund') error.publicMessage = 'Insufficient balance.';
      throw error;
    }
  }));
  const { data: { id } } = await send({ action: 'open' });
  const safe = await send({ action: 'fund', id, revision: 0 });
  assert.equal(safe.status, 422);
  assert.deepEqual(safe.data, { error: 'Insufficient balance.' });
  const generic = await send({ action: 'revoke', id, revision: 0 });
  assert.equal(generic.status, 500);
  assert.deepEqual(generic.data, { error: 'Could not complete the operation. Check its status before retrying.' });
});

test('el tope de sesiones bloquea altas sin interrumpir una sesión existente', async t => {
  const send = await client(t, async (network, id) => idleSession(id, network));
  const { data: { id } } = await send({ action: 'open' });
  for (let index = 1; index < 32; index++) assert.equal((await send({ action: 'open' })).status, 200);
  assert.equal((await send({ action: 'open' })).status, 429);
  assert.equal((await send({ action: 'open', id })).status, 200);
});
