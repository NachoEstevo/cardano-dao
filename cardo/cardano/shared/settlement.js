import assert from 'node:assert/strict';
import { CML } from '@lucid-evolution/lucid';
import { query } from '../preprod-index.js';

export async function reachedSlot(lucid, time, lookup = query) {
  const [tip] = await lookup('tip', undefined, process.env.KOIOS_PREPROD_API_KEY);
  return Number.isSafeInteger(tip?.abs_slot) && tip.abs_slot >= lucid.unixTimeToSlot(time);
}

export async function spentInputs(refs, lookup = query) {
  if (!refs.length) return [];
  const rows = await lookup('utxo_info', { _utxo_refs: refs, _extended: false }, process.env.KOIOS_PREPROD_API_KEY);
  const spent = [];
  for (const r of refs) {
    const found = rows.filter(u => u.tx_hash + '#' + u.tx_index === r);
    if (found.length !== 1 || typeof found[0].is_spent !== 'boolean') throw Error('The indexer did not return a complete spend status');
    if (found[0].is_spent) spent.push(r);
  }
  return spent;
}

// A negative lookup alone is inconclusive. Wait for TTL and check inputs and history again.
export async function expired(intent, now, lookup = query) {
  if (now < intent.expiresAt) return false;
  const body = CML.Transaction.from_cbor_hex(intent.cbor).body();
  assert.equal(CML.hash_transaction(body).to_hex(), intent.hash);
  const token = process.env.KOIOS_PREPROD_API_KEY;
  const [tip] = await lookup('tip', undefined, token);
  if (!Number.isSafeInteger(tip?.abs_slot) || body.ttl() == null || BigInt(tip.abs_slot) < body.ttl() ||
      !Number.isSafeInteger(tip.block_time) || Math.abs(now - tip.block_time * 1000) > 120000) return false;
  const inputs = body.inputs();
  const refs = Array.from({ length: inputs.len() }, (_, i) => {
    const input = inputs.get(i);
    return input.transaction_id().to_hex() + '#' + input.index();
  });
  if (!refs.length) return false;
  const spent = await spentInputs(refs, lookup);
  if (spent.length && BigInt(tip.abs_slot) < body.ttl() + 60n) return false;
  if ((await lookup('tx_cbor', { _tx_hashes: [intent.hash] }, token)).length) return false;
  return spent.length ? 'conflict' : 'expired';
}
