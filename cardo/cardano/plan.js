import { createHash } from 'node:crypto';
import { listedPrice } from '../src/catalog.js';
import { committedTerms } from './committed.js';

export const cycleMs = 300_000;
export const cycleLovelace = 3_000_000n;

// The initial purchase covers month one. Every future cycle has its own UTxO.
export function planTerms({ owner, operator, attestor, start, merchantId, amountCents, totalMonths, purchaseId }) {
  if (!listedPrice(merchantId,amountCents))
    throw new Error('The merchant or price does not match this plan.');
  if (![2, 3, 6].includes(totalMonths)) throw new Error('Invalid plan duration.');
  if (typeof purchaseId !== 'string' || !/^[a-f0-9]{32}$/.test(purchaseId))
    throw new Error('Invalid purchase ID.');

  const consent = ['kado/preprod/plan/v1', purchaseId, owner, operator, attestor,
    merchantId, 'USD', amountCents, totalMonths, start, cycleMs, cycleLovelace.toString()];
  const mandate = createHash('sha256').update(JSON.stringify(consent)).digest('hex');
  return Array.from({ length: totalMonths - 1 }, (_, i) => {
    const from = start + i * cycleMs;
    return {
      ...committedTerms({ owner, operator, attestor, mandate, start: from,
        authEnd: from + cycleMs, deadline: from + 2 * cycleMs, lovelace: cycleLovelace }),
      cycle: i + 2
    };
  });
}
