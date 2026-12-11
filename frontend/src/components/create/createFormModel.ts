import type { Rules, Terms } from "cardao-build-off-chain";

import {
  computeProtocolFee,
  parseAdaToLovelace,
  parseUtcDateTimeLocal,
  toUtcDateTimeLocalValue,
  utf8ByteLength,
} from "../../chain/format";
import { loadOffChainLibrary } from "../../lib/offchain";

export const MAX_TITLE_BYTES = 64;
export const MAX_BRIEF_BYTES = 1_000;
export const MIN_APPROVERS = 1;
export const MAX_APPROVERS = 5;
export const MIN_MILESTONES = 1;
export const MAX_MILESTONES = 4;
export const MAX_CONTRIBUTORS_CAP = 50;

const DAY_MS = 24 * 60 * 60 * 1000;
const TX_PREVIEW_WINDOW_MS = 2 * 60 * 60 * 1000;

export interface MilestoneDraft {
  readonly id: string;
  readonly unitPriceAda: string;
  readonly deadlineUtc: string;
}

export interface CreateFormDraft {
  readonly title: string;
  readonly brief: string;
  readonly developer: string;
  readonly sponsor: string;
  readonly approvers: readonly string[];
  readonly quorum: string;
  readonly goal: string;
  readonly minimum: string;
  readonly fundingDeadlineUtc: string;
  readonly milestones: readonly MilestoneDraft[];
}

export interface MilestonePreviewSplit {
  readonly number: number;
  readonly unitPriceLovelace: bigint;
  readonly grossLovelace: bigint;
  readonly developerLovelace: bigint;
  readonly protocolFeeLovelace: bigint;
  readonly deadlineMs: number | null;
}

export interface CreateDraftEvaluation {
  readonly errors: readonly string[];
  readonly exactReserveLovelace: bigint | null;
  readonly recommendedReserveLovelace: bigint | null;
  readonly unitPriceTotalLovelace: bigint | null;
  readonly goalLovelace: bigint | null;
  readonly milestoneSplits: readonly MilestonePreviewSplit[];
  readonly effectiveMaxContributors: number;
  readonly worstCaseContributors: number | null;
  readonly terms: Terms | null;
}

export const PREVIEW_DEFAULT_RULES: Rules = {
  open: true,
  minQuorum: 1,
  maxContributors: 50,
  fee: 200,
  feeTo:
    "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp",
};

export function createDefaultDraft(
  nowMs: number,
  connectedAddress?: string | null,
): CreateFormDraft {
  return {
    title: "",
    brief: "",
    developer: "",
    sponsor: connectedAddress ?? "",
    approvers: [""],
    quorum: "1",
    goal: "100",
    minimum: "5",
    fundingDeadlineUtc: toUtcDateTimeLocalValue(nowMs + 14 * DAY_MS),
    milestones: [
      {
        id: "m1",
        unitPriceAda: "3",
        deadlineUtc: toUtcDateTimeLocalValue(nowMs + 45 * DAY_MS),
      },
      {
        id: "m2",
        unitPriceAda: "7",
        deadlineUtc: toUtcDateTimeLocalValue(nowMs + 75 * DAY_MS),
      },
    ],
  };
}

/** Synchronous UI metrics derived directly from the draft without loading MeshJS. */
export function computeSyncDraftMetrics(draft: CreateFormDraft, rules: Rules): {
  readonly titleBytes: number;
  readonly briefBytes: number;
  readonly goalNum: number;
  readonly minimumNum: number;
  readonly effectiveMaxContributors: number;
  readonly worstCaseContributors: number | null;
  readonly exceedsContributorCap: boolean;
  readonly unitPriceTotalLovelace: bigint | null;
  readonly goalLovelace: bigint | null;
  readonly milestoneSplits: readonly MilestonePreviewSplit[];
} {
  const titleBytes = utf8ByteLength(draft.title);
  const briefBytes = utf8ByteLength(draft.brief);
  const goalNum = /^\d+$/.test(draft.goal.trim()) ? Number.parseInt(draft.goal.trim(), 10) : Number.NaN;
  const minimumNum = /^\d+$/.test(draft.minimum.trim())
    ? Number.parseInt(draft.minimum.trim(), 10)
    : Number.NaN;
  const effectiveMaxContributors = Math.max(0, Math.min(rules.maxContributors, MAX_CONTRIBUTORS_CAP));

  const validCounts =
    Number.isSafeInteger(goalNum) &&
    goalNum >= 1 &&
    Number.isSafeInteger(minimumNum) &&
    minimumNum >= 1;
  const worstCaseContributors = validCounts ? Math.ceil(goalNum / minimumNum) : null;
  const exceedsContributorCap =
    validCounts && BigInt(goalNum) > BigInt(minimumNum) * BigInt(effectiveMaxContributors);

  let unitPriceTotal: bigint | null = 0n;
  const milestoneSplits: MilestonePreviewSplit[] = [];
  const feeBps = BigInt(rules.fee);

  draft.milestones.forEach((m, idx) => {
    const unitPrice = parseAdaToLovelace(m.unitPriceAda);
    const deadlineMs = parseUtcDateTimeLocal(m.deadlineUtc);
    if (unitPrice === null) {
      unitPriceTotal = null;
      return;
    }
    if (unitPriceTotal !== null) {
      unitPriceTotal += unitPrice;
    }
    const grossLovelace = validCounts ? BigInt(goalNum) * unitPrice : 0n;
    const protocolFeeLovelace = computeProtocolFee(grossLovelace, feeBps);
    milestoneSplits.push({
      number: idx + 1,
      unitPriceLovelace: unitPrice,
      grossLovelace,
      developerLovelace: grossLovelace - protocolFeeLovelace,
      protocolFeeLovelace,
      deadlineMs,
    });
  });

  const goalLovelace =
    validCounts && unitPriceTotal !== null ? BigInt(goalNum) * unitPriceTotal : null;

  return {
    titleBytes,
    briefBytes,
    goalNum,
    minimumNum,
    effectiveMaxContributors,
    worstCaseContributors,
    exceedsContributorCap,
    unitPriceTotalLovelace: unitPriceTotal,
    goalLovelace,
    milestoneSplits,
  };
}

/**
 * Validate a campaign draft through `cardao-build-off-chain`'s exact
 * `validateTerms` and compute worst-case `minimumCampaignReserve`.
 */
export async function evaluateCreateDraft(
  draft: CreateFormDraft,
  rules: Rules,
  nowMs: number,
  coinsPerUtxoByte?: bigint,
): Promise<CreateDraftEvaluation> {
  const sync = computeSyncDraftMetrics(draft, rules);
  const parseErrors: string[] = [];

  const fundingDeadline = parseUtcDateTimeLocal(draft.fundingDeadlineUtc);
  if (fundingDeadline === null) {
    parseErrors.push("Funding deadline must be a valid UTC date and time.");
  }

  const parsedMilestones: { unitPrice: bigint; deadline: number }[] = [];
  draft.milestones.forEach((m, idx) => {
    const unitPrice = parseAdaToLovelace(m.unitPriceAda);
    const deadline = parseUtcDateTimeLocal(m.deadlineUtc);
    if (unitPrice === null) {
      parseErrors.push(`Milestone ${idx + 1} unit price must be a valid ADA amount (up to 6 decimals).`);
    }
    if (deadline === null) {
      parseErrors.push(`Milestone ${idx + 1} deadline must be a valid UTC date and time.`);
    }
    parsedMilestones.push({
      unitPrice: unitPrice ?? 0n,
      deadline: deadline ?? Number.NaN,
    });
  });

  const quorum = /^\d+$/.test(draft.quorum.trim())
    ? Number.parseInt(draft.quorum.trim(), 10)
    : Number.NaN;

  const offchain = await loadOffChainLibrary();
  const baseTerms: Terms = {
    title: draft.title,
    brief: draft.brief,
    developer: draft.developer.trim(),
    sponsor: draft.sponsor.trim(),
    reserve: 5_000_000n,
    approvers: draft.approvers.map((h) => h.trim().toLowerCase()),
    quorum,
    goal: sync.goalNum,
    minimum: sync.minimumNum,
    fundingDeadline: fundingDeadline ?? Number.NaN,
    milestones: parsedMilestones,
    fee: rules.fee,
    feeTo: rules.feeTo,
  };

  let exactReserveLovelace: bigint | null = null;
  let recommendedReserveLovelace: bigint | null = null;

  try {
    const canEstimateReserve =
      Number.isSafeInteger(baseTerms.goal) &&
      baseTerms.goal >= 1 &&
      Number.isSafeInteger(baseTerms.minimum) &&
      baseTerms.minimum >= 1 &&
      baseTerms.milestones.length >= 1 &&
      baseTerms.sponsor.length > 0 &&
      baseTerms.developer.length > 0;

    if (canEstimateReserve) {
      exactReserveLovelace = offchain.exactMinimumCampaignReserve(baseTerms, coinsPerUtxoByte);
      recommendedReserveLovelace = offchain.minimumCampaignReserve(baseTerms, coinsPerUtxoByte);
    }
  } catch {
    // Incomplete or invalid addresses skip reserve sizing until valid.
  }

  const termsWithReserve: Terms = {
    ...baseTerms,
    reserve: recommendedReserveLovelace ?? baseTerms.reserve,
  };

  const termErrors = offchain.validateTerms(termsWithReserve, rules, {
    start: nowMs,
    end: nowMs + TX_PREVIEW_WINDOW_MS,
  });

  // Deduplicate parseErrors vs validateTerms messages cleanly.
  const combinedErrors: string[] = [...parseErrors];
  for (const err of termErrors) {
    if (
      parseErrors.some((p) => p.includes("Funding deadline")) &&
      err.includes("Funding deadline")
    ) {
      continue;
    }
    if (
      parseErrors.some((p) => p.includes("Milestone") && p.includes("deadline")) &&
      err.includes("deadline must be a valid timestamp")
    ) {
      continue;
    }
    if (!combinedErrors.includes(err)) {
      combinedErrors.push(err);
    }
  }

  return {
    errors: combinedErrors,
    exactReserveLovelace,
    recommendedReserveLovelace,
    unitPriceTotalLovelace: sync.unitPriceTotalLovelace,
    goalLovelace: sync.goalLovelace,
    milestoneSplits: sync.milestoneSplits,
    effectiveMaxContributors: sync.effectiveMaxContributors,
    worstCaseContributors: sync.worstCaseContributors,
    terms: combinedErrors.length === 0 ? termsWithReserve : null,
  };
}
