import { useMemo, type ReactNode } from "react";
import type { Invoice, LiveTreasury, TreasuryEvent, TreasuryHistory, TreasuryProtocol } from "cardao-build-off-chain";

import type { ProviderPlan } from "../../chain/config";
import { explorerTxUrl } from "../../chain/explorer";
import { formatAda, formatSpan, formatUtcDateTime, sanitizeOnChainText, shortenHash } from "../../chain/format";
import { activeTreasuryHistory, treasuryPhase, type TreasuryDetail } from "../../chain/treasuries";
import { treasuryLedger } from "../../chain/treasuryLedger";
import { useChainRead } from "../../chain/useChainRead";
import { loadOffChainLibrary } from "../../lib/offchain";
import { Button } from "../../ui";
import { Evidence } from "../campaign/Evidence";
import { LedgerExport } from "../campaign/LedgerExport";
import { AddressText, Receipt, ReceiptRow } from "../campaign/Receipt";
import { TreasuryScenario } from "./TreasuryScenario";

const labels = {
  funding: "Waiting for deposits", refund: "Deposits can be returned", voting: "Voting open",
  operating: "Active", resolve: "Invoice ready to resolve", settle: "Ready to distribute",
};

export function TreasuryStatus({ live, now }: { live: LiveTreasury; now: number }) {
  return <>{labels[treasuryPhase(live.treasury, now)]}</>;
}

function Tx({ plan, hash, label }: { plan: ProviderPlan; hash: string; label: string }) {
  const url = explorerTxUrl(plan, hash);
  return url
    ? <a className="link" href={url} target="_blank" rel="noreferrer noopener">{label} · {shortenHash(hash)}</a>
    : <span>{label} · {shortenHash(hash)}</span>;
}

function InvoiceTerms({ invoice }: { invoice: Invoice }) {
  return (
    <div className="stack-xs">
      <p><bdi>{sanitizeOnChainText(invoice.title)}</bdi> · {formatAda(invoice.amount)}</p>
      <p>Payee · <AddressText address={invoice.recipient} /></p>
      <p>Evidence · <Evidence text={invoice.evidence} /></p>
    </div>
  );
}

function eventLabel(event: TreasuryEvent) {
  switch (event.action) {
    case "open": return `Founder deposited ${formatAda(event.amount)} plus the reserve`;
    case "join": return `Member deposited ${formatAda(event.amount)}`;
    case "buy": return `Service sale · ${formatAda(event.amount)}`;
    case "propose": return `Proposed ${formatAda(event.invoice.amount)}`;
    case "vote": return `${shortenHash(event.voter)} voted ${event.approve ? "yes" : "no"}`;
    case "resolve": return event.decision.approved
      ? `Paid invoice · ${formatAda(event.amount)}`
      : `Declined invoice · ${formatAda(event.invoice.amount)} requested`;
    case "settle": return "Balance and reserve distributed";
  }
}

export function TreasuryEvents({ history, plan }: { history: TreasuryHistory; plan: ProviderPlan }) {
  const decisions = history.events.filter(e => e.action === "resolve");
  return (
    <div className="stack-md">
      {decisions.length > 0 && <section className="stack-sm" aria-label="Invoice outcomes">
        <h2 className="section-title">Invoice outcomes</h2>
        {decisions.map(({ invoice, decision, txHash, amount }) => (
          <div className="stack-xs" key={txHash}>
            <h3>{decision.approved ? "Approved" : "Declined"} · {formatAda(amount)} paid</h3>
            <p>{decision.yesKeys} {decision.yesKeys === 1 ? "key" : "keys"} approved with {decision.yesUnits} of {decision.totalUnits} units.
              {decision.yesKeys === 1 && decision.yesUnits * 2 > decision.totalUnits
                ? " A second key was required even with a majority of units." : ""}</p>
            <InvoiceTerms invoice={invoice} />
            <p><Tx plan={plan} hash={txHash} label="Check decision" /></p>
          </div>
        ))}
      </section>}
      <details className="more">
        <summary>All {history.events.length} signed transactions</summary>
        <div className="more__body stack-sm">
          <p>Only the last vote from each key counts for an invoice. Each balance includes the founder reserve until settlement.</p>
          {history.events.map(e => (
            <div key={e.txHash}>
              <Tx plan={plan} hash={e.txHash} label={eventLabel(e)} />
              <p className="field__hint">Balance after · {formatAda(e.balance)} · Network fee · {formatAda(e.fee)}</p>
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}

export function LiveTreasuryEvents({ plan, protocol, live, now, children, recovery }: {
  plan: ProviderPlan; protocol: TreasuryProtocol; live: LiveTreasury;
  now: number; children?: ReactNode; recovery?: ReactNode;
}) {
  const read = useMemo(() => () => activeTreasuryHistory(plan, protocol, live), [live, plan, protocol]);
  const { result, refresh, refreshing } = useChainRead(read);
  if (result?.status === "ready" && result.data.status !== "active") {
    return <>
      {recovery}
      {result.data.status === "settled"
        ? <TreasuryStatement detail={result.data.detail} plan={plan} now={now} />
        : <p role="alert">The index reports a closure but its payments could not be verified.
            Signing is paused. Refresh the treasury after the index catches up.</p>}
    </>;
  }
  return <>
    {children}
    {!result ? <p role="status">Checking the signed transaction history…</p>
      : result.status === "error" ? <div className="stack-xs">
          <p role="alert">We could not verify the full history. The displayed balance is from the last output we found.</p>
          <div><Button disabled={refreshing} onClick={() => void refresh()}>Check history again</Button></div>
        </div>
      : result.data.status === "active" && <TreasuryEvents history={result.data.history} plan={plan} />}
  </>;
}

export function TreasuryStatement({ detail, now, plan }: { detail: TreasuryDetail; now: number; plan: ProviderPlan }) {
  const { live, receipt, treasury: t, summary: s, archived } = detail;
  const { terms, pending } = t;
  const ledger = receipt && treasuryLedger(receipt);
  const { result } = useChainRead(loadOffChainLibrary);
  return (
    <div className="stack-md">
      <div className="stack-xs">
        <h2 className="section-title"><bdi>{sanitizeOnChainText(terms.name)}</bdi></h2>
        <p><bdi>{sanitizeOnChainText(terms.purpose)}</bdi></p>
        {live ? <p><strong><TreasuryStatus live={live} now={now} /></strong> · <Tx label="Current output" plan={plan} hash={live.utxo.input.txHash} /></p>
          : <p><strong>{s.funded ? "Balance distributed" : "Funding missed · deposits refunded"}</strong>
            {archived ? " · Archived Preprod receipt" : " · Preprod receipt"}</p>}
      </div>

      <Receipt label="Treasury balance">
        <ReceiptRow label={s.funded ? "Member deposits" : "Deposits received"}>
          {formatAda(s.deposits)}{!s.funded && ` of ${formatAda(s.target)}`}
        </ReceiptRow>
        <ReceiptRow label={`Service sales · ${t.sales}`}>{formatAda(s.gross)}</ReceiptRow>
        <ReceiptRow label="Invoices paid">{formatAda(t.spent)}</ReceiptRow>
        {ledger
          ? <ReceiptRow label="Returned to members">{formatAda(ledger.returned)}</ReceiptRow>
          : <ReceiptRow label="Pool excluding reserve">{formatAda(s.balance - s.reserve)}</ReceiptRow>}
        <ReceiptRow label={receipt ? "Founder reserve returned" : "Separate founder reserve"}>{formatAda(s.reserve)}</ReceiptRow>
        {ledger && <ReceiptRow label="Network fees paid by senders">{formatAda(ledger.fees)}</ReceiptRow>}
      </Receipt>

      {pending && <section className="stack-sm" aria-label="Pending invoice">
        <h2 className="section-title">Pending invoice</h2>
        <InvoiceTerms invoice={pending} />
        <p>{s.decision.yesKeys} approving {s.decision.yesKeys === 1 ? "key" : "keys"} · {s.decision.yesUnits} of {s.decision.totalUnits} units in favor.
          {s.decision.approved ? " The current vote would pay this invoice." : " The current vote would pay nothing."}</p>
        <p>Voting {now < pending.voteClose ? "ends" : "ended"} {formatUtcDateTime(pending.voteClose)}.</p>
      </section>}

      <section className="stack-sm" aria-label="Deposits and voting rights">
        <h2 className="section-title">{s.members.filter(m => m.joined).length} of {s.members.length} members joined</h2>
        <p>Each invoice needs at least two keys and more than half the units. One person may control several keys.</p>
        {s.members.map((m, i) => {
          const payout = receipt?.payouts.find(p => p.role === "member" && p.address === m.refundTo);
          return <div className="stack-xs" key={m.key}>
            <p><strong>{i === 0 ? "Founder" : `Member ${i + 1}`}</strong> · <AddressText address={m.refundTo} /></p>
            <p>{m.joined ? `Deposited ${formatAda(m.deposit)}` : receipt ? "Did not join" : `Invited to deposit ${formatAda(m.deposit)}`}
              {" · "}{m.units} of {s.decision.totalUnits} units
              {pending && ` · ${m.ballot === undefined ? "No vote" : m.ballot ? "Yes" : "No"}`}
              {payout && ` · Received ${formatAda(payout.lovelace)}`}</p>
          </div>;
        })}
        <p className="field__hint">The founder’s reserve is separate from the member payout.</p>
      </section>

      <details className="more">
        <summary>Compare member payouts with different sales and spending</summary>
        {!result ? <p role="status">Loading the calculator…</p>
          : result.status === "error" ? <p role="alert">Could not load the calculator. Reload the page to try again.</p>
          : <TreasuryScenario key={live?.id ?? receipt?.id} detail={detail} calculate={result.data.treasuryScenario} />}
      </details>

      {receipt && ledger && <>
        <TreasuryEvents history={receipt} plan={plan} />
        <div className="stack-sm">
          <p><Tx plan={plan} hash={receipt.settled} label="Verify payouts and token burn" /></p>
          <LedgerExport label="Download treasury ledger (CSV)" filename={`treasury-${receipt.id}.csv`} csv={ledger.csv} />
          <p className="field__hint">Rally checks the signed transactions and payments. Use the explorer to check inclusion on Preprod.</p>
        </div>
      </>}

      <details className="more">
        <summary>Service, spending rules and deadlines</summary>
        <div className="more__body stack-sm">
          <p><bdi>{sanitizeOnChainText(terms.offer)}</bdi> · {formatAda(terms.price)} per purchase</p>
          <p>At most {formatAda(terms.maxInvoice)} per invoice and {formatAda(terms.spendLimit)} in total.
            Sales leave both limits unchanged. Each member can propose once.</p>
          <p>Funding deadline · {formatUtcDateTime(terms.fundingDeadline)}</p>
          <p>Voting time per invoice · {formatSpan(terms.voteWindow)} after the proposal transaction’s validity window</p>
          <p>Expiry · {formatUtcDateTime(terms.closesAt)}</p>
          <p>Anyone can settle at expiry after resolving the last vote. If funding fails, anyone can return
            deposits from the funding deadline. Early individual withdrawals are unavailable.</p>
        </div>
      </details>
    </div>
  );
}
