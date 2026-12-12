import { useCallback, useState, type FormEvent } from "react";

import { formatAda, formatFeePercent, toUtcDateTimeLocalValue } from "../../chain/format";
import { useChainRead } from "../../chain/useChainRead";
import { ventureWalletProblem } from "../../chain/ventureActions";
import {
  loadVentureOpening, readVentureTerms, SERVICE_CONTACT_BYTES, ventureBudget, ventureUnitOptions,
} from "../../chain/ventureForms";
import { Button, Field } from "../../ui";
import { AddressText } from "../campaign/Receipt";
import { useVentureTransaction, type VentureWalletProps } from "./VentureTransaction";

export function OpenVenture(props: VentureWalletProps) {
  const { wallet: { session }, protocol, providerPlan, onOpenWalletDialog } = props;
  const tx = useVentureTransaction(props, null);
  const problem = ventureWalletProblem(providerPlan, session);
  const read = useCallback(() => loadVentureOpening(providerPlan, session, protocol.settings),
    [providerPlan, session, protocol.settings]);
  const { result, refresh, refreshing } = useChainRead(problem ? null : read);
  const opening = result?.status === "ready" ? result.data : null;
  const rules = opening?.rules;
  const [start] = useState(props.nowMs);
  const afterDays = (days: number) => toUtcDateTimeLocalValue(start + days * 86_400_000);
  const [requestedGoal, setGoal] = useState(5);
  const [requestedYes, setYes] = useState(4);
  const { goals, approvals, goal, minimumYes, quorum } = ventureUnitOptions(rules ?? null, requestedGoal, requestedYes);
  const [prices, setPrices] = useState({ unitPrice: "25", price: "100", perSale: "40" });
  const budget = ventureBudget(goal, minimumYes, prices, rules?.fee);
  const paused = rules && (!rules.open || !goals.length);
  const canReview = session && !problem && rules && !paused && !refreshing;

  function priceField(name: keyof typeof prices, label: string, hint: string) {
    return <Field name={name} label={label} inputMode="decimal" value={prices[name]} required hint={hint}
      onChange={event => setPrices({ ...prices, [name]: event.target.value })}
      error={budget.field === name ? budget.problem : undefined} />;
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (tx.locked || !canReview) return;
    if (budget.field) return event.currentTarget.querySelector<HTMLInputElement>(`[name="${budget.field}"]`)?.focus();
    const form = new FormData(event.currentTarget);
    tx.prepare(() => ({ action: "open", terms: readVentureTerms(form, budget, session.address, rules) }));
  };

  return (
    <>
      <form onSubmit={submit} hidden={tx.locked}>
        <fieldset className="create" disabled={tx.locked}>
          <legend className="sr-only">Project terms</legend>
          <section className="stack-md">
            <p>All fields are required. Everything you enter becomes public on Preprod. Leave out private details.</p>
            <Field name="title" label="Project title" placeholder="CSV report generator" hint="Up to 64 UTF-8 bytes." required />
            <Field name="brief" label="What will you deliver?" required
              placeholder="Export a week of public transactions to CSV."
              hint="Explain how backers can test the result. Up to 384 UTF-8 bytes." />
          </section>

          <section className="stack-md">
            <h2 className="section-title">Funding and approval</h2>
            <p>Backers deposit whole units. After delivery, they vote on the work. Only backers who vote YES pay if it passes.</p>
            {goals.length > 0 && <div className="form-grid-2">
              <label className="field">
                <span className="field__label">Units to fund</span>
                <select className="field__input" name="goal" value={goal} onChange={event => setGoal(Number(event.target.value))}>
                  {goals.map(n => <option key={n}>{n}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field__label">Minimum YES units</span>
                <select className="field__input" name="minimumYes" value={minimumYes} onChange={event => setYes(Number(event.target.value))}>
                  {approvals.map(n => <option key={n}>{n}</option>)}
                </select>
              </label>
            </div>}
            {rules && !paused && <p>{goals.length > 1 ? `Choose ${goals[0]} to ${goals.at(-1)} units.` : `This project needs ${goal} units.`}
              {" "}Approval needs YES votes from at least {quorum} different payment keys holding at least {minimumYes} of {goal} units.</p>}
            {priceField("unitPrice", "Deposit per unit (tADA)", "At least 2 tADA. Use a decimal point and up to six decimal places for all amounts.")}
          </section>

          <section className="stack-md">
            <h2 className="section-title">What buyers get after approval</h2>
            <Field name="offer" label="One service per purchase" placeholder="One custom CSV report" required />
            <Field name="contact" label="Where buyers can request it" placeholder="@project_handle" required
              hint={`Use a public project handle or page. The service and contact must fit in ${SERVICE_CONTACT_BYTES} UTF-8 bytes together.`} />
            <div className="form-grid-2">
              {priceField("price", "Price per purchase (tADA)", "The buyer pays once and arranges delivery with you.")}
              {priceField("perSale", "Backer pool per sale (tADA)", `Set aside at least ${goal * 2} tADA and keep at least 2 tADA for yourself.`)}
            </div>
          </section>

          <section className="stack-md">
            <h2 className="section-title">Deadlines</h2>
            <div className="form-grid-2">
              <Field name="fundingDeadline" label="Funding closes (UTC)" type="datetime-local" defaultValue={afterDays(7)}
                hint="You can deliver as soon as all units are funded." required />
              <Field name="deliveryDeadline" label="Delivery due (UTC)" type="datetime-local" defaultValue={afterDays(21)}
                hint="Allow time after funding to publish proof of your work." required />
              <Field name="voteClose" label="Voting closes (UTC)" type="datetime-local" defaultValue={afterDays(28)}
                hint="Allow at least two minutes after delivery. Finish voting within a year of opening." required />
              <Field name="duration" label="How long to accept sales" inputMode="numeric" defaultValue="30"
                hint="From 2 minutes to 365 days. Sales start when someone resolves an approved project." required />
              <label className="field">
                <span className="field__label">Sales period unit</span>
                <select name="durationUnit" className="field__input" defaultValue="days">
                  <option value="days">Days</option>
                  <option value="hours">Hours</option>
                  <option value="minutes">Minutes</option>
                </select>
              </label>
            </div>
          </section>

          <section className="stack-sm">
            <h2 className="section-title">Project budget</h2>
            <div role="status" className="stack-sm">
              {budget.field ? <p>{budget.problem}</p> : !paused && <>
                <p>The target is {formatAda(budget.target)}. If the project passes with {minimumYes} YES units,
                  backers release {formatAda(budget.minimumGross)}.</p>
                {rules && budget.minimumFee !== null && budget.fullFee !== null && (
                  <p>At that threshold you receive {formatAda(budget.minimumGross - budget.minimumFee)} after a {formatAda(budget.minimumFee)} protocol fee.
                    {minimumYes < goal && ` If everyone approves, you receive ${formatAda(budget.target - budget.fullFee)} after a ${formatAda(budget.fullFee)} fee.`}
                    {" "}The rate is {formatFeePercent(rules.fee)}. Fees below 2 tADA are waived.</p>
                )}
                <p>Each {formatAda(budget.price)} sale pays you {formatAda(budget.developerPerSale)} and adds {formatAda(budget.perSale)} to the pool.
                  Paying backers split the pool by units. Sales can be zero.</p>
              </>}
              {opening && !paused && <p>You lock a separate {formatAda(opening.reserve)} reserve and pay the network fee.
                The reserve comes back when someone closes the project, even if funding fails.</p>}
              {refreshing && <p>Checking the current Preprod rules…</p>}
            </div>
            {result && <Button size="sm" loading={refreshing} onClick={() => void refresh()}>Check rules again</Button>}
            {problem ? <p role="alert">{problem}</p> : result?.status === "error" || paused ? (
              <p role="alert">{paused ? "Current Preprod rules prevent new projects." : "Could not load the current Preprod rules."}</p>
            ) : !session ? (
              <Button onClick={onOpenWalletDialog}>Connect the developer wallet</Button>
            ) : (
              <>
                <p>Developer address <AddressText address={session.address} /></p>
                {opening && <label className="field__label" key={`${session.address}:${rules?.fee}:${goal}:${minimumYes}`}>
                  <input type="checkbox" required /> I agree to lock {formatAda(opening.reserve)} and publish these terms permanently.
                </label>}
                <Button variant="primary" type="submit" disabled={!canReview}>Review project and fee</Button>
              </>
            )}
          </section>
        </fieldset>
      </form>
      {tx.status}
    </>
  );
}
