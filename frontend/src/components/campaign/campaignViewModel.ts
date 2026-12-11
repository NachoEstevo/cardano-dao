import type { Campaign, CosignNetwork } from "cardao-build-off-chain";

import type { CardanoNetwork } from "../../chain/config";
import { computeProtocolFee, utf8ByteLength } from "../../chain/format";
import { computeCampaignOverview } from "../CampaignCard";

export const MAX_EVIDENCE_BYTES = 128;

export interface MilestoneRowView {
  readonly index: number;
  readonly number: number;
  readonly unitPriceLovelace: bigint;
  readonly grossLovelace: bigint;
  readonly developerLovelace: bigint;
  readonly protocolFeeLovelace: bigint;
  readonly deadlineMs: number;
  readonly status: "paid" | "next" | "upcoming" | "overdue";
  readonly statusLabel: "Paid" | "Next" | "Upcoming" | "Missed";
  readonly evidence: string | null;
}

export interface ContributorPositionRow {
  readonly index: number;
  readonly refundTo: string;
  readonly units: number;
  readonly sharePct: number;
  readonly recoverableLovelace: bigint;
  readonly isConnectedWallet: boolean;
}

export interface ContributionBoundsView {
  readonly min: number;
  readonly max: number;
  readonly remainingUnits: number;
  readonly existingUnits: number;
  readonly mustBuyAllRemaining: boolean;
}

export interface ContributionPreview {
  readonly units: number;
  readonly pricePerUnitLovelace: bigint;
  readonly totalCostLovelace: bigint;
  readonly nextPositionUnits: number;
  readonly recoverableIfRefundedLovelace: bigint;
  readonly fillsGoal: boolean;
}

export interface RefundPayoutRow {
  readonly outputIndex: number;
  readonly role: "Sponsor reserve" | "Contributor refund";
  readonly address: string;
  readonly units: number | null;
  readonly lovelace: bigint;
}

export interface RefundPreview {
  readonly rows: readonly RefundPayoutRow[];
  readonly sponsorReserveLovelace: bigint;
  readonly totalContributorRefundLovelace: bigint;
  readonly remainingRateLovelace: bigint;
}

export function resolveCosignNetwork(
  network: CardanoNetwork,
  isDevnet: boolean,
): CosignNetwork {
  if (isDevnet) return "devnet";
  return network === "mainnet" ? "mainnet" : "preprod";
}

export function computeMilestoneSchedule(
  campaign: Campaign,
  nowMs: number,
): readonly MilestoneRowView[] {
  const overview = computeCampaignOverview(campaign, nowMs);
  const goalBig = BigInt(campaign.terms.goal);
  const feeBps = BigInt(campaign.terms.fee);

  return campaign.terms.milestones.map((m, index) => {
    const grossLovelace = goalBig * m.unitPrice;
    const protocolFeeLovelace = computeProtocolFee(grossLovelace, feeBps);
    const developerLovelace = grossLovelace - protocolFeeLovelace;
    const recordedEvidence = campaign.evidence[index] ?? null;

    let status: MilestoneRowView["status"];
    let statusLabel: MilestoneRowView["statusLabel"];
    if (recordedEvidence !== null) {
      status = "paid";
      statusLabel = "Paid";
    } else if (index === overview.milestonesPaid && overview.unitsLeft === 0) {
      if (nowMs >= m.deadline) {
        status = "overdue";
        statusLabel = "Missed";
      } else {
        status = "next";
        statusLabel = "Next";
      }
    } else {
      status = "upcoming";
      statusLabel = "Upcoming";
    }

    return {
      index,
      number: index + 1,
      unitPriceLovelace: m.unitPrice,
      grossLovelace,
      developerLovelace,
      protocolFeeLovelace,
      deadlineMs: m.deadline,
      status,
      statusLabel,
      evidence: recordedEvidence,
    };
  });
}

export function computeContributorPositions(
  campaign: Campaign,
  nowMs: number,
  connectedAddresses?: string | readonly string[] | null,
): readonly ContributorPositionRow[] {
  const overview = computeCampaignOverview(campaign, nowMs);
  const list =
    typeof connectedAddresses === "string"
      ? [connectedAddresses]
      : Array.isArray(connectedAddresses)
        ? connectedAddresses
        : [];
  const normalizedSet = new Set(list.map((a) => a.trim().toLowerCase()).filter(Boolean));

  return campaign.positions.map((pos, index) => ({
    index: index + 1,
    refundTo: pos.refundTo,
    units: pos.units,
    sharePct: campaign.terms.goal > 0 ? (pos.units / campaign.terms.goal) * 100 : 0,
    recoverableLovelace: BigInt(pos.units) * overview.remainingRate,
    isConnectedWallet: normalizedSet.has(pos.refundTo.trim().toLowerCase()),
  }));
}

export function computeContributionBounds(
  campaign: Campaign,
  refundTo?: string | null,
): ContributionBoundsView | null {
  const sold = campaign.positions.reduce((sum, p) => sum + p.units, 0);
  const left = campaign.terms.goal - sold;
  if (left <= 0) return null;

  const normalized = refundTo?.trim().toLowerCase() ?? "";
  const existing = normalized
    ? campaign.positions.find((p) => p.refundTo.trim().toLowerCase() === normalized)
    : undefined;

  const min = Math.min(campaign.terms.minimum, left);
  return {
    min,
    max: left,
    remainingUnits: left,
    existingUnits: existing?.units ?? 0,
    mustBuyAllRemaining: left < campaign.terms.minimum,
  };
}

export function computeContributionPreview(
  campaign: Campaign,
  units: number,
  refundTo?: string | null,
): { readonly ok: true; readonly preview: ContributionPreview } | { readonly ok: false; readonly error: string } {
  const bounds = computeContributionBounds(campaign, refundTo);
  if (bounds === null) {
    return { ok: false, error: "This campaign is already fully funded." };
  }
  if (!Number.isSafeInteger(units) || units < 1) {
    return { ok: false, error: "Enter a whole number of units (at least 1)." };
  }
  if (units > bounds.max) {
    return { ok: false, error: `Only ${bounds.max} units remain available.` };
  }
  if (units < bounds.min) {
    return {
      ok: false,
      error: bounds.mustBuyAllRemaining
        ? `Fewer than the minimum (${campaign.terms.minimum}) remain; you must buy all ${bounds.max} remaining units.`
        : `Minimum contribution is ${bounds.min} units.`,
    };
  }

  const pricePerUnitLovelace = campaign.terms.milestones.reduce(
    (sum, m) => sum + m.unitPrice,
    0n,
  );
  const totalCostLovelace = BigInt(units) * pricePerUnitLovelace;
  const nextPositionUnits = bounds.existingUnits + units;
  const remainingRate = campaign.terms.milestones
    .slice(campaign.evidence.length)
    .reduce((sum, m) => sum + m.unitPrice, 0n);

  return {
    ok: true,
    preview: {
      units,
      pricePerUnitLovelace,
      totalCostLovelace,
      nextPositionUnits,
      recoverableIfRefundedLovelace: BigInt(nextPositionUnits) * remainingRate,
      fillsGoal: units === bounds.max,
    },
  };
}

export interface RefundScenario {
  /** Completes the sentence "Back if ...". */
  readonly missed: string;
  readonly lovelace: bigint;
}

/** What a position gets back, by the point at which the campaign stops. */
export function refundScenarios(campaign: Campaign, units: number): readonly RefundScenario[] {
  const { milestones } = campaign.terms;
  return milestones.map((_, index) => ({
    missed: index === 0 ? "nothing is delivered" : `milestone ${index + 1} is missed`,
    lovelace:
      BigInt(units) * milestones.slice(index).reduce((sum, m) => sum + m.unitPrice, 0n),
  }));
}

export function validateEvidenceInput(
  evidence: string,
  existingEvidence: readonly string[],
): { readonly bytes: number; readonly error: string | null } {
  const bytes = utf8ByteLength(evidence);
  if (bytes === 0) {
    return { bytes, error: "Enter a delivery reference (URL, commit hash, or note)." };
  }
  if (bytes > MAX_EVIDENCE_BYTES) {
    return {
      bytes,
      error: `Evidence is ${bytes} UTF-8 bytes; maximum allowed is ${MAX_EVIDENCE_BYTES} bytes.`,
    };
  }
  if (existingEvidence.includes(evidence)) {
    return {
      bytes,
      error: "This exact evidence string was already recorded for an earlier milestone.",
    };
  }
  return { bytes, error: null };
}

export function computeRefundPreview(campaign: Campaign): RefundPreview {
  const remainingRateLovelace = campaign.terms.milestones
    .slice(campaign.evidence.length)
    .reduce((sum, m) => sum + m.unitPrice, 0n);

  const rows: RefundPayoutRow[] = [
    {
      outputIndex: 0,
      role: "Sponsor reserve",
      address: campaign.terms.sponsor,
      units: null,
      lovelace: campaign.terms.reserve,
    },
  ];

  let totalContributorRefundLovelace = 0n;
  campaign.positions.forEach((pos, idx) => {
    const lovelace = BigInt(pos.units) * remainingRateLovelace;
    totalContributorRefundLovelace += lovelace;
    rows.push({
      outputIndex: idx + 1,
      role: "Contributor refund",
      address: pos.refundTo,
      units: pos.units,
      lovelace,
    });
  });

  return {
    rows,
    sponsorReserveLovelace: campaign.terms.reserve,
    totalContributorRefundLovelace,
    remainingRateLovelace,
  };
}
