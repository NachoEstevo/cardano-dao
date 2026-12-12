import { useState, type FormEvent } from "react";
import type { Position } from "cardao-build-off-chain";

import { formatAda, toUtcDateTimeLocalValue } from "../../chain/format";
import { treasuryWalletProblem } from "../../chain/treasuryActions";
import { loadOpeningTools, openingBudget, readTreasuryTerms, suggestedUnitPrice, type MemberInput } from "../../chain/treasuryForms";
import { useChainRead } from "../../chain/useChainRead";
import { Button, Field } from "../../ui";
import { useTreasuryTransaction, type TreasuryWalletProps } from "./TreasuryTransaction";

type Props = TreasuryWalletProps & { suggestedMembers?: Position[] | undefined };

function initialRows(suggestions: Position[], founder: string): MemberInput[] {
  const rows = suggestions.map(({ refundTo, units }) => ({ refundTo, units: String(units) }));
  if (!rows.length) rows.push({ refundTo: founder, units: "25" });
  if (rows.length === 1) rows.push({ refundTo: "", units: "75" });
  return rows;
}

export function OpenTreasury(props: Props) {
  const { suggestedMembers = [], wallet: { session }, providerPlan, onOpenWalletDialog } = props;
  const { locked, prepare, status } = useTreasuryTransaction(props, null);
  const problem = treasuryWalletProblem(providerPlan, session);
  const { result } = useChainRead(loadOpeningTools);
  const tools = result?.status === "ready" ? result.data : null;
  const [start] = useState(props.nowMs);
  const [rows, setRows] = useState(() => initialRows(suggestedMembers, problem ? "" : session?.address ?? ""));
  const [unitPrice, setUnitPrice] = useState(() => suggestedUnitPrice(rows));
  const [limit, setLimit] = useState("25");
  const [invoice, setInvoice] = useState("15");
  const [sale, setSale] = useState("20");
  const budget = openingBudget(rows, unitPrice, limit, invoice, sale);
  const fieldError = (name: string) => budget.field === name ? budget.problem ?? undefined : undefined;
  const founder = rows[0]?.refundTo ?? "";
  const founderProblem = session && tools && founder.trim() ? tools.founderProblem(founder, session) : null;
  const [checked, setChecked] = useState(Boolean(founder));
  const canReview = !problem && session && tools && !founderProblem && !budget.problem;

  const update = (index: number, patch: Partial<MemberInput>) => {
    setRows(rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (locked || !canReview) return;
    const data = new FormData(event.currentTarget);
    prepare(() => ({ action: "open", terms: readTreasuryTerms(data, rows) }));
  };

  return (
    <>
      <form onSubmit={submit} hidden={locked}>
        <fieldset className="create" disabled={locked}>
          <legend className="sr-only">Treasury terms</legend>
          <section className="stack-md">
            <p>All fields are required. Terms and addresses become public and permanent. Use test ada only.</p>
            <Field name="name" label="Treasury name" hint="Up to 64 UTF-8 bytes." required />
            <Field name="purpose" label="What the group will fund" hint="Up to 256 UTF-8 bytes." required />
            <Field name="offer" label="Service sold to buyers" hint="Up to 128 UTF-8 bytes. Each sale goes entirely into the treasury." required />
            <div className="form-grid-2">
              <Field name="price" label="Price per sale (tADA)" inputMode="decimal" value={sale}
                onChange={event => setSale(event.target.value)} error={fieldError("price")}
                hint="2 to 100 million tADA. Use a decimal point and up to six decimal places for all amounts." required />
              <Field name="unitPrice" label="Deposit per unit (tADA)" inputMode="decimal" value={unitPrice}
                error={fieldError("unitPrice")}
                onChange={event => setUnitPrice(event.target.value)} hint="Each key casts one vote weighted by its units." required />
            </div>
          </section>

          <section className="stack-md">
            <h2 className="section-title">Members and deposits</h2>
            {suggestedMembers.length > 0 && (
              <p>These addresses and units are editable suggestions from a previous team. No funds or consent carry over.
                Each member must agree again and sign a new deposit.</p>
            )}
            <p>Choose 2 to 8 distinct payment keys. Each member deposits at least 4 tADA.
              The group can pool up to 1 billion whole units worth up to 100 million tADA.</p>
            {suggestedMembers.length > 0 && !unitPrice && <p>Choose a unit price that fits the smallest deposit, or edit the suggested units.</p>}
            {budget.field === "members" && <p role="alert">{budget.problem}</p>}
            {rows.map((row, i) => (
              <fieldset className="stack-sm" key={i}>
                <legend>{i === 0 ? "Founder" : `Member ${i + 1}`}{budget.deposits && ` · ${formatAda(budget.deposits[i]!)} deposit`}</legend>
                <div className="form-grid-2">
                  <Field label={i === 0 ? "Founder’s Preprod address" : `Member ${i + 1} Preprod address`}
                    value={row.refundTo} spellCheck={false} required
                    hint={i === 0 ? "The connected wallet must control this payment key." : "This address receives the settlement payment."}
                    error={i === 0 && checked ? founderProblem ?? undefined : undefined}
                    onBlur={() => { if (!i) setChecked(true); }}
                    onChange={event => update(i, { refundTo: event.target.value })} />
                  <Field label={i === 0 ? "Founder’s units" : `Member ${i + 1} units`} inputMode="numeric"
                    value={row.units} required onChange={event => update(i, { units: event.target.value })} />
                </div>
                <div className="row-actions">
                  {!i && session && !problem && founder !== session.address && (
                    <Button size="sm" onClick={() => {
                      setChecked(true);
                      update(i, { refundTo: session.address });
                    }}>Use my wallet address</Button>
                  )}
                  {i > 0 && (
                    <Button size="sm" onClick={() => {
                      setChecked(true);
                      setRows([row, ...rows.filter(m => m !== row)]);
                    }}>
                      Make member {i + 1} founder
                    </Button>
                  )}
                  {rows.length > 2 && (
                    <Button size="sm" variant="ghost" onClick={() => {
                      if (i === 0) setChecked(true);
                      setRows(rows.filter(m => m !== row));
                    }}>
                      Remove member {i + 1}
                    </Button>
                  )}
                </div>
              </fieldset>
            ))}
            {rows.length < 8 && (
              <Button onClick={() => setRows([...rows, { refundTo: "", units: "" }])}>Add member</Button>
            )}
          </section>

          <section className="stack-md">
            <h2 className="section-title">Spending and timing</h2>
            <p>Each payment needs approval from at least two keys holding more than half of all units together.
              Each member can propose one invoice for a nonmember payment key. Sales never raise the spending limits.</p>
            <div className="form-grid-2">
              <Field name="maxInvoice" label="Per-invoice limit (tADA)" inputMode="decimal" value={invoice}
                onChange={event => setInvoice(event.target.value)} error={fieldError("maxInvoice")}
                hint={`At least 2 tADA and at most a quarter of deposits${budget.maxInvoice ? ` (${formatAda(budget.maxInvoice)})` : ""}.`} required />
              <Field name="spendLimit" label="Total spending limit (tADA)" inputMode="decimal" value={limit}
                onChange={event => setLimit(event.target.value)} error={fieldError("spendLimit")}
                hint={`At least the invoice limit and at most half of deposits${budget.maxLimit ? ` (${formatAda(budget.maxLimit)})` : ""}.`} required />
              <Field name="fundingDeadline" label="Funding deadline (UTC)" type="datetime-local"
                defaultValue={toUtcDateTimeLocalValue(start + 7 * 86_400_000)}
                hint="Allow time for everyone to sign. The last deposit activates the treasury immediately." required />
              <Field name="closesAt" label="Treasury closes (UTC)" type="datetime-local"
                defaultValue={toUtcDateTimeLocalValue(start + 30 * 86_400_000)}
                hint="After the funding deadline, allow a full vote plus two minutes. Close within 365 days of opening." required />
            </div>
            <Field name="voteMinutes" label="Voting time per invoice (minutes)" inputMode="numeric"
              defaultValue="1440" hint="2 to 10,080 whole minutes. A day is 1,440 minutes." required />
          </section>

          <section className="stack-sm">
            <h2 className="section-title">What you lock</h2>
            {budget.problem && <p className="field__error">{budget.problem}</p>}
            {budget.remaining !== null && tools && (
              <p>The founder pays {formatAda(budget.deposits[0]! + tools.reserve)} plus the network fee.
                This includes a separate {formatAda(tools.reserve)} reserve returned to the founder at settlement.</p>
            )}
            {budget.remaining !== null && (
              <p>With all deposits and no sales, the spending limit protects at least {formatAda(budget.remaining)} of{" "}
                {formatAda(budget.target)} for members to split by units. Proposal limits and votes can leave more.</p>
            )}
            <p>Members cannot leave early. If funding fails, anyone can return the deposits at the deadline.
              Otherwise someone must settle after closing. The sender pays each network fee.</p>
            {result?.status === "error" && <p role="alert">Could not load treasury rules. Reload the page to try again.</p>}
            {problem ? <p role="alert">{problem}</p> : !session ? (
              <Button onClick={onOpenWalletDialog}>Connect the founder’s wallet</Button>
            ) : (
              <Button variant="primary" type="submit" disabled={!canReview}>Review treasury and fee</Button>
            )}
          </section>
        </fieldset>
      </form>
      {status}
    </>
  );
}
