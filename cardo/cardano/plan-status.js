import { datumToHash } from '@lucid-evolution/lucid';
import { committedVault } from './committed.js';
import { planTerms } from './plan.js';
import { query } from './preprod-index.js';
import { walletAddress } from './wallet-api.js';

const positive = n => Number.isSafeInteger(n) && n > 0;
const stale = () => ({ state: 'STALE', depth: 0, cycles: [] });

// Inclusion of the funding transaction and availability of each output are
// separate facts. A spent output is never evidence of a successful collection.
export async function planStatus(
  { funding, addressHex, merchantId, amountCents, purchaseId, totalMonths, start },
  { operator, attestor, read = query, now = Date.now }
) {
  if (typeof funding !== 'string' || !/^[a-f0-9]{64}$/.test(funding)) throw new Error('Invalid funding transaction hash.');
  const terms = planTerms({ owner: walletAddress(addressHex), operator, attestor,
    merchantId, amountCents, purchaseId, totalMonths, start });
  const refs = terms.map((_, i) => funding + '#' + i);
  const [tips, rows] = await Promise.all([
    read('tip'), read('utxo_info', { _utxo_refs: refs, _extended: true })
  ]);

  const tip = tips?.[0];
  const current = now();
  if (!Array.isArray(tips) || tips.length !== 1 || !positive(tip?.block_height) ||
      !positive(tip.block_time) || !positive(current) || Math.abs(current - tip.block_time * 1000) > 120_000)
    return stale();
  if (!Array.isArray(rows)) throw new Error('Invalid funding response.');
  if (!rows.length) return { state: 'PENDING', depth: 0, cycles: [] };
  if (rows.length !== terms.length) throw new Error('Unexpected number of reserves.');

  // Koios may reorder results. Match by out-ref, never by response position.
  const outputs = new Map(rows.map(row => [row?.tx_index, row]));
  const { block_height: block, block_time: time, block_hash: hash } = rows[0] ?? {};
  if (!positive(block)) throw new Error('Unexpected reserve block height.');
  const cycles = terms.map(({ cycle, start, authEnd, deadline, datum, lovelace }, outputIndex) => {
    const u = outputs.get(outputIndex);
    if (!u || u.tx_hash !== funding || u.address !== committedVault || u.value !== String(lovelace) ||
        u.inline_datum?.bytes !== datum || (u.datum_hash != null && u.datum_hash !== datumToHash(datum)) ||
        u.reference_script != null || !(u.asset_list === null || (Array.isArray(u.asset_list) && !u.asset_list.length)) ||
        typeof u.is_spent !== 'boolean' || u.block_height !== block ||
        u.block_hash !== hash || u.block_time !== time)
      throw new Error(`Unexpected reserve output for cycle ${cycle}.`);
    return { cycle, outputIndex, start, authEnd, deadline, spent: u.is_spent };
  });
  const depth = tip.block_height - block + 1;
  if (depth < 1 || (time != null && (!positive(time) || time > tip.block_time))) return stale();
  if (depth === 1 && ((time != null && time !== tip.block_time) ||
      (hash != null && tip.hash != null && hash !== tip.hash))) return stale();
  return { state: depth >= 3 ? 'CONFIRMED' : 'PENDING', depth, cycles };
}
