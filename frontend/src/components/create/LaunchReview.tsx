import { useEffect, useRef } from "react";
import type { CosignShareBundle } from "../../chain/cosignShare";
import { formatAda, formatUtcDateTime } from "../../chain/format";
import type { SponsorReview } from "../../chain/sponsorLaunch";
import { Button } from "../../ui";
import { CosignShareCard } from "../campaign/CosignShareCard";
import { Receipt, ReceiptRow } from "../campaign/Receipt";

export function LaunchReview({ review, bundle, busy, onSign, onDismiss }: {
  review: SponsorReview; bundle: CosignShareBundle | null; busy: boolean;
  onSign: () => void; onDismiss: () => void;
}) {
  const { tx, roles } = review;
  const { fee, validUntil, recipients, campaignId } = tx.summary;
  const reserve = recipients[0]!.lovelace;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [bundle]);
  return (
    <section className="stack-sm" aria-labelledby="launch-review">
      <h2 ref={heading} tabIndex={-1} id="launch-review" className="section-title">
        {bundle ? "Share the signed launch" : "Your cost as sponsor"}
      </h2>
      {!bundle ? <>
        <Receipt label="Exact launch costs">
          <ReceiptRow label="Reserve">{formatAda(reserve)}</ReceiptRow>
          <ReceiptRow label="Network fee">{formatAda(fee)}</ReceiptRow>
          <ReceiptRow label="Total if confirmed">{formatAda(reserve + fee)}</ReceiptRow>
          <ReceiptRow label="At risk if script validation fails">{formatAda(tx.built.collateral?.total ?? 0n)}</ReceiptRow>
          <ReceiptRow label="Valid until">{formatUtcDateTime(validUntil!)}</ReceiptRow>
        </Receipt>
        <p>These {roles.size} payment keys must sign the same launch. One wallet can control several keys.</p>
        <ul>{Array.from(roles, ([key, role]) =>
          <li key={key}>{role} · <bdi className="mono">{key}</bdi></li>
        )}</ul>
        <p>Signing creates a private link or file for the team. The campaign opens after everyone signs
          and Cardano confirms the transaction. Keep your wallet inputs unspent until then.</p>
        <Button variant="primary" loading={busy} onClick={onSign}>Sign and prepare invitation</Button>
      </> : <>
        <CosignShareCard bundle={bundle} launchRoles={roles} />
        <p>Give the latest copy to the next signer privately. After the final signer sends it and Cardano
          confirms, <a className="link" href={`#/campaign/${campaignId}`}>open the campaign</a>.</p>
        <p>Closing this view discards your local copy. It cannot revoke a signature already shared.</p>
      </>}
      <Button disabled={busy} onClick={onDismiss}>{bundle ? "Dismiss signed copy" : "Edit terms"}</Button>
    </section>
  );
}
