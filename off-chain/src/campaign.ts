import { type Data, mConStr0, serializeData } from "@meshsdk/core";

import {
  decodeAddress,
  decodeKeyAddress,
  decodeTextBytes,
  encodeAddressData,
  fields,
  hash,
  hexToUtf8Lossy,
  integer,
  isHash28,
  list,
  lovelace,
  nonNegativeInt,
  parseAddress,
  parseDatum,
  positiveInt,
  requireHash28,
  requireHexBytes,
  sameAddress,
  utf8ByteLength,
  utf8ToHex,
} from "./datum.js";

// Pure, browser-safe campaign domain model, datum codec, calculations, state
// transitions, and creation validation matching spec/campaign.md.

/** Number of lovelace in 1 ada. */
export const LOVELACE_PER_ADA = 1_000_000n;

/** Minimum protocol fee output in lovelace; smaller fees round down to zero. */
export const MIN_FEE_LOVELACE = 2_000_000n;

/** Minimum milestone price per unit in lovelace (2 ada). */
export const MIN_MILESTONE_UNIT_PRICE = 2_000_000n;

/** Basis-points denominator for the protocol fee (100% = 10,000). */
export const FEE_DENOMINATOR = 10_000n;

/** Maximum allowed protocol fee in basis points (5%). */
export const MAX_FEE_BPS = 500;

/** Hard upper cap on contributors enforced by the validator regardless of Settings. */
export const MAX_CONTRIBUTORS_CAP = 50;

/** Minimum and maximum number of approvers on a campaign. */
export const MIN_APPROVERS = 1;
export const MAX_APPROVERS = 5;

/** Minimum and maximum number of milestones on a campaign. */
export const MIN_MILESTONES = 1;
export const MAX_MILESTONES = 4;

/** Maximum UTF-8 byte lengths for campaign text fields. */
export const MAX_TITLE_BYTES = 64;
export const MAX_BRIEF_BYTES = 1_000;
export const MAX_EVIDENCE_BYTES = 128;

/** Maximum span from creation validity start to the last milestone deadline (365 days). */
export const MAX_CAMPAIGN_SPAN_MS = 365 * 24 * 60 * 60 * 1000;

/** Protocol rules kept in ContractsLibrary Settings and checked on campaign creation. */
export type Rules = {
  /** Whether new campaigns can be created. */
  open: boolean;
  /** Smallest quorum a new campaign can require. */
  minQuorum: number;
  /** Most contributors a new campaign can allow (clamped to 50 by the validator). */
  maxContributors: number;
  /** Protocol fee in hundredths of a percent (0..500). */
  fee: number;
  /** Bech32 address (key or script payment, no pointer) that collects protocol fees. */
  feeTo: string;
};

/** One delivery milestone in a campaign. */
export type Milestone = {
  /** Lovelace paid per unit for this milestone (at least 2 ada). */
  unitPrice: bigint;
  /** Deadline in POSIX milliseconds (exclusive for payment, inclusive for refund). */
  deadline: number;
};

/** One contributor's accumulated position in a campaign. */
export type Position = {
  /** Bech32 key address that receives refunds for this position. */
  refundTo: string;
  /** Positive integer number of units bought. */
  units: number;
};

/** Immutable terms fixed when a campaign is created. */
export type Terms = {
  /** Campaign title (1..64 bytes; display text when decoded from arbitrary bytes). */
  title: string;
  /** Exact raw hex bytes for `title` when on-chain bytes are not lossless UTF-8. */
  titleHex?: string;
  /** Deliverable description and acceptance criteria (1..1,000 bytes). */
  brief: string;
  /** Exact raw hex bytes for `brief` when on-chain bytes are not lossless UTF-8. */
  briefHex?: string;
  /** Bech32 key address that receives milestone payments. */
  developer: string;
  /** Bech32 key address that lends the reserve and receives it back on close. */
  sponsor: string;
  /** Lovelace kept in the campaign UTxO to stay above ledger min-UTxO. */
  reserve: bigint;
  /** 1..5 distinct 28-byte verification key hashes (hex) of approvers. */
  approvers: string[];
  /** Number of approvers that must sign a payment or early refund. */
  quorum: number;
  /** Total number of units for sale. */
  goal: number;
  /** Fewest units allowed in one contribution (unless buying the exact remainder). */
  minimum: number;
  /** Funding deadline in POSIX milliseconds. */
  fundingDeadline: number;
  /** 1..4 ordered delivery milestones. */
  milestones: Milestone[];
  /** Protocol fee in hundredths of a percent (0..500), locked from Settings at creation. */
  fee: number;
  /** Bech32 address (key or script payment) that collects protocol fees. */
  feeTo: string;
};

/** Live on-chain campaign state matching Aiken's `Campaign` datum. */
export type Campaign = {
  terms: Terms;
  /** One entry per contributor, in order of arrival. */
  positions: Position[];
  /** Delivery evidence for each paid milestone, oldest first. */
  evidence: string[];
  /** Exact raw hex bytes for each `evidence` entry when any entry is not lossless UTF-8. */
  evidenceHex?: string[];
};

/** Current lifecycle stage of a campaign at a given POSIX timestamp. */
export type CampaignStage =
  | { kind: "funding"; deadline: number; unitsLeft: number }
  | { kind: "delivering"; milestoneIndex: number; milestone: Milestone }
  | { kind: "refundDue"; reason: "fundingExpired" | "milestoneExpired"; dueAt: number }
  | { kind: "completed" };

/** Payment breakdown for the next milestone. */
export type PaymentSplit = {
  /** Gross milestone payout (`goal * nextMilestone.unitPrice`). */
  total: bigint;
  /** Protocol fee (`0n` when raw fee is under 2 ada). */
  fee: bigint;
  /** Net payout to the developer (`total - fee`). */
  developer: bigint;
};

/** Allowed unit range for the next contribution under Rules 11 and 12. */
export type ContributionBounds = {
  /** Fewest units allowed (`left` when `left < minimum`). */
  min: number;
  /** Most units allowed (`left`). */
  max: number;
  /** Whether the queried address already has a position in the campaign. */
  existingPosition: boolean;
  /** Units already held by the queried address, or 0. */
  existingUnits: number;
};

/** Refund payout owed to a single contributor position. */
export type RefundPayout = {
  refundTo: string;
  lovelace: bigint;
};

/** Half-open transaction validity range `[start, end)` in POSIX milliseconds. */
export type TxValidityRange = {
  start: number;
  end: number;
};

/** Result of applying a milestone payment to a campaign. */
export type PaymentTransition = {
  /** Updated campaign with the new evidence appended. */
  campaign: Campaign;
  /** Gross total, protocol fee, and developer payout for the paid milestone. */
  split: PaymentSplit;
  /** Whether this was the last milestone, closing the campaign on chain. */
  closed: boolean;
};

function requireSafeInt(value: number, label: string): number {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Invalid ${label}: expected a safe integer`);
  }
  return value;
}

function requireNonNegativeBigint(value: bigint, label: string): bigint {
  if (typeof value !== "bigint" || value < 0n) {
    throw new Error(`Invalid ${label}: expected a non-negative bigint`);
  }
  return value;
}

function encodeMilestone(m: Milestone): Data {
  return mConStr0([
    requireNonNegativeBigint(m.unitPrice, "milestone.unitPrice"),
    requireSafeInt(m.deadline, "milestone.deadline"),
  ]);
}

function encodeKeyAddress(bech32: string, label: string): Data {
  const parsed = parseAddress(bech32);
  if (parsed === null || parsed.payment.kind !== "key") {
    throw new Error(`Invalid ${label}: expected a valid Shelley key address`);
  }
  return encodeAddressData(bech32);
}

function resolveRawTextHex(
  display: string,
  rawHex: string | undefined,
  label: string,
): string {
  if (rawHex === undefined) return utf8ToHex(display);
  const normalized = requireHexBytes(rawHex, label);
  if (hexToUtf8Lossy(normalized) !== display) {
    throw new Error(`Conflicting ${label}: display text does not match raw hex bytes`);
  }
  return normalized;
}

function encodePosition(p: Position): Data {
  const units = requireSafeInt(p.units, "position.units");
  if (units < 1) throw new Error("Invalid position.units: expected a positive integer");
  return mConStr0([encodeKeyAddress(p.refundTo, "position.refundTo"), units]);
}

function encodeTerms(t: Terms): Data {
  const titleHex = resolveRawTextHex(t.title, t.titleHex, "terms.titleHex");
  const briefHex = resolveRawTextHex(t.brief, t.briefHex, "terms.briefHex");
  return mConStr0([
    titleHex,
    briefHex,
    encodeKeyAddress(t.developer, "terms.developer"),
    encodeKeyAddress(t.sponsor, "terms.sponsor"),
    requireNonNegativeBigint(t.reserve, "terms.reserve"),
    t.approvers.map((h, i) => requireHash28(h, `terms.approvers[${i}]`)),
    requireSafeInt(t.quorum, "terms.quorum"),
    requireSafeInt(t.goal, "terms.goal"),
    requireSafeInt(t.minimum, "terms.minimum"),
    requireSafeInt(t.fundingDeadline, "terms.fundingDeadline"),
    t.milestones.map(encodeMilestone),
    requireSafeInt(t.fee, "terms.fee"),
    encodeAddressData(t.feeTo),
  ]);
}

/** Encode a `Campaign` as Mesh Plutus `Data` (`Constr 0 [terms, positions, evidence]`). */
export function campaignDatum(campaign: Campaign): Data {
  let evidenceBytes: string[];
  if (campaign.evidenceHex !== undefined) {
    if (campaign.evidenceHex.length !== campaign.evidence.length) {
      throw new Error("Invalid campaign.evidenceHex: length must match campaign.evidence");
    }
    evidenceBytes = campaign.evidenceHex.map((hex, i) =>
      resolveRawTextHex(campaign.evidence[i]!, hex, `campaign.evidenceHex[${i}]`),
    );
  } else {
    evidenceBytes = campaign.evidence.map(utf8ToHex);
  }
  return mConStr0([
    encodeTerms(campaign.terms),
    campaign.positions.map(encodePosition),
    evidenceBytes,
  ]);
}

/** Serialize a `Campaign` datum to Plutus CBOR hex. */
export function encodeCampaignDatum(campaign: Campaign): string {
  return serializeData(campaignDatum(campaign), "Mesh");
}

/**
 * Strictly decode a `Campaign` inline datum from CBOR hex. Rejects malformed
 * CBOR, wrong constructors or field counts, non-safe integers, negative
 * lovelace, non-28-byte hashes, pointer addresses, and script addresses in
 * key-only fields (`developer`, `sponsor`, `refundTo`). Per spec/campaign.md,
 * `title`, `brief`, and `evidence` accept arbitrary byte sequences: display
 * text is decoded lossily when needed while exact raw hex is preserved for
 * lossless CBOR round-trips.
 */
export function decodeCampaignDatum(datumCbor: string, networkId: 0 | 1): Campaign {
  const [termsRaw, positionsRaw, evidenceRaw] = fields(parseDatum(datumCbor), 3);
  const [
    titleRaw,
    briefRaw,
    developerRaw,
    sponsorRaw,
    reserveRaw,
    approversRaw,
    quorumRaw,
    goalRaw,
    minimumRaw,
    fundingDeadlineRaw,
    milestonesRaw,
    feeRaw,
    feeToRaw,
  ] = fields(termsRaw!, 13);

  const titleDecoded = decodeTextBytes(titleRaw!);
  const briefDecoded = decodeTextBytes(briefRaw!);

  const terms: Terms = {
    title: titleDecoded.text,
    ...(titleDecoded.validUtf8 ? {} : { titleHex: titleDecoded.rawHex }),
    brief: briefDecoded.text,
    ...(briefDecoded.validUtf8 ? {} : { briefHex: briefDecoded.rawHex }),
    developer: decodeKeyAddress(developerRaw!, networkId),
    sponsor: decodeKeyAddress(sponsorRaw!, networkId),
    reserve: lovelace(reserveRaw!),
    approvers: list(approversRaw!).map(hash),
    quorum: nonNegativeInt(quorumRaw!),
    goal: nonNegativeInt(goalRaw!),
    minimum: nonNegativeInt(minimumRaw!),
    fundingDeadline: integer(fundingDeadlineRaw!),
    milestones: list(milestonesRaw!).map((item) => {
      const [unitPriceRaw, deadlineRaw] = fields(item, 2);
      return {
        unitPrice: lovelace(unitPriceRaw!),
        deadline: integer(deadlineRaw!),
      };
    }),
    fee: nonNegativeInt(feeRaw!),
    feeTo: decodeAddress(feeToRaw!, networkId),
  };

  const positions: Position[] = list(positionsRaw!).map((item) => {
    const [refundToRaw, unitsRaw] = fields(item, 2);
    return {
      refundTo: decodeKeyAddress(refundToRaw!, networkId),
      units: positiveInt(unitsRaw!),
    };
  });

  const evidenceDecoded = list(evidenceRaw!).map(decodeTextBytes);
  const evidence: string[] = evidenceDecoded.map((e) => e.text);
  const hasRawEvidence = evidenceDecoded.some((e) => !e.validUtf8);

  return {
    terms,
    positions,
    evidence,
    ...(hasRawEvidence ? { evidenceHex: evidenceDecoded.map((e) => e.rawHex) } : {}),
  };
}

/** Sum of `unitPrice` across all milestones (price of one unit). */
export function campaignPrice(terms: Terms): bigint {
  return terms.milestones.reduce((sum, m) => sum + m.unitPrice, 0n);
}

/** Total units sold across all contributor positions. */
export function unitsSold(campaign: Campaign): number {
  let total = 0n;
  for (const p of campaign.positions) {
    const units = requireSafeInt(p.units, "position.units");
    if (units < 0) throw new Error("Invalid position.units: expected a non-negative integer");
    total += BigInt(units);
  }
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Total units sold exceeds safe integer range");
  }
  return Number(total);
}

/** Units remaining to reach the campaign goal (`goal - sold`). */
export function unitsLeft(campaign: Campaign): number {
  return campaign.terms.goal - unitsSold(campaign);
}

/** Number of milestones already paid. */
export function paidCount(campaign: Campaign): number {
  return campaign.evidence.length;
}

/** Next unpaid milestone, or `null` once all milestones are paid. */
export function nextMilestone(campaign: Campaign): Milestone | null {
  return campaign.terms.milestones[campaign.evidence.length] ?? null;
}

/** Sum of `unitPrice` over all milestones not paid yet. */
export function remainingRate(campaign: Campaign): bigint {
  return campaign.terms.milestones
    .slice(campaign.evidence.length)
    .reduce((sum, m) => sum + m.unitPrice, 0n);
}

/** Exact lovelace held by a live campaign output (`reserve + sold * remainingRate`). */
export function campaignBalance(campaign: Campaign): bigint {
  return campaign.terms.reserve + BigInt(unitsSold(campaign)) * remainingRate(campaign);
}

/**
 * Earliest POSIX ms at which anyone may trigger a refund without approvers,
 * or `null` if all milestones have been paid.
 */
export function refundDueAt(campaign: Campaign): number | null {
  if (unitsLeft(campaign) > 0) return campaign.terms.fundingDeadline;
  return nextMilestone(campaign)?.deadline ?? null;
}

/** Refund owed to one position (`position.units * remainingRate`). */
export function refundAmount(position: Position, campaign: Campaign): bigint {
  return BigInt(position.units) * remainingRate(campaign);
}

/** Ordered refund payouts for every contributor position. */
export function refundAmounts(campaign: Campaign): RefundPayout[] {
  const rate = remainingRate(campaign);
  return campaign.positions.map((p) => ({
    refundTo: p.refundTo,
    lovelace: BigInt(p.units) * rate,
  }));
}

/**
 * Lifecycle stage of `campaign` at POSIX timestamp `now`.
 * Deadlines are half-open: funding and payment close at the exact deadline,
 * and refund becomes due starting at that exact millisecond.
 */
export function campaignStage(campaign: Campaign, now: number): CampaignStage {
  if (!Number.isSafeInteger(now)) {
    throw new Error("Invalid timestamp: expected a safe integer");
  }
  const left = unitsLeft(campaign);
  if (left > 0) {
    if (now < campaign.terms.fundingDeadline) {
      return { kind: "funding", deadline: campaign.terms.fundingDeadline, unitsLeft: left };
    }
    return {
      kind: "refundDue",
      reason: "fundingExpired",
      dueAt: campaign.terms.fundingDeadline,
    };
  }

  const next = nextMilestone(campaign);
  if (next === null) return { kind: "completed" };
  if (now < next.deadline) {
    return { kind: "delivering", milestoneIndex: campaign.evidence.length, milestone: next };
  }
  return {
    kind: "refundDue",
    reason: "milestoneExpired",
    dueAt: next.deadline,
  };
}

/**
 * Allowed contribution bounds under Rules 11 and 12, or `null` when fully funded.
 * When fewer than `minimum` units remain, only the exact remainder is allowed.
 */
export function contributionBounds(
  campaign: Campaign,
  refundTo?: string,
): ContributionBounds | null {
  const left = unitsLeft(campaign);
  if (left <= 0) return null;
  const existing =
    refundTo === undefined
      ? undefined
      : campaign.positions.find((p) => sameAddress(p.refundTo, refundTo));
  return {
    min: Math.min(campaign.terms.minimum, left),
    max: left,
    existingPosition: existing !== undefined,
    existingUnits: existing?.units ?? 0,
  };
}

/**
 * Payment breakdown for the next unpaid milestone, or `null` if all are paid.
 * Protocol fee is `floor(total * fee / 10000)` when at least 2 ada, else `0n`.
 */
export function paymentSplit(campaign: Campaign): PaymentSplit | null {
  const next = nextMilestone(campaign);
  if (next === null) return null;
  const goal = requireSafeInt(campaign.terms.goal, "terms.goal");
  if (goal < 0) throw new Error("Invalid terms.goal: expected a non-negative integer");
  const feeBps = requireSafeInt(campaign.terms.fee, "terms.fee");
  if (feeBps < 0 || feeBps > MAX_FEE_BPS) {
    throw new Error(`Invalid terms.fee: expected an integer between 0 and ${MAX_FEE_BPS}`);
  }
  const unitPrice = requireNonNegativeBigint(next.unitPrice, "milestone.unitPrice");
  const total = BigInt(goal) * unitPrice;
  const rawFee = (total * BigInt(feeBps)) / FEE_DENOMINATOR;
  const fee = rawFee >= MIN_FEE_LOVELACE ? rawFee : 0n;
  return { total, fee, developer: total - fee };
}

/**
 * Return a new `Campaign` with `units` added to `refundTo`'s position (in place
 * if already present, otherwise appended at the end). Enforces Rules 10-12.
 */
export function applyContribution(
  campaign: Campaign,
  refundTo: string,
  units: number,
): Campaign {
  const parsed = parseAddress(refundTo);
  if (parsed === null || parsed.payment.kind !== "key") {
    throw new Error("Refund address must be a valid key address.");
  }
  const devParsed = parseAddress(campaign.terms.developer);
  if (devParsed !== null && parsed.networkId !== devParsed.networkId) {
    throw new Error("Refund address network does not match campaign network.");
  }
  const left = unitsLeft(campaign);
  if (left <= 0) {
    throw new Error("Campaign is already fully funded.");
  }
  if (!Number.isSafeInteger(units) || units < 1 || units > left) {
    throw new Error(`Units must be an integer between 1 and ${left}.`);
  }
  if (units < campaign.terms.minimum && units !== left) {
    throw new Error(
      `Units must be at least ${campaign.terms.minimum}, unless buying all ${left} remaining units.`,
    );
  }

  const index = campaign.positions.findIndex((p) => sameAddress(p.refundTo, refundTo));
  if (index >= 0) {
    const updatedUnits = BigInt(campaign.positions[index]!.units) + BigInt(units);
    if (updatedUnits > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error("Position units overflow safe integer range.");
    }
  }
  const positions =
    index >= 0
      ? campaign.positions.map((p, i) =>
          i === index ? { ...p, units: p.units + units } : p,
        )
      : [...campaign.positions, { refundTo, units }];

  return { ...campaign, positions };
}

/**
 * Apply a milestone payment with `evidence`, returning the updated campaign,
 * the payout split, and whether this closes the campaign. Enforces Rules 14 and 17-19.
 */
export function applyPayment(campaign: Campaign, evidence: string): PaymentTransition {
  if (unitsLeft(campaign) !== 0) {
    throw new Error("Campaign is not fully funded.");
  }
  const split = paymentSplit(campaign);
  if (split === null) {
    throw new Error("All milestones have already been paid.");
  }
  const evidenceBytes = utf8ByteLength(evidence);
  if (evidenceBytes < 1 || evidenceBytes > MAX_EVIDENCE_BYTES) {
    throw new Error(`Evidence must be between 1 and ${MAX_EVIDENCE_BYTES} UTF-8 bytes.`);
  }
  const newEvidenceHex = utf8ToHex(evidence);
  const existingEvidenceHex =
    campaign.evidenceHex !== undefined
      ? campaign.evidenceHex.map((hex, i) => requireHexBytes(hex, `campaign.evidenceHex[${i}]`))
      : campaign.evidence.map(utf8ToHex);
  if (existingEvidenceHex.includes(newEvidenceHex)) {
    throw new Error("Evidence has already been recorded for an earlier milestone.");
  }

  const updated: Campaign = {
    ...campaign,
    evidence: [...campaign.evidence, evidence],
    ...(campaign.evidenceHex !== undefined
      ? { evidenceHex: [...existingEvidenceHex, newEvidenceHex] }
      : {}),
  };
  return {
    campaign: updated,
    split,
    closed: updated.evidence.length === campaign.terms.milestones.length,
  };
}

/**
 * Validate campaign creation terms against Settings `rules` and the transaction
 * validity range `[start, end)`. Enforces Rules 4 and 5 of `spec/campaign.md`
 * and returns a list of plain-English errors (empty when valid).
 */
export function validateTerms(
  terms: Terms,
  rules: Rules,
  txRange: TxValidityRange,
): string[] {
  const errors: string[] = [];

  if (!rules.open) {
    errors.push("New campaigns are currently closed by protocol settings.");
  }

  if (terms.titleHex !== undefined) {
    let normalizedTitleHex: string | null = null;
    try {
      normalizedTitleHex = requireHexBytes(terms.titleHex, "terms.titleHex");
    } catch {
      errors.push("Title raw hex must be even-length hex bytes.");
    }
    if (normalizedTitleHex !== null) {
      if (hexToUtf8Lossy(normalizedTitleHex) !== terms.title) {
        errors.push("Title display text conflicts with titleHex raw bytes.");
      }
      const rawLen = normalizedTitleHex.length / 2;
      if (rawLen < 1) {
        errors.push("Title cannot be empty.");
      } else if (rawLen > MAX_TITLE_BYTES) {
        errors.push(`Title must be at most ${MAX_TITLE_BYTES} UTF-8 bytes.`);
      }
    }
  } else {
    const titleBytes = utf8ByteLength(terms.title);
    if (titleBytes < 1) {
      errors.push("Title cannot be empty.");
    } else if (titleBytes > MAX_TITLE_BYTES) {
      errors.push(`Title must be at most ${MAX_TITLE_BYTES} UTF-8 bytes.`);
    }
  }

  if (terms.briefHex !== undefined) {
    let normalizedBriefHex: string | null = null;
    try {
      normalizedBriefHex = requireHexBytes(terms.briefHex, "terms.briefHex");
    } catch {
      errors.push("Brief raw hex must be even-length hex bytes.");
    }
    if (normalizedBriefHex !== null) {
      if (hexToUtf8Lossy(normalizedBriefHex) !== terms.brief) {
        errors.push("Brief display text conflicts with briefHex raw bytes.");
      }
      const rawLen = normalizedBriefHex.length / 2;
      if (rawLen < 1) {
        errors.push("Brief cannot be empty.");
      } else if (rawLen > MAX_BRIEF_BYTES) {
        errors.push(`Brief must be at most ${MAX_BRIEF_BYTES} UTF-8 bytes.`);
      }
    }
  } else {
    const briefBytes = utf8ByteLength(terms.brief);
    if (briefBytes < 1) {
      errors.push("Brief cannot be empty.");
    } else if (briefBytes > MAX_BRIEF_BYTES) {
      errors.push(`Brief must be at most ${MAX_BRIEF_BYTES} UTF-8 bytes.`);
    }
  }

  const devAddr = parseAddress(terms.developer);
  if (devAddr === null || devAddr.payment.kind !== "key") {
    errors.push("Developer address must be a valid key address.");
  }

  const sponsorAddr = parseAddress(terms.sponsor);
  if (sponsorAddr === null || sponsorAddr.payment.kind !== "key") {
    errors.push("Sponsor address must be a valid key address.");
  }

  if (typeof terms.reserve !== "bigint" || terms.reserve <= 0n) {
    errors.push("Reserve must be positive.");
  }

  if (
    terms.approvers.length < MIN_APPROVERS ||
    terms.approvers.length > MAX_APPROVERS
  ) {
    errors.push(`Approvers must have between ${MIN_APPROVERS} and ${MAX_APPROVERS} key hashes.`);
  }
  const normalizedApprovers: string[] = [];
  let badApproverHash = false;
  for (const approver of terms.approvers) {
    if (!isHash28(approver)) {
      badApproverHash = true;
    } else {
      normalizedApprovers.push(approver.toLowerCase());
    }
  }
  if (badApproverHash) {
    errors.push("Each approver must be a 28-byte hex key hash.");
  }
  if (new Set(normalizedApprovers).size !== normalizedApprovers.length) {
    errors.push("Approvers must be distinct.");
  }
  if (
    devAddr !== null &&
    devAddr.payment.kind === "key" &&
    normalizedApprovers.includes(devAddr.payment.hash)
  ) {
    errors.push("Developer cannot be an approver.");
  }

  if (!Number.isSafeInteger(terms.quorum)) {
    errors.push("Quorum must be an integer.");
  } else {
    if (terms.quorum < 1) {
      errors.push("Quorum must be at least 1.");
    }
    if (terms.quorum < rules.minQuorum) {
      errors.push(`Quorum must be at least the protocol minimum (${rules.minQuorum}).`);
    }
    if (terms.quorum > terms.approvers.length) {
      errors.push("Quorum cannot exceed the number of approvers.");
    }
  }

  const validMin = Number.isSafeInteger(terms.minimum) && terms.minimum >= 1;
  const validGoal = Number.isSafeInteger(terms.goal) && terms.goal >= 1;
  if (!validMin) {
    errors.push("Minimum contribution must be an integer of at least 1 unit.");
  }
  if (!validGoal) {
    errors.push("Goal must be an integer of at least 1 unit.");
  }
  if (validMin && validGoal) {
    if (terms.minimum > terms.goal) {
      errors.push("Minimum contribution cannot exceed the goal.");
    }
    const maxContributors = Math.max(
      0,
      Math.min(rules.maxContributors, MAX_CONTRIBUTORS_CAP),
    );
    if (BigInt(terms.goal) > BigInt(terms.minimum) * BigInt(maxContributors)) {
      errors.push(
        `Goal cannot exceed minimum times ${maxContributors} allowed contributors.`,
      );
    }
  }

  if (
    terms.milestones.length < MIN_MILESTONES ||
    terms.milestones.length > MAX_MILESTONES
  ) {
    errors.push(
      `Campaign must have between ${MIN_MILESTONES} and ${MAX_MILESTONES} milestones.`,
    );
  }
  terms.milestones.forEach((m, i) => {
    if (typeof m.unitPrice !== "bigint" || m.unitPrice < MIN_MILESTONE_UNIT_PRICE) {
      errors.push(`Milestone ${i + 1} unit price must be at least 2 ada.`);
    }
  });

  const validRange =
    Number.isSafeInteger(txRange.start) &&
    Number.isSafeInteger(txRange.end) &&
    txRange.start < txRange.end;
  if (!validRange) {
    errors.push("Transaction validity range must have a finite start before end.");
  }

  const validFundingDeadline = Number.isSafeInteger(terms.fundingDeadline);
  if (!validFundingDeadline) {
    errors.push("Funding deadline must be a valid timestamp.");
  } else if (validRange && terms.fundingDeadline <= txRange.end) {
    errors.push("Funding deadline must be after the transaction validity end.");
  }

  let prevDeadline = validFundingDeadline ? terms.fundingDeadline : null;
  terms.milestones.forEach((m, i) => {
    if (!Number.isSafeInteger(m.deadline)) {
      errors.push(`Milestone ${i + 1} deadline must be a valid timestamp.`);
      prevDeadline = null;
      return;
    }
    if (prevDeadline !== null && m.deadline <= prevDeadline) {
      errors.push(
        i === 0
          ? "Milestone 1 deadline must be after the funding deadline."
          : `Milestone ${i + 1} deadline must be after milestone ${i} deadline.`,
      );
    }
    prevDeadline = m.deadline;
  });

  const lastMilestone = terms.milestones[terms.milestones.length - 1];
  if (
    validRange &&
    lastMilestone !== undefined &&
    Number.isSafeInteger(lastMilestone.deadline) &&
    BigInt(lastMilestone.deadline) > BigInt(txRange.start) + BigInt(MAX_CAMPAIGN_SPAN_MS)
  ) {
    errors.push("Last milestone deadline must be at most 365 days after validity start.");
  }

  if (!Number.isSafeInteger(terms.fee) || terms.fee < 0 || terms.fee > MAX_FEE_BPS) {
    errors.push(`Fee must be an integer between 0 and ${MAX_FEE_BPS} basis points.`);
  } else if (terms.fee !== rules.fee) {
    errors.push(`Fee must match protocol settings (${rules.fee} basis points).`);
  }

  const feeToAddr = parseAddress(terms.feeTo);
  if (feeToAddr === null) {
    errors.push("Fee recipient address must be a valid key or script address.");
  } else if (!sameAddress(terms.feeTo, rules.feeTo)) {
    errors.push("Fee recipient address must match protocol settings.");
  }

  const rulesFeeToAddr = parseAddress(rules.feeTo);
  const parsedNetworks = new Set(
    [devAddr, sponsorAddr, feeToAddr, rulesFeeToAddr]
      .filter((a): a is NonNullable<typeof a> => a !== null)
      .map((a) => a.networkId),
  );
  if (parsedNetworks.size > 1) {
    errors.push("All campaign and settings addresses must belong to the same Cardano network.");
  }

  return errors;
}
