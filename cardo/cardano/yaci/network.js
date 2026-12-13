import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { Blockfrost, CML, Lucid, fromScriptRef, generatePrivateKey } from '@lucid-evolution/lucid';

export const network = 'Custom';
const topupAda = 100;
export const topupLovelace = BigInt(topupAda) * 1_000_000n;
const requestTimeoutMs = 8_000;

function localUrl(name, fallback) {
  let url;
  try {
    url = new URL(process.env[name] || fallback);
  } catch {
    throw new Error(`${name} must be a loopback HTTP URL`);
  }
  assert.ok(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
    && !url.username && !url.password && !url.search && !url.hash,
  `${name} must be a loopback HTTP URL without credentials or parameters`);
  return url.href.replace(/\/+$/, '');
}

class LocalBlockfrost extends Blockfrost {
  fetch(input, init = {}) {
    return super.fetch(input, { ...init, redirect: 'error' });
  }
}

export async function json(base, path, { body, pending404 = false } = {}) {
  const res = await fetch(base + path, {
    redirect: 'error', signal: AbortSignal.timeout(requestTimeoutMs),
    ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  });
  if (pending404 && res.status === 404) return undefined;
  if (!res.ok) throw new Error(`${path} returned HTTP ${res.status}`);
  return res.json();
}

export async function waitFor(description, read) {
  const deadline = Date.now() + 120_000;
  for (;;) {
    const result = await read();
    if (result) return result;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`);
    await delay(500);
  }
}

export const yaciIndexer = () => localUrl('INDEXER_URL', 'http://127.0.0.1:18080/api/v1');

export function indexedOutputs(row) {
  return (row?.outputs ?? []).map(output => ({
    txHash: row.hash, outputIndex: output.output_index, address: output.address,
    assets: Object.fromEntries(output.amount.map(({ unit, quantity }) => [unit, BigInt(quantity)])),
    datum: output.inline_datum || undefined,
    datumHash: output.inline_datum ? undefined : output.data_hash || undefined,
    scriptRef: output.script_ref ? fromScriptRef(CML.Script.from_cbor_hex(output.script_ref)) : undefined
  }));
}

export async function connectYaci() {
  const indexer = yaciIndexer();
  const admin = localUrl('YACI_ADMIN_URL', 'http://127.0.0.1:18000');
  const genesis = await json(admin, '/local-cluster/api/admin/devnet/genesis/shelley');
  const slotConfig = { zeroTime: Date.parse(genesis.systemStart), zeroSlot: 0, slotLength: genesis.slotLength * 1000 };
  assert.equal(genesis.networkId, 'Testnet', 'The Yaci genesis must use Testnet');
  const provider = new LocalBlockfrost(indexer, '', { requestTimeoutMs });
  const lucid = await Lucid(provider, network, { slotConfig });

  async function topup(amounts = [topupAda]) {
    const privateKey = generatePrivateKey();
    lucid.selectWallet.fromPrivateKey(privateKey);
    const address = await lucid.wallet().address();
    for (const adaAmount of amounts) {
      const response = await json(admin, '/local-cluster/api/addresses/topup', { body: { address, adaAmount } });
      assert.equal(response.status, true, 'Yaci rejected funding for the ephemeral wallet');
    }
    const expected = BigInt(amounts.reduce((sum, ada) => sum + ada, 0)) * 1_000_000n;
    const utxos = await waitFor('funding for the ephemeral wallet', async () => {
      const available = await provider.getUtxos(address);
      const balance = available.reduce((sum, u) => sum + u.assets.lovelace, 0n);
      return balance === expected && available.length === amounts.length && available;
    });
    utxos.sort((a, b) => Number(b.assets.lovelace > a.assets.lovelace) - Number(b.assets.lovelace < a.assets.lovelace));
    return { address, privateKey, utxos };
  }

  return { lucid, provider, topup, slotConfig, indexer, admin };
}
