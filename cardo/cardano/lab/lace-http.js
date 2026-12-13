import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Koios } from '@lucid-evolution/lucid';
import { query, url } from '../preprod-index.js';
import { createLaceApi, LaceError } from './lace.js';

function offerStore() {
  const dir = join(process.env.LOCALAPPDATA || homedir(), 'Kado', 'preprod');
  const file = join(dir, 'lace-lab-offer-v1.json');
  const receipts = join(dir, 'lace-lab-transactions');
  const transactionFile = hash => join(receipts, `tx-${hash}.json`);
  const referenceFile = outRef => join(receipts, `spend-${outRef}.json`);

  async function read(path) {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    }
  }

  async function save(path, data, replace = false) {
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
      if (replace) await rename(temporary, path);
      else await link(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  return {
    read: () => read(file),
    async write(offer, previousHash) {
      await mkdir(dir, { recursive: true });
      const previous = await read(file);
      if ((previous?.hash ?? null) !== previousHash) throw new Error('Another process changed the offer.');
      await save(file, offer, Boolean(previous));
    },
    async remember(record, replace = false) {
      await mkdir(receipts, { recursive: true });
      try { await save(transactionFile(record.hash), record, replace); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    },
    transaction: hash => read(transactionFile(hash)),
    async spend(outRef) {
      const reference = await read(referenceFile(outRef));
      return reference && read(transactionFile(reference.hash));
    },
    async bindSpend(outRef, hash) {
      await save(referenceFile(outRef), { hash }, true);
    }
  };
}

export function laceHandler(port, api) {
  if (!api) {
    const token = process.env.KOIOS_PREPROD_API_KEY?.trim();
    api = createLaceApi({
      provider: new Koios(url, token), read: (path, body) => query(path, body, token),
      store: offerStore(), merchantKey: process.env.KADO_LAB_MERCHANT_KEY?.trim()
    });
  }
  const host = '127.0.0.1:' + port;
  return async (req, res) => {
    const reply = (status, body) => res.writeHead(status, {
      'Content-Type': 'application/json', 'Cache-Control': 'no-store'
    }).end(JSON.stringify(body));
    if (req.method !== 'POST' || req.headers.host !== host || req.headers.origin !== 'http://' + host ||
        req.headers['content-type'] !== 'application/json')
      return reply(403, { error: 'Use Cardo Lace from the local server.' });

    let body;
    let length = 0;
    const chunks = [];
    try {
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 131_072) return reply(413, { error: 'Request too large.' });
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid request');
    } catch {
      return reply(400, { error: 'Invalid request.' });
    }

    try {
      return reply(200, await api(req.url.slice('/api/lace/'.length), body));
    } catch (error) {
      if (error instanceof LaceError) return reply(422, { error: error.message });
      const status = /^Koios HTTP (\d{3})$/.exec(error.message)?.[1];
      const stage = req.url === '/api/lace/prepare' ? 'prepare the transaction'
        : req.url === '/api/lace/status' ? 'check the status' : 'complete the operation';
      const reason = status ? 'Koios HTTP ' + status : error.name === 'TimeoutError' ? 'The request timed out'
        : /TxBuilderError/.test(error.name) ? 'Check your funds for the fee and collateral'
        : 'Check the status before trying again';
      return reply(502, { error: 'Unable to ' + stage + ' on Preprod. ' + reason + '.' });
    }
  };
}
