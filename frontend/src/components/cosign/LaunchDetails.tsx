import type { StrictLaunchReview } from "cardao-build-off-chain";
import { Fragment } from "react";
import { approvalPower } from "../../chain/backingTerms";
import {
  computeProtocolFee, formatAda, formatFeePercent, formatSpan, formatUtcDateTime,
  MIN_PROTOCOL_FEE_LOVELACE, sanitizeOnChainText, shortenHash,
} from "../../chain/format";
import { Button, Notice } from "../../ui";
import { Avatar } from "../Avatar";
import { Receipt, ReceiptRow } from "../campaign/Receipt";
import { floorsForGoal } from "../tower/towerModel";

export interface LaunchPlan {
  readonly review: Pick<StrictLaunchReview,
    "terms" | "launchKeys" | "signed" | "missing" | "signer" | "unit" | "network" | "txHash" |
    "payer" | "networkFee" | "collateralAtRisk" | "validFrom" | "validUntil">;
  readonly sponsor: string;
  readonly developer: string;
  readonly price: bigint;
  readonly myKeys: readonly string[] | null;
}

export function launchPicture({ review, price }: LaunchPlan) {
  const goal = BigInt(review.terms.goal) * price;
  return {
    planFor: goal,
    spec: {
      seed: review.unit.slice(-64), funded: 0, paid: 0, floors: floorsForGoal(goal),
      shares: review.terms.milestones.map(m => Number(m.unitPrice)),
    },
  };
}

export function LaunchDetails({ plan, unit, now, confirmed, busyLabel, onConnect, onSign, onSubmit }: {
  readonly plan: LaunchPlan;
  readonly unit: "ADA" | "tADA";
  readonly now: number;
  readonly confirmed: boolean;
  readonly busyLabel: string | null;
  readonly onConnect: () => void;
  readonly onSign: () => void;
  readonly onSubmit: () => void;
}) {
  const { review, sponsor, developer, price, myKeys } = plan;
  const { terms, launchKeys, signer } = review;
  const keys = [...new Set([...launchKeys, ...terms.approvers])];
  const amount = (value: bigint) => formatAda(value, { unit });
  const role = (key: string) => [
    key === sponsor && "Sponsor", key === developer && "Developer", terms.approvers.includes(key) && "Approver",
  ].filter(Boolean).join(" / ");
  const power = approvalPower(terms, myKeys && { addresses: [], keyHashes: myKeys });
  const expired = now >= review.validUntil;
  const busy = busyLabel !== null;
  return (
    <>
      <header className="stack-xs">
        <p className="campaign__stage">{confirmed ? "Campaign launched" : "Review a joint launch"} · {review.network}</p>
        <h1 id="cosign-title" className="campaign__title"><bdi style={{ whiteSpace: "pre-wrap" }}>{sanitizeOnChainText(terms.title)}</bdi></h1>
        <p>Signing accepts these public campaign terms. It does not approve a payment or accept any delivery.</p>
      </header>
      <dl className="facts">
        <div><dt>funding goal</dt><dd className="figure">{amount(price * BigInt(terms.goal))}</dd></div>
        {!confirmed && !expired && (
          <div><dt>left to submit</dt><dd className="figure">{formatSpan(review.validUntil - now)}</dd></div>
        )}
      </dl>
      <div className="stack-xs">
        <h2 className="section-title">Public brief</h2>
        <p className="story__brief"><bdi style={{ whiteSpace: "pre-wrap" }}>{sanitizeOnChainText(terms.brief)}</bdi></p>
        <Receipt label="Funding terms">
          <ReceiptRow label="Units for sale">{terms.goal} at {amount(price)} each</ReceiptRow>
          <ReceiptRow label="Minimum contribution">{terms.minimum} {terms.minimum === 1 ? "unit" : "units"} · {amount(price * BigInt(terms.minimum))}</ReceiptRow>
          <ReceiptRow label="Funding closes">{formatUtcDateTime(terms.fundingDeadline)}</ReceiptRow>
        </Receipt>
      </div>

      <div className="stack-sm">
        <h2 className="section-title">Payments if fully funded</h2>
        <p>Each payment needs separate approval. The protocol takes {formatFeePercent(terms.fee)} from each payment
          and waives fees below {amount(MIN_PROTOCOL_FEE_LOVELACE)}. Only unspent funds can be refunded.</p>
        <dl className="kv-list">
          <dt>Developer</dt><dd className="mono">{terms.developer}</dd>
          <dt>Fee recipient</dt><dd className="mono">{terms.feeTo}</dd>
        </dl>
        {terms.milestones.map(({ deadline, unitPrice }, i) => {
          const gross = unitPrice * BigInt(terms.goal);
          const fee = computeProtocolFee(gross, BigInt(terms.fee));
          return (
            <Receipt key={i} label={`Milestone ${i + 1}`}>
              <ReceiptRow label={`Milestone ${i + 1} by`}>{formatUtcDateTime(deadline)}</ReceiptRow>
              <ReceiptRow label={`${amount(unitPrice)} per unit`}>{amount(gross)}</ReceiptRow>
              <ReceiptRow label="Developer gets">{amount(gross - fee)}</ReceiptRow>
              <ReceiptRow label="Protocol gets">{amount(fee)}</ReceiptRow>
            </Receipt>
          );
        })}
      </div>

      <div className="stack-xs">
        <h2 className="section-title">Who controls payments</h2>
        <p>Payments and early refunds require {terms.quorum} of {terms.approvers.length} approval keys.
          One person can hold several keys.</p>
        {sponsor === developer && <p>The sponsor and developer share a payment key.</p>}
        {terms.approvers.includes(sponsor) && <p>{terms.quorum === 1
          ? "The sponsor can approve alone." : "The sponsor also holds an approval key."}</p>}
        {power?.matches ? <p>This wallet holds {power.matches} approval {power.matches === 1 ? "key" : "keys"}.
          {power.canApprove && " It can approve alone."}{power.canBlock && " It can block payment."}
          {myKeys?.includes(developer) && " It also holds the developer key."}</p> : null}
      </div>

      <div className="stack-xs">
        <h2 className="section-title">{launchKeys.length - review.missing.length} of {launchKeys.length} launch signatures</h2>
        <ul className="people" aria-label="Launch signers and payment approvers">
          {keys.map(key => (
            <li key={key} className="people__row">
              <Avatar seed={key} size={32} />
              <div>
                <strong>{role(key)}{myKeys?.includes(key) && " · You"}</strong>
                <p className="mono" title={key}>{shortenHash(key, 6, 6)}</p>
              </div>
              {!launchKeys.includes(key)
                ? <span className="people__value badge">Not required</span>
                : review.signed.includes(key)
                ? <span className="people__value badge badge--success">Signed</span>
                : <span className="people__value badge">Waiting</span>}
            </li>
          ))}
        </ul>
        <p>The sponsor funds the launch. The reserve returns to the sponsor when the campaign closes.</p>
        <dl className="kv-list">
          <dt>Sponsor</dt><dd className="mono">{terms.sponsor}</dd>
        </dl>
        <Receipt label="Launch costs">
          <ReceiptRow label="Sponsor reserve">{amount(terms.reserve)}</ReceiptRow>
          <ReceiptRow label="Network fee">{amount(review.networkFee)}</ReceiptRow>
          <ReceiptRow label="Sponsor collateral at risk">{amount(review.collateralAtRisk)}</ReceiptRow>
          {review.validFrom !== null && <ReceiptRow label="Valid from">{formatUtcDateTime(review.validFrom)}</ReceiptRow>}
          <ReceiptRow label="Expires">{formatUtcDateTime(review.validUntil)}</ReceiptRow>
        </Receipt>
      </div>
      <details className="more">
        <summary>Transaction and keys</summary>
        <dl className="kv-list more__body">
          <dt>Campaign token</dt><dd className="mono">{review.unit}</dd>
          <dt>Transaction ID</dt><dd className="mono">{review.txHash}</dd>
          <dt>Fee payer</dt><dd className="mono">{review.payer}</dd>
          {keys.map(key => (
            <Fragment key={key}><dt>{role(key)}</dt><dd className="mono">{key}</dd></Fragment>
          ))}
        </dl>
      </details>

      {confirmed ? (
        <a className="btn btn--primary btn--lg" href={`#/campaign/${review.unit.slice(-64)}`}>Open campaign</a>
      ) : expired && !busy ? (
        <Notice tone="warning" title="Launch expired">Ask the sponsor for a new transaction.</Notice>
      ) : !review.missing.length ? (
        <Button variant="primary" size="lg" loading={busy} onClick={onSubmit}>{busyLabel ?? "Send launch to Cardano"}</Button>
      ) : !myKeys ? (
        <Button variant="primary" size="lg" onClick={onConnect}>Connect wallet</Button>
      ) : signer ? (
        <div className="stack-sm">
          <p>No funds or collateral from this wallet will be used. Signing adds your key to the launch.</p>
          <Button variant="primary" size="lg" loading={busy} onClick={onSign}>
            {busyLabel ?? `Sign launch as ${role(signer).toLowerCase()}`}
          </Button>
        </div>
      ) : (
        <p>This wallet has no signature to add. Share this copy with the next launch signer.</p>
      )}
    </>
  );
}
