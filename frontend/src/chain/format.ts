export const LOVELACE_PER_ADA = 1_000_000n;
export const PROTOCOL_FEE_DENOMINATOR = 10_000n;
export const DEFAULT_PROTOCOL_FEE_BPS = 200n; // 2%
export const MIN_PROTOCOL_FEE_LOVELACE = 2_000_000n; // Spec: fee under 2 ada is zero

export interface FormatAdaOptions {
  readonly unit?: "tADA" | "ADA";
  readonly maxDecimals?: number;
  readonly nonBreakingSpace?: boolean;
}

function addThousandsSeparators(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Format lovelace as exact ADA / tADA using bigint arithmetic (no floating point drift).
 */
export function formatAda(lovelace: bigint, options: FormatAdaOptions = {}): string {
  const unit = options.unit ?? "tADA";
  const maxDecimals = Math.min(6, Math.max(0, options.maxDecimals ?? 6));
  const sep = options.nonBreakingSpace ? "\u00A0" : " ";

  const negative = lovelace < 0n;
  const abs = negative ? -lovelace : lovelace;
  const whole = abs / LOVELACE_PER_ADA;
  const fracRaw = (abs % LOVELACE_PER_ADA).toString().padStart(6, "0").slice(0, maxDecimals);
  const fracTrimmed = fracRaw.replace(/0+$/, "");

  const prefix = negative ? "-" : "";
  const wholeText = addThousandsSeparators(whole.toString());
  const numberText = fracTrimmed ? `${wholeText}.${fracTrimmed}` : wholeText;
  return `${prefix}${numberText}${sep}${unit}`;
}

export function formatAdaNumber(lovelace: bigint, maxDecimals = 6): string {
  const negative = lovelace < 0n;
  const abs = negative ? -lovelace : lovelace;
  const whole = abs / LOVELACE_PER_ADA;
  const fracRaw = (abs % LOVELACE_PER_ADA).toString().padStart(6, "0").slice(0, maxDecimals);
  const fracTrimmed = fracRaw.replace(/0+$/, "");
  const prefix = negative ? "-" : "";
  const wholeText = addThousandsSeparators(whole.toString());
  return fracTrimmed ? `${prefix}${wholeText}.${fracTrimmed}` : `${prefix}${wholeText}`;
}

const COMPACT = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

/** Amount for a label with little room, such as "300 tADA" or "15B tADA". */
export function formatAdaShort(lovelace: bigint, unit: "ADA" | "tADA"): string {
  const ada = Number(lovelace / LOVELACE_PER_ADA);
  return ada < 100_000 ? formatAda(lovelace, { unit, maxDecimals: 2 }) : `${COMPACT.format(ada)} ${unit}`;
}

export function shortenAddress(address: string, head = 12, tail = 8): string {
  if (address.length <= head + tail + 3) return address;
  return `${address.slice(0, head)}...${address.slice(-tail)}`;
}

export function shortenHash(hash: string, head = 10, tail = 8): string {
  if (hash.length <= head + tail + 3) return hash;
  return `${hash.slice(0, head)}...${hash.slice(-tail)}`;
}

/**
 * Spec rule: the fee of a payment is floor(payment * fee / 10,000).
 * A fee under 2 ADA is zero because the ledger rejects tiny outputs.
 */
export function computeProtocolFee(
  paymentLovelace: bigint,
  feeBps: bigint = DEFAULT_PROTOCOL_FEE_BPS,
): bigint {
  if (paymentLovelace <= 0n || feeBps <= 0n) return 0n;
  const rawFee = (paymentLovelace * feeBps) / PROTOCOL_FEE_DENOMINATOR;
  return rawFee < MIN_PROTOCOL_FEE_LOVELACE ? 0n : rawFee;
}

export interface WorkedExampleOutcome {
  readonly id: "funding-shortfall" | "first-milestone-missed" | "second-milestone-missed" | "both-paid";
  readonly label: string;
  readonly summary: string;
  readonly anaUnits: number;
  readonly brunoUnits: number;
  readonly paidMilestones: number;
  readonly developerLovelace: bigint;
  readonly protocolLovelace: bigint;
  readonly anaRefundLovelace: bigint;
  readonly brunoRefundLovelace: bigint;
  readonly totalPooledLovelace: bigint;
}

export const WORKED_EXAMPLE_SPEC = {
  goalUnits: 100,
  unitPriceLovelace: 10n * LOVELACE_PER_ADA,
  feeBps: DEFAULT_PROTOCOL_FEE_BPS,
  milestones: [
    { id: "m1", name: "Milestone 1", unitPriceLovelace: 3n * LOVELACE_PER_ADA },
    { id: "m2", name: "Milestone 2", unitPriceLovelace: 7n * LOVELACE_PER_ADA },
  ] as const,
  contributors: [
    { name: "Ana", units: 25 },
    { name: "Bruno", units: 75 },
  ] as const,
};

export function calculateWorkedOutcome(params: {
  readonly id: WorkedExampleOutcome["id"];
  readonly label: string;
  readonly summary: string;
  readonly anaUnits: number;
  readonly brunoUnits: number;
  readonly paidMilestones: number;
}): WorkedExampleOutcome {
  const milestones = WORKED_EXAMPLE_SPEC.milestones;
  const totalPricePerUnit = milestones.reduce((acc, m) => acc + m.unitPriceLovelace, 0n);
  const soldUnits = BigInt(params.anaUnits + params.brunoUnits);
  const totalPooledLovelace = soldUnits * totalPricePerUnit;

  let developerLovelace = 0n;
  let protocolLovelace = 0n;

  for (let i = 0; i < params.paidMilestones && i < milestones.length; i++) {
    const milestone = milestones[i];
    if (!milestone) continue;
    const gross = BigInt(WORKED_EXAMPLE_SPEC.goalUnits) * milestone.unitPriceLovelace;
    const fee = computeProtocolFee(gross, WORKED_EXAMPLE_SPEC.feeBps);
    developerLovelace += gross - fee;
    protocolLovelace += fee;
  }

  let unpaidRate = 0n;
  for (let i = params.paidMilestones; i < milestones.length; i++) {
    const milestone = milestones[i];
    if (!milestone) continue;
    unpaidRate += milestone.unitPriceLovelace;
  }

  const anaRefundLovelace = BigInt(params.anaUnits) * unpaidRate;
  const brunoRefundLovelace = BigInt(params.brunoUnits) * unpaidRate;

  return {
    id: params.id,
    label: params.label,
    summary: params.summary,
    anaUnits: params.anaUnits,
    brunoUnits: params.brunoUnits,
    paidMilestones: params.paidMilestones,
    developerLovelace,
    protocolLovelace,
    anaRefundLovelace,
    brunoRefundLovelace,
    totalPooledLovelace,
  };
}

export const WORKED_EXAMPLE_OUTCOMES: readonly WorkedExampleOutcome[] = [
  calculateWorkedOutcome({
    id: "funding-shortfall",
    label: "Funding closed at 99 units, 74 of them Bruno's",
    summary:
      "The funding deadline passes one unit short of the 100-unit goal. Anyone can send one refund transaction returning every contributor's full deposit with zero protocol fee.",
    anaUnits: 25,
    brunoUnits: 74,
    paidMilestones: 0,
  }),
  calculateWorkedOutcome({
    id: "first-milestone-missed",
    label: "All units sold, first milestone never paid",
    summary:
      "All 100 units are sold, but approvers do not pay Milestone 1 by its deadline. Anyone can trigger the refund so Ana recovers 250 tADA and Bruno recovers 750 tADA.",
    anaUnits: 25,
    brunoUnits: 75,
    paidMilestones: 0,
  }),
  calculateWorkedOutcome({
    id: "second-milestone-missed",
    label: "First milestone paid, second never paid",
    summary:
      "Approvers release Milestone 1 (300 tADA: 294 to the developer and 6 to the protocol). Milestone 2 misses its deadline, so the remaining 700 tADA splits proportionally: 175 to Ana and 525 to Bruno.",
    anaUnits: 25,
    brunoUnits: 75,
    paidMilestones: 1,
  }),
  calculateWorkedOutcome({
    id: "both-paid",
    label: "Both milestones paid",
    summary:
      "Approvers sign both deliveries. The developer receives 980 tADA across the two payouts, the protocol receives 20 tADA (2%), and the campaign closes while returning the reserve to the sponsor.",
    anaUnits: 25,
    brunoUnits: 75,
    paidMilestones: 2,
  }),
];

const UTF8_ENCODER = new TextEncoder();

/** Count exact UTF-8 byte length (matches on-chain ByteArray length checks). */
export function utf8ByteLength(text: string): number {
  return UTF8_ENCODER.encode(text).length;
}

/** Format basis points (0..500) as a clean percentage string (e.g. 200 -> "2%"). */
export function formatFeePercent(feeBps: number): string {
  const pct = feeBps / 100;
  return `${Number.isInteger(pct) ? pct.toString() : pct.toFixed(2).replace(/0+$/, "")}%`;
}

/** Format a POSIX millisecond timestamp in unambiguous UTC ISO-like style. */
export function formatUtcDateTime(posixMs: number): string {
  if (!Number.isFinite(posixMs)) return "Invalid time";
  const d = new Date(posixMs);
  if (Number.isNaN(d.getTime())) return "Invalid time";
  const iso = d.toISOString();
  const precision = d.getUTCMilliseconds() ? 23 : d.getUTCSeconds() ? 19 : 16;
  return `${iso.slice(0, 10)} ${iso.slice(11, precision)} UTC`;
}

/** Day of a POSIX millisecond timestamp in UTC, such as "Dec 28" or "Dec 28, 2027". */
export function formatUtcDay(posixMs: number, nowMs: number): string {
  const day = new Date(posixMs);
  return day.toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: day.getUTCFullYear() === new Date(nowMs).getUTCFullYear() ? undefined : "numeric",
  });
}

/** Convert a POSIX ms timestamp to an HTML datetime-local value in UTC ("YYYY-MM-DDTHH:MM"). */
export function toUtcDateTimeLocalValue(posixMs: number): string {
  if (!Number.isFinite(posixMs)) return "";
  const d = new Date(posixMs);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 16);
}

/** Parse a UTC datetime-local string ("YYYY-MM-DDTHH:MM") into POSIX ms, or null. */
export function parseUtcDateTimeLocal(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(trimmed)) return null;
  const ms = Date.parse(`${trimmed}Z`);
  return Number.isSafeInteger(ms) ? ms : null;
}

/** Length of time in at most two units, such as "3d 4h", "2h 5m" or "under 1m". */
export function formatSpan(durationMs: number): string {
  const seconds = Math.floor(Math.abs(durationMs) / 1000);
  if (seconds < 60) return "under 1m";
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const mins = Math.floor((seconds % 3_600) / 60);

  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${mins}m`;
}

/** Format a short relative deadline label against `nowMs` (e.g. "in 3d 4h" or "2h ago"). */
export function formatRelativeDeadline(targetMs: number, nowMs: number): string {
  const diffMs = targetMs - nowMs;
  if (Math.abs(diffMs) < 60_000) {
    return diffMs >= 0 ? "in under 1m" : "just passed";
  }
  const span = formatSpan(diffMs);
  return diffMs >= 0 ? `in ${span}` : `${span} ago`;
}

/**
 * Parse a decimal ADA string (up to 6 decimal places) into exact lovelace bigint,
 * or return null when empty or invalid.
 */
export function parseAdaToLovelace(raw: string): bigint | null {
  const trimmed = raw.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{1,6})?$/.test(trimmed)) return null;
  const [wholePart, fracPart = ""] = trimmed.split(".");
  const whole = BigInt(wholePart ?? "0");
  const frac = BigInt(fracPart.padEnd(6, "0"));
  return whole * LOVELACE_PER_ADA + frac;
}

/** Return the display unit label ("ADA" for mainnet, "tADA" otherwise). */
export function adaUnitForNetwork(network: string): "ADA" | "tADA" {
  return network === "mainnet" ? "ADA" : "tADA";
}

const ON_CHAIN_UNSAFE_CHARS_RE =
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/**
 * Strip ASCII control characters and Unicode bidirectional override controls
 * from untrusted on-chain UTF-8 text (title, brief, evidence) before display.
 */
export function sanitizeOnChainText(raw: string): string {
  return raw.replace(ON_CHAIN_UNSAFE_CHARS_RE, "");
}
