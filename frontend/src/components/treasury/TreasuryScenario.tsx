import { useState } from "react";
import type { treasuryScenario } from "cardao-build-off-chain";

import { formatAda, formatAdaNumber } from "../../chain/format";
import type { TreasuryDetail } from "../../chain/treasuries";
import { previewScenario } from "../../chain/treasuryForms";
import { Field, Table } from "../../ui";

export function TreasuryScenario({ detail, calculate }: {
  detail: TreasuryDetail; calculate: typeof treasuryScenario;
}) {
  const { treasury: t, summary: s, receipt } = detail;
  const { terms } = t;
  const [sales, setSales] = useState<string>();
  const [expense, setExpense] = useState<string>();
  const count = sales ?? String(t.sales);
  const cost = expense ?? formatAdaNumber(t.spent).replaceAll(",", "");
  const { result, salesError, expenseError } = previewScenario(terms, count, cost, calculate);
  const current = !receipt && s.funded ? calculate(terms, t.sales, t.spent) : null;
  const noSales = s.funded ? calculate(terms, 0, t.spent) : null;
  const rows = s.members.map((member, index) => {
    const paid = receipt?.payouts.find(p => p.role === "member" && p.address === member.refundTo);
    return {
      label: index === 0 ? "Founder" : `Member ${index + 1}`,
      actual: receipt ? paid?.lovelace : current ? current.shares[index] : member.joined ? member.deposit : undefined,
      noSales: noSales?.shares[index], test: result?.shares[index],
    };
  });

  return (
    <div className="more__body stack-sm">
      {noSales ? (
        <p>With the same {formatAda(t.spent)} in paid invoices and no sales, members would split {formatAda(noSales.pool)}.
          {!receipt && " The current split uses paid invoices only. It can change before settlement."}</p>
      ) : (
        <p>Only members who joined get deposits back if funding fails. Sales and invoices require full funding.
          The test assumes everyone joined.</p>
      )}
      <div className="form-grid-2">
        <Field label="Test sales count" inputMode="numeric" value={count} onChange={e => setSales(e.target.value)}
          error={salesError} hint={`Only sales through the contract count at ${formatAda(terms.price)} each.`} />
        <Field label="Test total spending (tADA)" inputMode="decimal" value={cost} onChange={e => setExpense(e.target.value)}
          error={expenseError} hint={`Up to ${formatAda(terms.spendLimit)} in total, 2 to ${formatAda(terms.maxInvoice)} per invoice.`} />
      </div>
      <p className="field__hint">This simulation starts at opening and ignores past votes and deadlines. Each member can propose once,
        even if declined. Payments need a nonmember key, time to vote and approval.</p>
      <div aria-live="polite">
        {result && <p>Test sales bring in {formatAda(result.gross)}, leaving {formatAda(result.pool)} to split.
          {" "}{result.salesToCover === 0 ? "No spending to cover." :
            `${result.salesToCover} ${result.salesToCover === 1 ? "sale" : "sales"} needed to cover test spending before network fees.`}</p>}
      </div>
      <Table rows={rows} getRowKey={row => row.label} ariaLabel="Member amounts in tADA"
        caption={`All amounts in tADA. The ${formatAda(s.reserve)} founder reserve and sender fees are separate. The last member receives any rounding remainder.`}
        columns={[
          { key: "member", header: "Member", render: row => row.label },
          { key: "actual", header: receipt ? "Received" : s.funded ? "Current split" : "If refunded", numeric: true,
            render: row => row.actual === undefined ? "Absent" : formatAdaNumber(row.actual) },
          ...(noSales ? [{ key: "none", header: "No sales", numeric: true,
            render: (row: typeof rows[number]) => formatAdaNumber(row.noSales!) }] : []),
          { key: "test", header: "Test", numeric: true, render: row => row.test === undefined ? "—" : formatAdaNumber(row.test) },
        ]} />
    </div>
  );
}
