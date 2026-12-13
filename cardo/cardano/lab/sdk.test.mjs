import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { createKado } from '../../web/kado-sdk.js';
import { labHandler } from './http.js';

async function startHttp(t) {
  let handler;
  const server = createServer((req, res) => handler(req, res)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));
  const { port } = server.address();
  handler = labHandler(port);
  return 'http://127.0.0.1:' + port;
}

test('el SDK en Node opera contra HTTP y devuelve el snapshot entero', async t => {
  const baseUrl = await startHttp(t);
  const kado = createKado({ baseUrl });
  const opened = await kado.start();
  assert.equal(opened.stage, 'ready');
  assert.deepEqual(opened.actions, ['fund']);
  assert.equal(opened.price, 3_000_000);
  assert.equal(opened.cycles.length, 2);

  const funded = await kado.act('fund');
  assert.equal(funded.id, opened.id);
  assert.equal(funded.revision, opened.revision + 1);
  assert.ok(funded.events.some(event => event.kind === 'funded'));
  assert.deepEqual(await createKado({ baseUrl }).resume(opened.id), funded);

  const cancelled = await kado.act('cancel');
  assert.equal(cancelled.cycles[1].status, 'cancelled');
  const collected = await kado.act('collect');
  assert.equal(collected.cycles[0].status, 'paid');
  assert.equal(collected.stage, 'finished');
});

test('un cliente con revisión vieja debe actualizar antes de solicitar otra acción', async t => {
  const baseUrl = await startHttp(t);
  const first = createKado({ baseUrl });
  const second = createKado({ baseUrl });
  const { id } = await first.start();
  await second.resume(id);
  await first.act('fund');

  await assert.rejects(second.act('fund'), { status: 409 });
  await assert.rejects(second.act('cancel'), /Resume the Cardo session/);
  const updated = await second.resume(id);
  assert.equal(updated.events.filter(event => event.kind === 'funded').length, 1);
  assert.equal((await second.act('cancel')).cycles[1].status, 'cancelled');
  await assert.rejects(second.resume('missing'), { status: 410 });
});

test('un POST sin respuesta se envía una vez y requiere recuperar el estado', async () => {
  const id = 'session';
  const calls = [];
  const snapshot = { id, revision: 0, stage: 'ready', actions: ['fund'] };
  const kado = createKado({
    baseUrl: 'http://127.0.0.1:4184',
    fetch: async (url, options) => {
      assert.equal(String(url), 'http://127.0.0.1:4184/api/lab/session');
      assert.equal(options.method, 'POST');
      assert.equal(options.redirect, 'error');
      const body = JSON.parse(options.body);
      calls.push(body);
      if (body.action === 'fund') throw new TypeError('socket closed');
      return Response.json(snapshot);
    }
  });

  const opened = await kado.start();
  opened.id = 'otro';
  opened.revision = 42;
  const funding = kado.act('fund');
  await assert.rejects(kado.act('fund'), /in progress/);
  await assert.rejects(funding, /Unable to reach Cardo/);
  await assert.rejects(kado.act('fund'), /Resume the Cardo session/);
  assert.deepEqual(calls, [{ action: 'open' }, { id, revision: 0, action: 'fund' }]);
});

test('el snapshot HTTP 202 actualiza la revisión y permite consultar el mismo hash', async () => {
  const id = 'pending';
  const pending = { id, revision: 1, pendingHash: 'known-hash', actions: ['confirm'] };
  const kado = createKado({
    baseUrl: 'http://127.0.0.1:4185',
    fetch: async (_, options) => {
      const body = JSON.parse(options.body);
      if (body.action === 'open') return Response.json({ id, revision: 0 });
      if (body.action === 'fund') return Response.json(pending, { status: 202 });
      assert.deepEqual(body, { id, revision: 1, action: 'confirm' });
      return Response.json({ id, revision: 2, stage: 'funded' });
    }
  });

  await kado.start();
  assert.deepEqual(await kado.act('fund'), pending);
  assert.equal((await kado.act('confirm')).stage, 'funded');
});
