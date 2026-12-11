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

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_CREATE_WINDOW_MS = MINUTE_MS;
const TX_PREVIEW_WINDOW_MS = 2 * 60 * 60 * 1000;

// Deterministic valid Preprod Shelley enterprise key addresses used only as a
// distinct default developer recipient for the 1-wallet practice preset so
// Rule 1 (developer cannot share a payment key with any approver) passes.
export const PRACTICE_DEVELOPER_FALLBACK_ADDRESS =
  "addr_test1vr0qrhspmcqauqw7q80qrhspmcqauqw7q80qrhspmcqauqgezl4r2";
const PRACTICE_DEVELOPER_FALLBACK_KEY_HASH = "de01".repeat(14);
const PRACTICE_DEVELOPER_ALT_ADDRESS =
  "addr_test1vr0q9hszmcpduqk7qt0q9hszmcpduqk7qt0q9hszmcpduqs0v7k32";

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

export interface PracticeDraftResult {
  readonly draft: CreateFormDraft;
  readonly usedFallbackDeveloper: boolean;
  readonly note: string;
}

/**
 * Populate a fast 10 tADA practice campaign (1 milestone, +10m funding, +20m
 * milestone) that a single Preprod wallet can create, fund, and pay or refund.
 * Satisfies spec Rule 1 by choosing a developer address whose payment key hash
 * differs from the approver's key hash.
 */
export function createPracticeCampaignDraft(params: {
  readonly nowMs: number;
  readonly rules: Rules;
  readonly sponsorAddress?: string | null;
  readonly approverKeyHash?: string | null;
  /** Optional non-primary wallet address whose payment credential differs from approverKeyHash. */
  readonly distinctWalletAddress?: string | null;
}): PracticeDraftResult {
  const { nowMs, rules } = params;
  const sponsor = (params.sponsorAddress ?? "").trim();
  const approverHash = (params.approverKeyHash ?? "").trim().toLowerCase();
  const quorumNum = Math.max(1, Math.min(MAX_APPROVERS, rules.minQuorum || 1));

  const approvers: string[] = [];
  if (approverHash) {
    approvers.push(approverHash);
  } else {
    approvers.push("");
  }
  while (approvers.length < quorumNum) {
    approvers.push("");
  }

  const distinctAddr = (params.distinctWalletAddress ?? "").trim();
  const usedFallbackDeveloper = distinctAddr.length === 0;
  // Pick a distinct Preprod developer address so Rule 1 (developer payment key
  // not in approvers) is always satisfied even with a single connected wallet.
  const developerAddr = !usedFallbackDeveloper
    ? distinctAddr
    : approverHash === PRACTICE_DEVELOPER_FALLBACK_KEY_HASH
      ? PRACTICE_DEVELOPER_ALT_ADDRESS
      : PRACTICE_DEVELOPER_FALLBACK_ADDRESS;

  const note = usedFallbackDeveloper
    ? "Pre-filled a 10 tADA practice campaign (+10 min funding, +20 min milestone). " +
      "The default developer is a separate test address. To keep the test ADA, let the milestone " +
      "deadline pass and submit a refund, or enter a different developer address you control before creating the campaign."
    : "Pre-filled a 10 tADA practice campaign (+10 min funding, +20 min milestone) using a secondary address from your wallet with a distinct payment credential for the developer field.";

  return {
    draft: {
      title: "Practice campaign",
      brief: usedFallbackDeveloper
        ? "10 tADA practice run. Contribute 10 tADA (5 units), then wait for the milestone deadline and submit a refund. A milestone payment sends the test ADA to the developer address."
        : "10 tADA practice run. Contribute 10 tADA (5 units), then approve the milestone payout or wait for the deadline refund.",
      developer: developerAddr,
      sponsor,
      approvers,
      quorum: String(quorumNum),
      goal: "5",
      minimum: "1",
      fundingDeadlineUtc: toUtcDateTimeLocalValue(nowMs + 10 * MINUTE_MS),
      milestones: [
        {
          id: "practice-m1",
          unitPriceAda: "2",
          deadlineUtc: toUtcDateTimeLocalValue(nowMs + 20 * MINUTE_MS),
        },
      ],
    },
    usedFallbackDeveloper,
    note,
  };
}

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

  // Match buildCreateCampaignTx, which caps creation validity end strictly
  // below fundingDeadline when a short practice funding window is chosen.
  const previewEnd =
    fundingDeadline !== null && fundingDeadline > nowMs + MIN_CREATE_WINDOW_MS
      ? Math.min(fundingDeadline - MIN_CREATE_WINDOW_MS, nowMs + TX_PREVIEW_WINDOW_MS)
      : nowMs + MIN_CREATE_WINDOW_MS;

  const termErrors = offchain.validateTerms(termsWithReserve, rules, {
    start: nowMs,
    end: previewEnd,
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
