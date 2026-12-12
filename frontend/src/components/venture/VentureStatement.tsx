import type { Venture, VentureEvent, VentureHistory } from "cardao-build-off-chain";
import type { ProviderPlan } from "../../chain/config";
import { explorerTxUrl } from "../../chain/explorer";
import { formatAda, formatFeePercent, formatSpan, formatUtcDateTime, shortenHash } from "../../chain/format";
import { safeVentureText } from "../../chain/ventureActions";
import { ventureLedger } from "../../chain/ventureLedger";
import { ventureDeadline, venturePhase, type VentureDetail } from "../../chain/ventures";
import { Evidence } from "../campaign/Evidence";
import { LedgerExport } from "../campaign/LedgerExport";
import { AddressText, Receipt, ReceiptRow } from "../campaign/Receipt";
import { VentureScenario } from "./VentureScenario";

const labels = {
  funding: "Open for backing", delivery: "Waiting for delivery", voting: "Backers are voting",
  resolve: "Ready to resolve", sales: "Service on sale", settle: "Ready to distribute sales",
};

export function ventureStatus(v: Venture, now: number) {
  return labels[venturePhase(v, now)];
}

export function projectTitle(v: Venture) {
  return safeVentureText(v.terms.title, v.terms.titleHex) ? v.terms.title : "Unreadable project title";
}

function outcome({ summary: { decision }, venture: v }: VentureDetail) {
  if (decision.fundedUnits < decision.totalUnits) return "Funding fell short";
  if (v.evidence === null) return "The developer missed delivery";
  if (decision.yesKeys < v.terms.quorum) return "Too few backers approved";
  if (!decision.approved) return "Too few units voted yes";
  return v.sales ? "Approved · sales distributed" : "Approved · no sales";
}

function eventLabel(event: VentureEvent) {
  switch (event.action) {
    case "open": return "Developer locked the reserve";
    case "back": return `${shortenHash(event.backer)} backed ${formatAda(event.amount)}`;
    case "deliver": return "Developer submitted evidence";
    case "vote": return `${shortenHash(event.voter)} voted ${event.approve ? "yes" : "no"}`;
    case "resolve": return event.decision.approved ? "Delivery paid" : "Project ended without payment";
    case "buy": return `Sale · ${formatAda(event.amount)} · Buyer ${shortenHash(event.buyer)}`;
    case "settle": return "Sales closed";
  }
}

function Tx({ hash, label, plan }: { hash: string; label: string; plan: ProviderPlan }) {
  const url = explorerTxUrl(plan, hash);
  return url
    ? <a className="link" href={url} target="_blank" rel="noreferrer noopener">{label} · {shortenHash(hash)}</a>
    : <span>{label} · {shortenHash(hash)}</span>;
}

const paid = { reserve: "Reserve returned", developer: "Developer", refund: "Refund", share: "Sales share", fee: "Protocol fee" };

export function VentureEvents({ history, plan }: { history: VentureHistory; plan: ProviderPlan }) {
  return (
    <details className="more">
      <summary>All {history.events.length} signed transactions</summary>
      <div className="more__body stack-md">
        <p>Each transaction spends the previous project output. The last public vote by each key counts.</p>
        {history.events.map(event => (
          <div key={event.txHash} className="stack-xs">
            <Tx hash={event.txHash} plan={plan} label={eventLabel(event)} />
            {event.payouts.map(p => (
              <p key={p.role + p.address}>{paid[p.role]} · {formatAda(p.lovelace)} · <AddressText address={p.address} /></p>
            ))}
            <p className="field__hint">Balance after · {formatAda(event.balance)} · Network fee · {formatAda(event.fee)}</p>
          </div>
        ))}
      </div>
    </details>
  );
}

export function VentureStatement({ detail, plan, now }: { detail: VentureDetail; plan: ProviderPlan; now: number }) {
  const { live, receipt, archived, venture: v, summary: s } = detail;
  const { terms, evidence } = v;
  const { decision } = s;
  const ledger = receipt && ventureLedger(receipt);
  const deadline = ventureDeadline(v);
  const resolution = receipt?.events.find(e => e.action === "resolve");
  const accepted = v.salesClose !== null;
  const resolved = !!receipt || accepted;
  const approvals = `Yes votes · ${decision.yesKeys} keys with ${decision.yesUnits} of ${terms.goal} units`;
  return (
    <div className="stack-md">
      <div className="stack-xs">
        <h2 className="section-title"><bdi>{projectTitle(v)}</bdi></h2>
        <p><bdi>{safeVentureText(terms.brief, terms.briefHex) ? terms.brief : "Unreadable description"}</bdi></p>
        {live ? <p><strong>{ventureStatus(v, now)}</strong> · <Tx label="Current output" plan={plan} hash={live.utxo.input.txHash} /></p>
          : <p><strong>{outcome(detail)}</strong> · {archived ? "Archived Preprod receipt" : "Preprod receipt"}</p>}
        {live && <p>{now >= deadline.ms ? "Available since" : deadline.label} · {formatUtcDateTime(deadline.ms)}
          {now < deadline.ms ? ` · ${formatSpan(deadline.ms - now)} left` : " · Anyone can submit the next payment."}</p>}
        {receipt && !accepted && <p>All deposits were returned. The developer received only the reserve.</p>}
        {receipt && accepted && !v.sales && <p>Approving backers paid for the work and received zero from sales.</p>}
        {resolution && <p><Tx label={accepted ? "Check the delivery payment" : "Check the refund"} hash={resolution.txHash} plan={plan} /></p>}
        {receipt && accepted && <p><Tx label="Check the final distribution" hash={receipt.settled} plan={plan} /></p>}
      </div>
      <Receipt label="Project funds">
        <ReceiptRow label="Deposits">{formatAda(s.deposits)} of {formatAda(s.target)}</ReceiptRow>
        {ledger ? <>
          <ReceiptRow label="Deposits returned">{formatAda(ledger.refunds)}</ReceiptRow>
          <ReceiptRow label="Developer received for delivery">{formatAda(ledger.payments)}</ReceiptRow>
          <ReceiptRow label="Protocol received">{formatAda(ledger.protocolFee)}</ReceiptRow>
          <ReceiptRow label={`Service sales · ${v.sales}`}>{formatAda(ledger.sales)}</ReceiptRow>
          <ReceiptRow label="Developer received from sales">{formatAda(ledger.serviceIncome)}</ReceiptRow>
          <ReceiptRow label="Sales shared with backers">{formatAda(ledger.shares)}</ReceiptRow>
          <ReceiptRow label="Separate reserve returned">{formatAda(ledger.returned)}</ReceiptRow>
          <ReceiptRow label="Network fees paid by senders">{formatAda(ledger.networkFees)}</ReceiptRow>
        </> : <>
          {accepted && <>
            <ReceiptRow label={`Service sales · ${v.sales}`}>{formatAda(s.gross)}</ReceiptRow>
            <ReceiptRow label="Sales held for approving backers">{formatAda(s.pool)}</ReceiptRow>
          </>}
          <ReceiptRow label="Separate developer reserve">{formatAda(s.reserve)}</ReceiptRow>
          <ReceiptRow label="Total still locked">{formatAda(s.balance)}</ReceiptRow>
        </>}
      </Receipt>
      <section className="stack-sm" aria-label="Backers and votes">
        <h2 className="section-title">Who approved the work?</h2>
        <p>Payment requires at least {terms.quorum} keys and {terms.minimumYes} of {terms.goal} units.
          One person can control several keys. Nobody can spend your deposit without your yes.</p>
        {evidence !== null && <>
          <p>Evidence · {safeVentureText(evidence, v.evidenceHex)
            ? <Evidence text={evidence} /> : <em>Unreadable evidence</em>}</p>
          <p>{approvals} · {resolved
            ? (accepted ? "Approved" : "Declined")
            : decision.approved ? "Threshold met" : "Threshold not met"}</p>
        </>}
        {!s.backers.length && <p>No deposits recorded.</p>}
        {s.backers.map((b, i) => {
          const refund = ledger?.refundByAddress.get(b.refundTo);
          const share = ledger?.shareByAddress.get(b.refundTo) ?? 0n;
          return (
            <div key={b.key} className="stack-xs">
              <p><strong>Backer {i + 1}</strong> · <AddressText address={b.refundTo} /></p>
              <p>{b.units} {b.units === 1 ? "unit" : "units"} · Deposited {formatAda(b.deposit)}
                {evidence !== null && ` · ${b.ballot === undefined ? "Did not vote" : b.ballot ? "Voted yes" : "Voted no"}`}</p>
              {ledger && <p>{refund !== undefined ? `Refunded ${formatAda(refund)} · No sales rights`
                : `Sales received ${formatAda(share)} · Net ${formatAda(share - b.deposit)} before network fees`}</p>}
              {live && accepted && !b.ballot && <p>Deposit returned at resolution. No sales rights.</p>}
            </div>
          );
        })}
      </section>
      <section className="stack-sm" aria-label="Service offer">
        <h2 className="section-title">What a customer buys</h2>
        <p><bdi>{safeVentureText(terms.offer, terms.offerHex) ? terms.offer : "Unreadable offer"}</bdi></p>
        <p>Each {formatAda(terms.price)} purchase pays the developer {formatAda(terms.price - terms.perSale)} immediately
          and sets aside {formatAda(terms.perSale)} for the backers who paid for delivery.</p>
        <p className="field__hint">Only purchases through this contract count. Buyers arrange delivery separately.
          There is no guaranteed service, refund or income. Test ada only.</p>
        {accepted && <VentureScenario venture={v} summary={s} />}
      </section>
      <details className="more">
        <summary>Original terms and addresses</summary>
        <div className="more__body stack-sm">
          <Receipt label="Signed terms">
            <ReceiptRow label="Developer"><AddressText address={terms.developer} /></ReceiptRow>
            <ReceiptRow label="Unit price">{formatAda(terms.unitPrice)}</ReceiptRow>
            <ReceiptRow label="Funding deadline">{formatUtcDateTime(terms.fundingDeadline)}</ReceiptRow>
            <ReceiptRow label="Delivery deadline">{formatUtcDateTime(terms.deliveryDeadline)}</ReceiptRow>
            <ReceiptRow label="Voting closes">{formatUtcDateTime(terms.voteClose)}</ReceiptRow>
            <ReceiptRow label="Sales window after resolution expiry">{formatSpan(terms.saleWindow)}</ReceiptRow>
            {v.salesClose !== null && <ReceiptRow label="Sales close">{formatUtcDateTime(v.salesClose)}</ReceiptRow>}
            <ReceiptRow label="Fee on accepted deposits">{formatFeePercent(terms.fee)} · waived below 2 tADA</ReceiptRow>
            <ReceiptRow label="Fee address"><AddressText address={terms.feeTo} /></ReceiptRow>
            <ReceiptRow label="Project policy">{detail.protocol.policyId}</ReceiptRow>
            <ReceiptRow label="Project ID">{detail.live?.id ?? receipt?.id}</ReceiptRow>
          </Receipt>
        </div>
      </details>
      {ledger && receipt && <>
        <VentureEvents history={receipt} plan={plan} />
        <LedgerExport label="Download project ledger" filename={`project-${receipt.id}.csv`} csv={ledger.csv} />
      </>}
    </div>
  );
}
