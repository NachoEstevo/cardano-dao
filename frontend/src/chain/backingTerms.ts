import type { Terms } from "cardao-build-off-chain";
import type { WalletIdentity } from "../components/campaign/campaignRoles";
import { loadMeshCore } from "../lib/offchain";

/** Creation requires the sponsor key. Other signatures cannot be inferred from the datum. */
export async function offerRoles({
  sponsor, developer, approvers,
}: Pick<Terms, "sponsor" | "developer" | "approvers">) {
  const { deserializeAddress } = await loadMeshCore();
  const sponsorKey = deserializeAddress(sponsor).pubKeyHash;
  const developerKey = deserializeAddress(developer).pubKeyHash;
  if (!sponsorKey || !developerKey) throw new Error("Cannot verify campaign payment keys.");
  return {
    sharedPaymentKey: sponsorKey === developerKey,
    sponsorApproves: approvers.some(key => key.toLowerCase() === sponsorKey),
  };
}

export function approvalPower(
  { approvers, quorum }: Pick<Terms, "approvers" | "quorum">,
  identity: WalletIdentity | null,
) {
  if (!identity?.keyHashes.length) return null;
  // Count listed keys once each, even if a wallet reports several addresses per key.
  const matches = approvers.filter(key => identity.keyHashes.includes(key.toLowerCase())).length;
  return { matches, canApprove: matches >= quorum, canBlock: approvers.length - matches < quorum };
}
