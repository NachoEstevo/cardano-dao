import type { Campaign } from "cardao-build-off-chain";
import { useCallback } from "react";

import { approvalPower, offerRoles } from "../../chain/backingTerms";
import { formatAda } from "../../chain/format";
import { useChainRead } from "../../chain/useChainRead";
import type { WalletIdentity } from "./campaignRoles";
import { computeContributionBounds, type ContributionPreview } from "./campaignViewModel";

function walletRole(campaign: Campaign, identity: WalletIdentity | null) {
  if (!identity) return "Connect a wallet to check its approval keys.";
  const power = approvalPower(campaign.terms, identity);
  if (!power) return "This wallet reported no payment keys to check.";
  if (!power.matches) return "This wallet has no matching key and cannot block a payout.";
  const keys = power.matches === 1 ? "1 key" : `${power.matches} keys`;
  const approve = power.canApprove ? ", enough to approve alone" : "";
  const block = power.canBlock ? "can block" : "cannot block";
  const overlap = identity.addresses.includes(campaign.terms.developer.toLowerCase())
    ? " It also lists the developer address." : "";
  return `This wallet matches ${keys}${approve}. It ${block} a payout.${overlap}`;
}

export function BackingTerms({ campaign, preview, identity, unit }: {
  readonly campaign: Campaign;
  readonly preview: ContributionPreview;
  readonly identity: WalletIdentity | null;
  readonly unit: "ADA" | "tADA";
}) {
  const { terms } = campaign;
  const read = useCallback(() => offerRoles(terms), [terms]);
  const { result } = useChainRead(read);
  const roles = result?.status === "ready" ? result.data : null;
  const sharedKey = roles?.sharedPaymentKey ?? (terms.sponsor === terms.developer);
  const sponsor = computeContributionBounds(campaign, terms.sponsor);
  const first = terms.milestones[0];
  if (!sponsor || !first) return null;
  const amount = (n: bigint) => formatAda(n, { unit });
  const contributed = BigInt(sponsor.existingUnits) * preview.pricePerUnitLovelace;

  return (
    <section className="stack-xs" aria-labelledby="backing-terms">
      <h2 id="backing-terms" className="section-title">Before you back this project</h2>
      <p>
        You fund the work described under About. That brief is locked on chain. No equity or guaranteed revenue.
        {terms.milestones.length > 1 && unit === "tADA" &&
          " Eligible Preprod projects may later let backers vote on club funds."}
      </p>
      <p>
        The sponsor address has contributed <strong>{amount(contributed)}</strong>.
        {" "}Its {amount(terms.reserve)} reserve returns separately at closing.{" "}
        {sharedKey
          ? "The developer’s payment key signed this offer as sponsor."
          : "The sponsor signed. Developer acceptance is unverified."}
        {roles?.sponsorApproves && " The sponsor key is also an approval key."}
        {result?.status === "error" && " Could not compare the payment keys."}
      </p>
      <p>
        Buying units adds no approval rights.{" "}
        {terms.approvers.length === 1 ? "One approval key controls each payout." : (
          <>Each payout needs signatures from <strong>{terms.quorum} of {terms.approvers.length}</strong> keys.
          {" "}One person can hold several.</>
        )}
        {" "}{walletRole(campaign, identity)}
      </p>
      <p>
        The first payout uses <strong>{amount(BigInt(preview.units) * first.unitPrice)}</strong> of this
        contribution. Only unspent funds can be refunded.
        {terms.milestones.length > 1 && " Approvers can pay all milestones on the same day."}
      </p>
    </section>
  );
}
