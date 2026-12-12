import { useState } from "react";
import type { Venture } from "cardao-build-off-chain";

import { formatAda } from "../../chain/format";
import { useChainRead } from "../../chain/useChainRead";
import type { VentureSummary } from "../../chain/ventures";
import { loadOffChainLibrary } from "../../lib/offchain";
import { Button, Field } from "../../ui";

/** Once the vote is final, change only the purchase count. Ask the contract
 * library to assign the rounding remainder to the correct payment address. */
export function VentureScenario({ venture, summary }: { venture: Venture; summary: VentureSummary }) {
  const { salesClose, terms, sales } = venture;
  const [value, setValue] = useState<string | null>(null);
  const { result } = useChainRead(loadOffChainLibrary);
  if (salesClose === null || result?.status !== "ready") return null;
  const input = value ?? String(sales);
  const count = /^\d{1,9}$/.test(input) ? Number(input) : -1;
  const max = 100_000_000_000_000n / terms.price;
  const threshold = (BigInt(summary.decision.yesUnits) * terms.unitPrice + terms.perSale - 1n) / terms.perSale;
  const payouts = count < 0 || BigInt(count) > max ? null
    : result.data.venturePayouts({ ...venture, sales: count }, salesClose);
  return (
    <details className="more">
      <summary>What if there were more sales?</summary>
      <div className="more__body stack-sm">
        <p>Try a different number of purchases with the same final vote.
          This example does not change the receipt. Recorded sales · {sales}.</p>
        <p>{threshold <= max
          ? `It takes ${threshold} ${threshold === 1n ? "sale" : "sales"} for the pool to cover the approved deposits before fees.`
          : "The maximum sales pool cannot cover all approved deposits."}</p>
        <Field label="Example number of sales" inputMode="numeric" value={input} onChange={e => setValue(e.target.value)}
          error={payouts ? undefined : `Enter a whole number from 0 to ${max}.`} />
        <div className="row-actions">
          <Button onClick={() => setValue("0")}>Zero sales</Button>
          {threshold <= max && <Button onClick={() => setValue(String(threshold))}>Cover deposits</Button>}
          <Button onClick={() => setValue(null)}>Use recorded sales</Button>
        </div>
        {payouts && <div className="stack-xs" aria-live="polite">
          <p>Example sales pool · {formatAda(BigInt(count) * terms.perSale)}</p>
          {summary.backers.map((b, i) => {
            if (!b.ballot) return null;
            const paid = payouts.find(p => p.role === "share" && p.address === b.refundTo)?.lovelace ?? 0n;
            return <p key={b.key}>Backer {i + 1} · {formatAda(paid)} received · Net {formatAda(paid - b.deposit)}</p>;
          })}
          <p className="field__hint">Net subtracts the approved deposit. It excludes wallet fees and the value of the work itself.</p>
        </div>}
      </div>
    </details>
  );
}
