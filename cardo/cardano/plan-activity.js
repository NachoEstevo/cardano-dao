import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { committedVault } from './committed.js';
import { walletAddress } from './wallet-api.js';
import { query } from './preprod-index.js';

const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

// The local journal supplies a candidate, never proof of a successful spend.
export function collectionCandidate(dir, funding, index) {
  if (!hash(funding) || !Number.isSafeInteger(index) || index < 0 || index > 4) return;
  try {
    const lines = readFileSync(join(dir, 'renewal-' + funding + '-' + index + '.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    const [intent] = lines;
    const settled = lines.find(r => r.step === 'SETTLED');
    if (intent.step === 'INTENT' && intent.funding === funding && intent.index === index &&
        settled?.order?.txHash === funding && settled.order.outputIndex === index &&
        settled.order.id === settled.token && settled.clearingToken &&
        lines.some(r => r.step === 'SUBMITTING' && r.collection === intent.collection))
      return intent.collection;
  } catch { /* Absent or partial evidence leaves the spend unclassified. */ }
}

export async function planActivity(status, body, { operator, candidate, read = query }) {
  if (status.state !== 'CONFIRMED') return status;
  const { funding, refunds, addressHex } = body;
  const candidates = [];
  for (const { spent, outputIndex } of status.cycles) {
    if (!spent) continue;
    const refund = refunds?.[outputIndex];
    const collect = candidate(funding, outputIndex);
    if (hash(collect)) candidates.push({ index: outputIndex, tx: collect, action: 0, to: operator });
    const tx = refund?.hash ?? refund;
    if (hash(tx)) candidates.push({ index: outputIndex, tx, action: 1, to: walletAddress(addressHex) });
  }
  if (!candidates.length) return status;
  const rows = await read('tx_info', { _tx_hashes: [...new Set(candidates.map(c => c.tx))], _scripts: true, _inputs: true });
  const cycles = status.cycles.map(cycle => {
    for (const { index, tx, action, to } of candidates) {
      if (cycle.outputIndex !== index) continue;
      const row = rows.find(r => r.tx_hash === tx);
      const valid = row?.plutus_contracts?.some(p => p.valid_contract === true &&
        p.address === committedVault && p.spends_input?.tx_hash === funding &&
        p.spends_input.tx_index === index && p.input?.redeemer?.purpose === 'spend' &&
        p.input.redeemer.datum?.value?.constructor === action);
      if (valid && row.outputs?.some(o => o.payment_addr?.bech32 === to && o.value === '3000000'))
        return { ...cycle, outcome: action === 0 ? 'COLLECTED' : 'RECLAIMED', transaction: tx };
    }
    return cycle;
  });
  return { ...status, cycles };
}
