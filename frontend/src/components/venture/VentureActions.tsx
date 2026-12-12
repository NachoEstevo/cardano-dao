import { useState, type FormEvent } from "react";
import type { LiveVenture } from "cardao-build-off-chain";

import { formatAda, formatUtcDateTime } from "../../chain/format";
import { safeVentureTerms, safeVentureText, ventureOwnsKey, ventureWalletProblem } from "../../chain/ventureActions";
import { backingLimit, publicVentureText, saleAvailable } from "../../chain/ventureForms";
import { venturePhase, type VentureSummary } from "../../chain/ventures";
import { Button, Field } from "../../ui";
import { EvidenceReview, useEvidenceReview } from "../campaign/EvidenceReview";
import { AddressText } from "../campaign/Receipt";
import { useVentureTransaction, type VentureWalletProps } from "./VentureTransaction";

type Props = VentureWalletProps & { live: LiveVenture; summary: VentureSummary };
type ActionProps = { live: LiveVenture; tx: ReturnType<typeof useVentureTransaction> };
type Backer = VentureSummary["backers"][number];

function Backing({ live, tx, refundTo, limit }: ActionProps & { refundTo: string; limit: number }) {
  const [units, setUnits] = useState(1);
  const { terms } = live.venture;
  const deposit = formatAda(BigInt(units) * terms.unitPrice);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!tx.locked) tx.prepare(() => ({ action: "back", live, refundTo, units }));
  };
  return (
    <form className="stack-sm" onSubmit={submit}>
      <label className="field">
        <span className="field__label">Units to back</span>
        <select name="units" className="field__input" value={units} onChange={event => setUnits(Number(event.target.value))}>
          {Array.from({ length: limit }, (_, i) => <option key={i} value={i + 1}>
            {i + 1} · {formatAda(BigInt(i + 1) * terms.unitPrice)}
          </option>)}
        </select>
      </label>
      <p>You can deposit once. This limit leaves room for at least {terms.quorum} payment keys.
        Refunds and any sales payouts go to <AddressText address={refundTo} />.</p>
      <p>If you vote YES and the project passes, you spend your deposit and share sales by units.
        A NO vote or no vote gets a full refund when someone resolves the project.</p>
      <label className="field__label" key={units}>
        <input type="checkbox" required /> I agree to lock {deposit} until resolution. I could spend it all and earn nothing from sales.
      </label>
      <Button variant="primary" type="submit">Review deposit · {deposit}</Button>
    </form>
  );
}

function Delivery({ live, tx }: ActionProps) {
  const [input, setInput] = useState("");
  const evidence = input.trim();
  const review = useEvidenceReview(evidence, live.unit);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (tx.locked || !review.ready) return;
    tx.prepare(() => ({ action: "deliver", live, evidence: publicVentureText(evidence, "the evidence", 128) }));
  };
  return (
    <form className="stack-sm" onSubmit={submit}>
      <p>All units are funded. Submit proof by {formatUtcDateTime(live.venture.terms.deliveryDeadline)} to start voting.</p>
      <Field name="evidence" label="Public evidence" value={input} onChange={event => setInput(event.target.value)}
        hint="Link a public GitHub file at a specific commit or describe the proof. Up to 128 UTF-8 bytes. Leave out private details."
        required />
      <EvidenceReview review={review} disabled={tx.locked} />
      <label key={evidence} className="field__label">
        <input type="checkbox" required /> I checked this evidence and understand I can’t replace it once published.
      </label>
      <Button variant="primary" type="submit" disabled={!review.ready}>Review delivery and fee</Button>
    </form>
  );
}

function Ballot({ live, tx, backer, canApprove }: ActionProps & { backer: Backer; canApprove: boolean }) {
  const { key: voter, refundTo, units, deposit, ballot } = backer;
  const vote = (approve: boolean) => tx.prepare(() => ({ action: "vote", live, voter, approve }));
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!tx.locked && canApprove && ballot !== true) vote(true);
  };
  return (
    <form className="stack-sm" onSubmit={submit}>
      <p><AddressText address={refundTo} /> · {units} {units === 1 ? "unit" : "units"} · {formatAda(deposit)}</p>
      {ballot !== undefined && <p>Your confirmed vote is {ballot ? "YES" : "NO"}.</p>}
      {ballot !== true && canApprove && (
        <label className="field__label">
          <input type="checkbox" required /> I checked the work. If it passes, I agree to spend {formatAda(deposit)} even if there are no sales.
        </label>
      )}
      <div className="row-actions">
        {ballot !== true && <Button type="submit" disabled={!canApprove}>{ballot === false ? "Change vote to YES" : "Vote YES"}</Button>}
        {ballot !== false && <Button onClick={() => vote(false)}>{ballot === true ? "Change vote to NO" : "Vote NO"}</Button>}
      </div>
    </form>
  );
}

function AfterDelivery({ live, tx, voters, buyer }: ActionProps & { voters: Backer[]; buyer: string }) {
  const { terms, evidence, evidenceHex, salesClose } = live.venture;
  const safe = safeVentureTerms(terms) && evidence !== null && safeVentureText(evidence, evidenceHex);
  const review = useEvidenceReview(safe ? evidence : "", live.unit);
  const ready = safe && review.ready;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!tx.locked && ready) tx.prepare(() => ({ action: "buy", live, buyer }));
  };
  const check = !safe ? <p role="alert">The project or its evidence contains unreadable or hidden text. Payments are disabled.</p>
    : review.status === "missing" || review.status === "invalid"
      ? <p role="alert">GitHub could not verify this public file. Payments are disabled.</p>
      : <EvidenceReview review={review} disabled={tx.locked} cosigner />;

  if (salesClose === null) {
    if (!voters.length) return <p>Only backers can vote. Connect a wallet that funded this project.</p>;
    return (
      <>
        <p>You can change your vote. Your last public vote confirmed before {formatUtcDateTime(terms.voteClose)} counts.
          YES spends your deposit only if both approval thresholds pass. NO or no vote means a full refund at resolution.
          Each vote costs a network fee.</p>
        {check}
        {voters.map(backer => <Ballot key={backer.key} live={live} tx={tx} backer={backer} canApprove={ready} />)}
      </>
    );
  }

  if (!saleAvailable(live.venture)) return <p>Another purchase would exceed the sales limit.</p>;
  if (!safe) return check;
  return (
    <form className="stack-sm" onSubmit={submit}>
      <p>One purchase · <bdi>{terms.offer}</bdi></p>
      <p>You pay {formatAda(terms.price)} now, plus a network fee. The developer gets {formatAda(terms.price - terms.perSale)} and
        the backer pool gets {formatAda(terms.perSale)}. Keep the transaction ID and arrange delivery with the developer.</p>
      {check}
      <label className="field__label">
        <input type="checkbox" required /> I agree to pay once for this service. Payment is final even if the developer never delivers.
      </label>
      <Button variant="primary" type="submit" disabled={!ready}>Review purchase · {formatAda(terms.price)}</Button>
    </form>
  );
}

export function VentureActions(props: Props) {
  return <Actions key={props.live.unit} {...props} />;
}

function Actions(props: Props) {
  const { live, summary, wallet: { session }, providerPlan, nowMs, onOpenWalletDialog } = props;
  const tx = useVentureTransaction(props, live);
  const phase = venturePhase(live.venture, nowMs);
  const problem = ventureWalletProblem(providerPlan, session);

  function controls() {
    if (problem) return <p role="alert">{problem}</p>;
    if (phase === "resolve" || phase === "settle") {
      const approved = summary.decision.approved;
      const settle = phase === "settle";
      return <>
        {settle ? (
          <p>Sales ended. Return the {formatAda(summary.reserve)} reserve to the developer.
            {summary.pool ? ` Split ${formatAda(summary.pool)} among paying backers by units.` : " There were no sales to split."}</p>
        ) : approved ? (
          <p>Backers approved the work. Release YES deposits, refund the rest and start sales.</p>
        ) : (
          <p>The project did not pass. Return every deposit in full and the {formatAda(summary.reserve)} reserve to the developer.</p>
        )}
        <p>Anyone can submit this transaction and pay the network fee.</p>
        <Button variant="primary" onClick={() => tx.prepare(() => ({ action: phase, live }))}>
          {!session ? "Connect a wallet to continue" : settle ? "Review settlement" : approved ? "Review resolution" : "Review refunds"}
        </Button>
      </>;
    }

    if (!session?.paymentKeyHash) {
      const labels = { funding: "back this project", delivery: "submit evidence", voting: "vote", sales: "buy one service" };
      return <Button onClick={onOpenWalletDialog}>Connect a wallet to {labels[phase]}</Button>;
    }

    const voters = summary.backers.filter(backer => ventureOwnsKey(session, backer.key));
    if (phase === "voting" || phase === "sales") {
      return <AfterDelivery live={live} tx={tx} voters={voters} buyer={session.paymentKeyHash} />;
    }
    if (!safeVentureTerms(live.venture.terms)) return <p role="alert">The project contains unreadable or hidden text.</p>;
    const developer = ventureOwnsKey(session, summary.developerKey);
    if (phase === "delivery") return developer ? <Delivery live={live} tx={tx} /> :
      <p>Funding is complete. Only the developer can submit evidence. Backers vote after delivery.</p>;
    if (developer) return <p>This wallet controls the developer key. Share the project with potential backers.</p>;
    if (voters.length) return <p>This wallet has already backed the project. You can vote after delivery.</p>;
    const limit = backingLimit(live.venture.terms, summary.backers.length, summary.decision.fundedUnits);
    return <Backing live={live} tx={tx} refundTo={session.address} limit={limit} />;
  }

  return (
    <div className="action">
      <div hidden={tx.locked}>
        <fieldset className="stack-md" disabled={tx.locked} key={`${live.utxo.input.txHash}:${session?.address}:${phase}`}>
          <legend className="sr-only">Project actions</legend>
          {controls()}
        </fieldset>
      </div>
      {tx.status}
    </div>
  );
}
