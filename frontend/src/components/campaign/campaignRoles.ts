import type { Campaign } from "cardao-build-off-chain";

import type { ConnectedWalletSession } from "../../wallet/cip30";
import { computeContributorPositions } from "./campaignViewModel";

export type CampaignRole = "sponsor" | "developer" | "approver" | "contributor";

export const ROLE_LABELS: Record<CampaignRole, string> = {
  sponsor: "Sponsor",
  developer: "Developer",
  approver: "Approver",
  contributor: "Contributor",
};

/** What the connected wallet can be matched by. */
export interface WalletIdentity {
  readonly addresses: readonly string[];
  readonly keyHashes: readonly string[];
}

export interface CampaignInvolvement {
  readonly roles: readonly CampaignRole[];
  /** Units this wallet holds across all of its refund addresses. */
  readonly units: number;
  /** What a refund would pay this wallet now. */
  readonly refundableLovelace: bigint;
}

type IdentitySession = Pick<
  ConnectedWalletSession,
  "address" | "addresses" | "paymentKeyHash" | "paymentKeyHashes"
>;

function unique(values: readonly (string | null)[]): string[] {
  return [...new Set(values.map((value) => (value ?? "").trim().toLowerCase()).filter(Boolean))];
}

export function walletIdentity(session: IdentitySession | null): WalletIdentity | null {
  if (session === null) return null;
  return {
    addresses: unique([session.address, ...session.addresses]),
    keyHashes: unique([session.paymentKeyHash, ...session.paymentKeyHashes]),
  };
}

/** Every role the wallet has in a campaign. One wallet can hold several. */
export function campaignInvolvement(
  campaign: Campaign,
  identity: WalletIdentity | null,
  nowMs: number,
): CampaignInvolvement {
  if (identity === null) return { roles: [], units: 0, refundableLovelace: 0n };

  const { terms } = campaign;
  const owns = (address: string) => identity.addresses.includes(address.trim().toLowerCase());
  const mine = computeContributorPositions(campaign, nowMs, identity.addresses).filter(
    (position) => position.isConnectedWallet,
  );

  const roles: CampaignRole[] = [];
  if (owns(terms.sponsor)) roles.push("sponsor");
  if (owns(terms.developer)) roles.push("developer");
  if (terms.approvers.some((hash) => identity.keyHashes.includes(hash.toLowerCase()))) {
    roles.push("approver");
  }
  if (mine.length > 0) roles.push("contributor");

  return {
    roles,
    units: mine.reduce((sum, position) => sum + position.units, 0),
    refundableLovelace: mine.reduce((sum, position) => sum + position.recoverableLovelace, 0n),
  };
}
