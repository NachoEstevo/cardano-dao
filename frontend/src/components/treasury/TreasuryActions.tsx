import { useState, type FormEvent } from "react";
import type { LiveTreasury } from "cardao-build-off-chain";

import { formatAda, formatUtcDateTime, sanitizeOnChainText } from "../../chain/format";
import { treasuryPhase, type TreasuryDetail } from "../../chain/treasuries";
import { treasuryOwnsKey, treasuryWalletProblem } from "../../chain/treasuryActions";
import { invoiceCeiling, readInvoice, saleAllowed } from "../../chain/treasuryForms";
import { Button, Field } from "../../ui";
import { EvidenceReview, useEvidenceReview } from "../campaign/EvidenceReview";
import { AddressText } from "../campaign/Receipt";
import { useTreasuryTransaction, type TreasuryWalletProps } from "./TreasuryTransaction";

type Props = TreasuryWalletProps & { live: LiveTreasury; summary: TreasuryDetail["summary"] };
type Member = Props["summary"]["members"][number];
type Transaction = ReturnType<typeof useTreasuryTransaction>;

function InvoiceForm({ live, member, tx }: { live: LiveTreasury; member: Member; tx: Transaction }) {
  const [evidence, setEvidence] = useState("");
  const review = useEvidenceReview(evidence.trim(), `${live.unit}:${member.key}`);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (tx.locked || !review.ready) return;
    const data = new FormData(event.currentTarget);
    tx.prepare(() => ({ action: "propose", live, invoice: readInvoice(data, member.key) }));
  };
  return (
    <form onSubmit={submit}>
      <fieldset className="stack-sm" disabled={tx.locked}>
        <legend>Propose an invoice</legend>
        <p>Proposing as <AddressText address={member.refundTo} />. This uses your only proposal for the term,
          even if rejected. Vote separately after confirmation.</p>
        <p>All fields are required and public forever. Keep private information out of the evidence.</p>
        <Field name="title" label="Work completed" hint="Up to 128 UTF-8 bytes." required />
        <Field name="evidence" label="Public evidence" value={evidence} onChange={event => setEvidence(event.target.value)}
          hint="Up to 128 UTF-8 bytes. Paste a public GitHub file link at a specific commit or describe the proof." required />
        <EvidenceReview review={review} disabled={tx.locked} />
        <Field name="recipient" label="Recipient’s Preprod address" spellCheck={false}
          hint="Verify the payee independently. Use a payment key outside the member list." required />
        <Field name="amount" label="Invoice amount (tADA)" inputMode="decimal"
          hint={`2 tADA to ${formatAda(invoiceCeiling(live.treasury))}. Use a decimal point and up to six decimal places.`} required />
        <Button variant="primary" type="submit" disabled={!review.ready}>Review invoice and fee</Button>
      </fieldset>
    </form>
  );
}

function Voting({ live, members, tx }: { live: LiveTreasury; members: Member[]; tx: Transaction }) {
  const invoice = live.treasury.pending!;
  const review = useEvidenceReview(invoice.evidence, `${live.unit}:${invoice.proposer}`);
  return (
    <div className="stack-md">
      <p>Check the work and payee. Votes are public. Your last confirmed vote before{" "}
        {formatUtcDateTime(invoice.voteClose)} counts. You pay the network fee.</p>
      <EvidenceReview review={review} disabled={tx.locked} cosigner />
      {members.map(({ key: voter, refundTo, units, ballot }) => (
        <div className="stack-sm" key={voter}>
          <p><AddressText address={refundTo} /> · {units} units</p>
          {ballot !== undefined && <p>Your confirmed vote is {ballot ? "YES" : "NO"}.</p>}
          <div className="row-actions">
            {[true, false].filter(choice => choice !== ballot).map(approve => (
              <Button key={String(approve)} disabled={tx.locked || (approve && !review.ready)}
                onClick={() => tx.prepare(() => ({ action: "vote", live, voter, approve }))}>
                {ballot === undefined ? "Vote" : "Change vote to"} {approve ? "YES" : "NO"}
              </Button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function TreasuryActions(props: Props) {
  return <Actions key={props.live.unit} {...props} />;
}

function Actions(props: Props) {
  const { live, summary, wallet: { session }, providerPlan, nowMs, onOpenWalletDialog } = props;
  const tx = useTreasuryTransaction(props, live);
  const t = live.treasury;
  const { terms } = t;
  const phase = treasuryPhase(t, nowMs);
  const problem = treasuryWalletProblem(providerPlan, session);
  const members = summary.members.filter(m => treasuryOwnsKey(session, m.key));

  function controls() {
    if (phase === "refund" || phase === "settle") {
      return (
        <>
          <p>{phase === "refund" ? "Funding fell short. Return each deposit in full." : "Split the remaining pool by units."}
            {" "}The founder gets the reserve separately. Anyone can settle and pay the network fee.</p>
          <Button variant="primary" onClick={() => tx.prepare(() => ({ action: "settle", live }))}>
            {session ? phase === "refund" ? "Review refunds" : "Review settlement" : "Connect a wallet to settle"}
          </Button>
        </>
      );
    }

    if (phase === "resolve") {
      return (
        <>
          <p>Voting ended. {summary.decision.approved
            ? `Resolving pays ${formatAda(t.pending!.amount)} to the invoice recipient.`
            : "Resolving clears the invoice without a payment."} Anyone can resolve and pay the network fee.
            {nowMs >= terms.closesAt && " Resolve before settling."}</p>
          <Button variant="primary" onClick={() => tx.prepare(() => ({ action: "resolve", live }))}>
            {session ? "Review resolution" : "Connect a wallet to resolve"}
          </Button>
        </>
      );
    }

    if (phase === "funding") {
      const unjoined = members.filter(m => !m.joined);
      if (!session) return <Button onClick={onOpenWalletDialog}>Connect an invited wallet to join</Button>;
      if (!unjoined.length) return <p>{members.length ? "Your deposit is confirmed." : "This wallet has no invited key."}
        {" "}All members must join before sales or invoices can start.</p>;
      return (
        <>
          <p>Joining locks your deposit until settlement. If funding fails, you can recover it in full.
            Otherwise spending can reduce your share. You pay the network fee separately.</p>
          {unjoined.map(({ key: member, refundTo, deposit }) => (
            <div className="stack-sm" key={member}>
              <p>Join as <AddressText address={refundTo} /></p>
              <Button variant="primary" onClick={() => tx.prepare(() => ({ action: "join", live, member }))}>
                Review deposit · {formatAda(deposit)}
              </Button>
            </div>
          ))}
        </>
      );
    }

    if (phase === "operating") {
      if (nowMs >= terms.closesAt - terms.voteWindow) return <p>There is no time left for a full vote.</p>;
      if (invoiceCeiling(t) < 2_000_000n) return <p>The remaining spending limit cannot cover a 2 tADA invoice.</p>;
      if (summary.members.every(m => m.proposed)) return <p>Every member has already proposed an invoice this term.</p>;
    }
    if (!session) return <Button onClick={onOpenWalletDialog}>
      {phase === "voting" ? "Connect a member wallet to vote" : "Connect a member wallet to propose"}
    </Button>;
    if (!members.length) return <p>This wallet has no member key. Only members can propose or vote.</p>;
    if (phase === "voting") return <Voting live={live} members={members} tx={tx} />;
    const proposers = members.filter(m => !m.proposed);
    if (!proposers.length) return <p>This wallet has used all its proposals for the term.</p>;
    return proposers.map(member => <InvoiceForm key={member.key} live={live} member={member} tx={tx} />);
  }

  const purchase = (
    <div className="stack-sm">
      <p><bdi>{sanitizeOnChainText(terms.offer)}</bdi></p>
      <p>Buying sends {formatAda(terms.price)} to the treasury immediately.
        The payment is final. Delivery is not guaranteed. You get no membership or automatic refund.</p>
      <Button onClick={() => tx.prepare(() => ({ action: "buy", live }))}>
        {session ? "Review purchase" : "Connect a wallet to buy"} · {formatAda(terms.price)}
      </Button>
    </div>
  );

  return (
    <div className="action">
      <div hidden={tx.locked}>
        <fieldset className="stack-md" disabled={tx.locked}>
          <legend className="sr-only">Treasury actions</legend>
          {problem ? <p role="alert">{problem}</p> : (
            <>
              {controls()}
              {summary.funded && nowMs < terms.closesAt && (
                !saleAllowed(t) ? <p>Another sale would exceed the receipts limit.</p> :
                members.length ? (
                  <details className="more">
                    <summary>Buy from your own treasury</summary>
                    <div className="more__body">{purchase}</div>
                  </details>
                ) : purchase
              )}
            </>
          )}
        </fieldset>
      </div>
      {tx.status}
    </div>
  );
}
