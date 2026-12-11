import {
  type BuiltTx,
  core,
  type UTxO,
} from "@meshsdk/core";

import {
  campaignBalance,
  campaignPrice,
  campaignStage,
  LOVELACE_PER_ADA,
  nextMilestone,
  paidCount,
  paymentSplit,
  refundAmounts,
  refundDueAt,
  remainingRate,
  type Rules,
  unitsLeft,
  unitsSold,
} from "./campaign.js";
import {
  type StrictCosignReview,
  type CosignNetwork,
  MAX_COSIGN_TX_BYTES,
  decodeCosignEnvelope,
  encodeCosignEnvelope,
} from "./cosign.js";
import { isHash28, parseAddress } from "./datum.js";
import type { ReferenceScriptLocation } from "./deployments.js";
import { type Network, type ProviderConfig, redactSecrets } from "./node.js";
import type { CampaignProtocol, LiveCampaign } from "./protocol.js";
import {
  decodeSettings,
  rulesEqual,
  type SettingsDeployment,
  type SettingsRef,
  settingsRefFor,
  validateRules,
} from "./settings.js";
import type {
  BuiltCampaignTx,
  CampaignTxSummary,
  CreateCampaignTermsInput,
} from "./transactions.js";

// Pure CLI argument parsing, terms JSON validation, partial-tx exchange
// encoding/decoding, plain-English output formatters, and idempotent deploy
// orchestration. Kept free of filesystem/stdin side effects so every branch is
// directly unit-testable.

const HEX_RE = /^[0-9a-f]+$/i;
const DIGITS_RE = /^\d+$/;
const ISO_WITH_TZ_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

// ---------------------------- Formatting primitives --------------------------

/** Format lovelace as exact ADA with trimmed trailing fractional zeroes. */
export function formatAda(lovelace: bigint): string {
  const negative = lovelace < 0n;
  const abs = negative ? -lovelace : lovelace;
  const whole = abs / LOVELACE_PER_ADA;
  const frac = abs % LOVELACE_PER_ADA;
  const sign = negative ? "-" : "";
  if (frac === 0n) return `${sign}${whole.toString()} ADA`;
  const fracText = frac.toString().padStart(6, "0").replace(/0+$/, "");
  return `${sign}${whole.toString()}.${fracText} ADA`;
}

/** Format basis points as percentage + bps (e.g. `200` -> `2% (200 bps)`). */
export function formatBps(bps: number): string {
  const pct = (bps / 100).toString();
  return `${pct}% (${bps} bps)`;
}

/** Format POSIX milliseconds as a UTC timestamp string (`YYYY-MM-DD HH:MM:SS UTC`). */
export function formatUtc(ms: number): string {
  return new Date(ms)
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d{3}Z$/, " UTC");
}

/** Format protocol Rules on one line. */
export function formatRules(rules: Rules): string {
  return (
    `open=${rules.open} minQuorum=${rules.minQuorum} ` +
    `maxContributors=${rules.maxContributors} fee=${formatBps(rules.fee)} feeTo=${rules.feeTo}`
  );
}

/** Safe provider description that never leaks Demeter or Blockfrost API keys. */
export function formatProviderLabel(
  provider: ProviderConfig,
  network: Network,
): string {
  if (provider.kind === "yaci") return `yaci (${provider.url})`;
  if (provider.projectId !== undefined || provider.url.includes(".blockfrost.io/")) {
    return `blockfrost (${network})`;
  }
  return `demeter (${network})`;
}

/** Format an error cleanly for CLI users while redacting any embedded secrets. */
export function formatCliError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : JSON.stringify(err);
  const safe = redactSecrets(raw || "Unknown error");

  if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|network error/i.test(safe)) {
    return `Provider error: could not reach the chain endpoint (${safe}). Check INDEXER_URL, DEMETER_API_KEY, or BLOCKFROST_API_KEY.`;
  }
  if (/status code 40[13]|\b401\b|\b403\b|unauthorized|forbidden/i.test(safe)) {
    return `Provider error: authentication failed (${safe}). Check that DEMETER_API_KEY or BLOCKFROST_API_KEY matches CARDANO_NETWORK.`;
  }
  if (/status code 429|\b429\b|rate limit/i.test(safe)) {
    return `Provider error: rate limited by the chain endpoint (${safe}). Wait and retry.`;
  }
  if (/status code 5\d\d|service unavailable|bad gateway/i.test(safe)) {
    return `Provider error: chain endpoint returned a server error (${safe}).`;
  }
  if (/script execution failed on chain/i.test(safe)) return safe;
  if (/not enough|insufficient|no utxos found|collateral/i.test(safe)) {
    return `Insufficient funds or collateral: ${safe}`;
  }
  if (/OutsideValidityInterval|TimeTranslationPastHorizon|deadline has passed/i.test(safe)) {
    return `Deadline or validity window error: ${safe}`;
  }
  return safe;
}

// --------------------------- CLI argument parsing ----------------------------

export type ParsedCommand =
  | { kind: "help" }
  | { kind: "status" }
  | { kind: "list" }
  | { kind: "show"; id: string }
  | { kind: "create"; file: string; yes: boolean }
  | { kind: "contribute"; id: string; units: number; refundTo?: string; yes: boolean }
  | {
      kind: "pay";
      id: string;
      evidence: string;
      approvers?: string[];
      out?: string;
      yes: boolean;
    }
  | { kind: "sign"; file: string; out?: string; yes: boolean }
  | { kind: "submit"; file: string; yes: boolean }
  | {
      kind: "refund";
      id: string;
      early: boolean;
      approvers?: string[];
      out?: string;
      yes: boolean;
    }
  | {
      kind: "deploy";
      fee?: number;
      minQuorum?: number;
      maxContributors?: number;
      feeTo?: string;
      delay: number;
      yes: boolean;
      confirmMainnet?: boolean;
      allowScriptFeeTo?: boolean;
    }
  | { kind: "settings-init"; delay: number; force?: boolean; confirmMainnet?: boolean }
  | { kind: "settings-propose"; args: string[] }
  | { kind: "settings-apply"; confirmMainnet?: boolean }
  | { kind: "settings-set"; args: string[] };

function requireFlagValue(args: readonly string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (value === undefined || value.startsWith("-")) {
    throw new Error(`Missing value for ${flag}.`);
  }
  return value;
}

function parseStrictNonNegInt(raw: string, label: string): number {
  if (!DIGITS_RE.test(raw)) {
    throw new Error(`Invalid ${label} "${raw}": expected a non-negative integer.`);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new Error(`Invalid ${label} "${raw}": expected a safe non-negative integer.`);
  }
  return n;
}

function parseStrictPositiveInt(raw: string, label: string): number {
  const n = parseStrictNonNegInt(raw, label);
  if (n < 1) {
    throw new Error(`Invalid ${label} "${raw}": expected a positive integer.`);
  }
  return n;
}

function parseApproversCsv(raw: string): string[] {
  const items = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (items.length === 0) {
    throw new Error("--approvers must contain at least one 28-byte hex key hash.");
  }
  for (const hash of items) {
    if (!isHash28(hash)) {
      throw new Error(`Invalid approver key hash "${hash}": expected 56 hex characters.`);
    }
  }
  return items.map((h) => h.toLowerCase());
}

/** Parse CLI arguments (excluding `node` and script path) into a typed command. */
export function parseCliArgs(argv: readonly string[]): ParsedCommand {
  const [command, ...rest] = argv;

  if (command === undefined || command === "status") {
    if (rest.length > 0) {
      throw new Error(`status takes no arguments (got "${rest[0]}").`);
    }
    return { kind: "status" };
  }
  if (command === "--help" || command === "-h" || command === "help") {
    return { kind: "help" };
  }

  switch (command) {
    case "campaigns":
    case "list": {
      if (rest.length > 0) {
        throw new Error(`${command} takes no arguments (got "${rest[0]}").`);
      }
      return { kind: "list" };
    }

    case "campaign":
    case "show": {
      if (rest.length !== 1 || rest[0]!.startsWith("-")) {
        throw new Error(`usage: ${command} <campaign-id>`);
      }
      return { kind: "show", id: rest[0]! };
    }

    case "create": {
      let file: string | undefined;
      let yes = false;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === "--yes" || arg === "-y") {
          yes = true;
        } else if (arg.startsWith("-")) {
          throw new Error(`Unknown option "${arg}" for create.`);
        } else if (file === undefined) {
          file = arg;
        } else {
          throw new Error(`Unexpected argument "${arg}". usage: create <terms.json> [--yes]`);
        }
      }
      if (file === undefined) {
        throw new Error("usage: create <terms.json> [--yes]");
      }
      return { kind: "create", file, yes };
    }

    case "contribute": {
      const positional: string[] = [];
      let refundTo: string | undefined;
      let yes = false;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === "--yes" || arg === "-y") {
          yes = true;
        } else if (arg === "--refund-to") {
          refundTo = requireFlagValue(rest, i, "--refund-to");
          i++;
        } else if (arg.startsWith("-")) {
          throw new Error(`Unknown option "${arg}" for contribute.`);
        } else {
          positional.push(arg);
        }
      }
      if (positional.length !== 2) {
        throw new Error(
          "usage: contribute <campaign-id> <units> [--refund-to <addr>] [--yes]",
        );
      }
      const units = parseStrictPositiveInt(positional[1]!, "units");
      return { kind: "contribute", id: positional[0]!, units, refundTo, yes };
    }

    case "pay": {
      const positional: string[] = [];
      let approvers: string[] | undefined;
      let out: string | undefined;
      let yes = false;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === "--yes" || arg === "-y") {
          yes = true;
        } else if (arg === "--approvers") {
          approvers = parseApproversCsv(requireFlagValue(rest, i, "--approvers"));
          i++;
        } else if (arg === "--out") {
          out = requireFlagValue(rest, i, "--out");
          i++;
        } else if (arg.startsWith("-")) {
          throw new Error(`Unknown option "${arg}" for pay.`);
        } else {
          positional.push(arg);
        }
      }
      if (positional.length !== 2) {
        throw new Error(
          "usage: pay <campaign-id> <evidence> [--approvers <h1,h2,...>] [--out <tx.json>] [--yes]",
        );
      }
      return {
        kind: "pay",
        id: positional[0]!,
        evidence: positional[1]!,
        approvers,
        out,
        yes,
      };
    }

    case "sign": {
      let file: string | undefined;
      let out: string | undefined;
      let yes = false;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === "--yes" || arg === "-y") {
          yes = true;
        } else if (arg === "--out") {
          out = requireFlagValue(rest, i, "--out");
          i++;
        } else if (arg.startsWith("-")) {
          throw new Error(`Unknown option "${arg}" for sign.`);
        } else if (file === undefined) {
          file = arg;
        } else {
          throw new Error(`Unexpected argument "${arg}". usage: sign <tx-file> [--out <tx-file>] [--yes]`);
        }
      }
      if (file === undefined) {
        throw new Error("usage: sign <tx-file> [--out <tx-file>] [--yes]");
      }
      return { kind: "sign", file, out, yes };
    }

    case "submit": {
      let file: string | undefined;
      let yes = false;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === "--yes" || arg === "-y") {
          yes = true;
        } else if (arg.startsWith("-")) {
          throw new Error(`Unknown option "${arg}" for submit.`);
        } else if (file === undefined) {
          file = arg;
        } else {
          throw new Error(`Unexpected argument "${arg}". usage: submit <tx-file> [--yes]`);
        }
      }
      if (file === undefined) {
        throw new Error("usage: submit <tx-file> [--yes]");
      }
      return { kind: "submit", file, yes };
    }

    case "refund": {
      let id: string | undefined;
      let early = false;
      let approvers: string[] | undefined;
      let out: string | undefined;
      let yes = false;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === "--yes" || arg === "-y") {
          yes = true;
        } else if (arg === "--early") {
          early = true;
        } else if (arg === "--approvers") {
          approvers = parseApproversCsv(requireFlagValue(rest, i, "--approvers"));
          early = true;
          i++;
        } else if (arg === "--out") {
          out = requireFlagValue(rest, i, "--out");
          i++;
        } else if (arg.startsWith("-")) {
          throw new Error(`Unknown option "${arg}" for refund.`);
        } else if (id === undefined) {
          id = arg;
        } else {
          throw new Error(
            `Unexpected argument "${arg}". usage: refund <campaign-id> [--early] [--approvers <h1,h2,...>] [--out <tx.json>] [--yes]`,
          );
        }
      }
      if (id === undefined) {
        throw new Error(
          "usage: refund <campaign-id> [--early] [--approvers <h1,h2,...>] [--out <tx.json>] [--yes]",
        );
      }
      return { kind: "refund", id, early, approvers, out, yes };
    }

    case "deploy": {
      let fee: number | undefined;
      let minQuorum: number | undefined;
      let maxContributors: number | undefined;
      let feeTo: string | undefined;
      let delay = 0;
      let yes = false;
      let confirmMainnet = false;
      let allowScriptFeeTo = false;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === "--yes" || arg === "-y") {
          yes = true;
        } else if (arg === "--fee") {
          fee = parseStrictNonNegInt(requireFlagValue(rest, i, "--fee"), "--fee");
          i++;
        } else if (arg === "--min-quorum") {
          minQuorum = parseStrictPositiveInt(
            requireFlagValue(rest, i, "--min-quorum"),
            "--min-quorum",
          );
          i++;
        } else if (arg === "--max-contributors") {
          maxContributors = parseStrictPositiveInt(
            requireFlagValue(rest, i, "--max-contributors"),
            "--max-contributors",
          );
          i++;
        } else if (arg === "--fee-to") {
          feeTo = requireFlagValue(rest, i, "--fee-to");
          i++;
        } else if (arg === "--delay") {
          delay = parseStrictNonNegInt(requireFlagValue(rest, i, "--delay"), "--delay");
          i++;
        } else if (arg === "--confirm-mainnet") {
          confirmMainnet = true;
        } else if (arg === "--allow-script-fee-to") {
          allowScriptFeeTo = true;
        } else {
          throw new Error(
            `Unknown option "${arg}" for deploy. Use --fee, --min-quorum, --max-contributors, --fee-to, --delay, --yes, --confirm-mainnet, --allow-script-fee-to.`,
          );
        }
      }
      return {
        kind: "deploy",
        fee,
        minQuorum,
        maxContributors,
        feeTo,
        delay,
        yes,
        ...(confirmMainnet ? { confirmMainnet: true } : {}),
        ...(allowScriptFeeTo ? { allowScriptFeeTo: true } : {}),
      };
    }

    case "settings-init": {
      let force = false;
      let confirmMainnet = false;
      const positional: string[] = [];
      for (const arg of rest) {
        if (arg === "--force") {
          force = true;
        } else if (arg === "--confirm-mainnet") {
          confirmMainnet = true;
        } else if (arg.startsWith("-")) {
          throw new Error(`Unknown option "${arg}" for settings-init. Use --force or --confirm-mainnet.`);
        } else {
          positional.push(arg);
        }
      }
      if (positional.length > 1) {
        throw new Error("usage: settings-init [applyDelayMs] [--force] [--confirm-mainnet]");
      }
      const delay =
        positional[0] === undefined ? 0 : parseStrictNonNegInt(positional[0], "applyDelayMs");
      return {
        kind: "settings-init",
        delay,
        ...(force ? { force: true } : {}),
        ...(confirmMainnet ? { confirmMainnet: true } : {}),
      };
    }

    case "settings-propose":
      return { kind: "settings-propose", args: [...rest] };

    case "settings-apply": {
      let confirmMainnet = false;
      for (const arg of rest) {
        if (arg === "--confirm-mainnet") {
          confirmMainnet = true;
        } else {
          throw new Error(`Unknown option "${arg}" for settings-apply. Use --confirm-mainnet.`);
        }
      }
      return {
        kind: "settings-apply",
        ...(confirmMainnet ? { confirmMainnet: true } : {}),
      };
    }

    case "settings-set":
      return { kind: "settings-set", args: [...rest] };

    default:
      throw new Error(
        `Unknown command "${command}". Run with --help to see available commands.`,
      );
  }
}

/** Human-readable CLI help message. */
export function formatUsage(): string {
  return [
    "Cardao Build CLI",
    "",
    "Read-only commands (no MNEMONIC required):",
    "  status                                    Network, blueprint hash, reference script, Settings",
    "  campaigns | list                          List all live campaigns",
    "  campaign <id> | show <id>                 Inspect one campaign with Pay & Refund breakdowns",
    "",
    "Campaign transaction commands (pass --yes to skip interactive confirmation):",
    "  create <terms.json> [--yes]               Create a campaign from a JSON terms file",
    "  contribute <id> <units> [--refund-to <addr>] [--yes]",
    "                                            Buy units in an open campaign",
    "  pay <id> <evidence> [--approvers <h1,h2,...>] [--out <tx.json>] [--yes]",
    "                                            Pay the next milestone (or export partial tx)",
    "  sign <tx-file> [--out <tx-file>] [--yes]  Verify and add your signature to a partial tx",
    "  submit <tx-file> [--yes]                  Verify and submit a fully signed tx",
    "  refund <id> [--early] [--approvers <h1,h2,...>] [--out <tx.json>] [--yes]",
    "                                            Refund everyone and close a campaign",
    "",
    "Protocol deployment & Settings commands:",
    "  deploy [--fee <bps>] [--min-quorum <n>] [--max-contributors <n>] [--fee-to <addr>] [--delay <ms>] [--yes]",
    "                                            Idempotently launch Settings and publish reference script",
    "  settings-init [delayMs]                   Launch Settings with default Rules",
    "  settings-propose [flags...]               Propose updated Settings Rules",
    "  settings-apply                            Wait for proposal window and apply",
    "  settings-set [flags...]                   Propose, wait, and apply Settings Rules",
  ].join("\n");
}

// --------------------------- Terms JSON parsing ------------------------------

function parseLovelaceField(value: unknown, label: string): bigint {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`${label} must be a non-negative integer lovelace amount.`);
    }
    return BigInt(value);
  }
  if (typeof value === "string" && DIGITS_RE.test(value.trim())) {
    return BigInt(value.trim());
  }
  throw new Error(`${label} must be a non-negative integer or digit string in lovelace.`);
}

function parseTimestampField(value: unknown, label: string): number {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`${label} must be a positive POSIX millisecond timestamp.`);
    }
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!ISO_WITH_TZ_RE.test(trimmed)) {
      throw new Error(
        `${label} must be an ISO-8601 UTC timestamp with timezone (e.g. "2026-12-20T18:00:00Z") or POSIX ms integer.`,
      );
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isSafeInteger(parsed)) {
      throw new Error(`${label} is not a valid timestamp.`);
    }
    return parsed;
  }
  throw new Error(`${label} must be an ISO-8601 UTC string or POSIX ms integer.`);
}

function requireNonEmptyString(obj: Record<string, unknown>, key: string): string {
  const value = obj[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Missing or invalid field "${key}": expected a non-empty string.`);
  }
  return value;
}

function requireIntField(obj: Record<string, unknown>, key: string): number {
  const value = obj[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`Missing or invalid field "${key}": expected an integer.`);
  }
  return value;
}

/**
 * Parse and validate a `terms.json` file body into `CreateCampaignTermsInput`.
 * Deadlines accept ISO-8601 UTC strings or POSIX ms integers. Amounts accept
 * `unitPriceLovelace` (or `unitPrice`) and optional `reserveLovelace` (or `reserve`).
 */
export function parseTermsFileContent(
  raw: string,
  options?: { defaultSponsor?: string },
): CreateCampaignTermsInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `Invalid JSON in terms file: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Terms file must contain a JSON object.");
  }
  const obj = parsed as Record<string, unknown>;

  const title = requireNonEmptyString(obj, "title");
  const brief = requireNonEmptyString(obj, "brief");
  const developer = requireNonEmptyString(obj, "developer");
  if (parseAddress(developer)?.payment.kind !== "key") {
    throw new Error(
      `Invalid field "developer": expected a Shelley key address (got "${developer}").`,
    );
  }

  let sponsor: string;
  if (obj.sponsor !== undefined) {
    if (typeof obj.sponsor !== "string" || obj.sponsor.trim().length === 0) {
      throw new Error('Invalid field "sponsor": expected a non-empty Shelley key address.');
    }
    sponsor = obj.sponsor.trim();
  } else if (options?.defaultSponsor !== undefined) {
    sponsor = options.defaultSponsor;
  } else {
    throw new Error(
      'Missing field "sponsor": provide a Shelley key address or run with a configured wallet.',
    );
  }
  if (parseAddress(sponsor)?.payment.kind !== "key") {
    throw new Error(
      `Invalid field "sponsor": expected a Shelley key address (got "${sponsor}").`,
    );
  }

  if (!Array.isArray(obj.approvers) || obj.approvers.length === 0) {
    throw new Error('Field "approvers" must be a non-empty array of 28-byte hex key hashes.');
  }
  const approvers: string[] = [];
  for (let i = 0; i < obj.approvers.length; i++) {
    const item = obj.approvers[i];
    if (typeof item !== "string" || !isHash28(item)) {
      throw new Error(
        `Invalid field "approvers[${i}]": expected a 28-byte hex key hash (56 hex chars).`,
      );
    }
    approvers.push(item.toLowerCase());
  }

  const quorum = requireIntField(obj, "quorum");
  const goal = requireIntField(obj, "goal");
  const minimum = requireIntField(obj, "minimum");
  const fundingDeadline = parseTimestampField(obj.fundingDeadline, "fundingDeadline");

  if (!Array.isArray(obj.milestones) || obj.milestones.length === 0) {
    throw new Error('Field "milestones" must be a non-empty array.');
  }
  const milestones = obj.milestones.map((item, idx) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`Invalid field "milestones[${idx}]": expected an object.`);
    }
    const m = item as Record<string, unknown>;
    const rawPrice =
      m.unitPriceLovelace !== undefined ? m.unitPriceLovelace : m.unitPrice;
    if (rawPrice === undefined) {
      throw new Error(
        `Missing field "milestones[${idx}].unitPriceLovelace" (or "unitPrice").`,
      );
    }
    return {
      unitPrice: parseLovelaceField(rawPrice, `milestones[${idx}].unitPriceLovelace`),
      deadline: parseTimestampField(m.deadline, `milestones[${idx}].deadline`),
    };
  });

  const rawReserve =
    obj.reserveLovelace !== undefined ? obj.reserveLovelace : obj.reserve;
  const reserve =
    rawReserve !== undefined
      ? parseLovelaceField(rawReserve, "reserveLovelace")
      : undefined;

  const fee = obj.fee !== undefined ? requireIntField(obj, "fee") : undefined;
  let feeTo: string | undefined;
  if (obj.feeTo !== undefined) {
    feeTo = requireNonEmptyString(obj, "feeTo");
    if (parseAddress(feeTo) === null) {
      throw new Error(`Invalid field "feeTo": expected a valid Shelley address.`);
    }
  }

  return {
    title,
    brief,
    developer,
    sponsor,
    reserve,
    approvers,
    quorum,
    goal,
    minimum,
    fundingDeadline,
    milestones,
    fee,
    feeTo,
  };
}

// ------------------------ Partial-tx exchange payload ------------------------

export type TxExchangePayload = {
  v: 1;
  network: CosignNetwork;
  cbor: string;
};

export type ParsedTxPayload = {
  v: 1;
  network?: CosignNetwork;
  cbor: string;
};

/** Serialize the common exchange format for any supported CLI network. */
export function serializeTxPayload(payload: TxExchangePayload): string {
  return `${JSON.stringify(JSON.parse(encodeCosignEnvelope(payload)), null, 2)}\n`;
}

/**
 * Parse a `{ v: 1, network, cbor }` exchange JSON file (or bare CBOR hex) and
 * verify that the CBOR decodes cleanly with `is_valid === true`. Uses
 * the same key, network and size checks as the browser.
 */
export function parseTxPayload(raw: string): ParsedTxPayload {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error("Transaction file is empty.");
  }

  let network: CosignNetwork | undefined;
  let cbor: string;
  if (trimmed.startsWith("{")) {
    ({ network, cbor } = decodeCosignEnvelope(trimmed));
  } else {
    cbor = trimmed.toLowerCase();
  }
  if (cbor.length > MAX_COSIGN_TX_BYTES * 2) throw new Error("The transaction exceeds the maximum size.");
  if (cbor.length % 2 !== 0 || !HEX_RE.test(cbor)) {
    throw new Error("Invalid transaction CBOR: expected even-length hex bytes.");
  }

  let rawTx: ReturnType<typeof core.Transaction.fromCbor>;
  try {
    rawTx = core.Transaction.fromCbor(core.TxCBOR(cbor));
  } catch (err) {
    throw new Error(
      `Failed to decode transaction CBOR: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!rawTx.isValid()) {
    throw new Error(
      "Transaction has is_valid = false (collateral-drain risk) and cannot be signed or submitted.",
    );
  }

  return { v: 1, network, cbor };
}

// ------------------------ Plain-English Formatters ---------------------------

function stageLabel(live: LiveCampaign, nowMs: number): string {
  const stage = campaignStage(live.campaign, nowMs);
  switch (stage.kind) {
    case "funding":
      return `Funding (${stage.unitsLeft} units left)`;
    case "delivering":
      return `Delivering (milestone ${stage.milestoneIndex + 1} of ${live.campaign.terms.milestones.length})`;
    case "refundDue":
      return stage.reason === "fundingExpired"
        ? "Refund due (funding expired)"
        : "Refund due (milestone expired)";
    case "completed":
      return "Completed";
  }
}

/** Format a list of live campaigns for `campaigns` / `list`. */
export function formatCampaignList(
  campaigns: readonly LiveCampaign[],
  nowMs: number,
): string {
  if (campaigns.length === 0) {
    return "No live campaigns found.";
  }

  const lines: string[] = [`Live campaigns (${campaigns.length}):`];
  for (const live of campaigns) {
    const { terms } = live.campaign;
    const sold = unitsSold(live.campaign);
    const price = campaignPrice(terms);
    const paid = paidCount(live.campaign);
    const due = refundDueAt(live.campaign);
    const stage = campaignStage(live.campaign, nowMs);
    const refundStatus =
      stage.kind === "refundDue"
        ? `DUE since ${formatUtc(stage.dueAt)} (anyone can trigger)`
        : due !== null
          ? `not due (next deadline ${formatUtc(due)})`
          : "none";

    lines.push("");
    lines.push(`ID:         ${live.id}`);
    lines.push(`Title:      ${terms.title}`);
    lines.push(`Stage:      ${stageLabel(live, nowMs)}`);
    lines.push(
      `Funding:    ${sold}/${terms.goal} units (${formatAda(price)}/unit, goal ${formatAda(BigInt(terms.goal) * price)})`,
    );
    lines.push(`Milestones: ${paid}/${terms.milestones.length} paid`);
    lines.push(`Refund:     ${refundStatus}`);
  }
  return lines.join("\n");
}

/** Format full plain-English details and Pay/Refund breakdowns for one campaign. */
export function formatCampaignDetail(live: LiveCampaign, nowMs: number): string {
  const { campaign } = live;
  const { terms } = campaign;
  const sold = unitsSold(campaign);
  const left = unitsLeft(campaign);
  const price = campaignPrice(terms);
  const rate = remainingRate(campaign);
  const stage = campaignStage(campaign, nowMs);
  const due = refundDueAt(campaign);
  const next = nextMilestone(campaign);
  const split = paymentSplit(campaign);
  const refunds = refundAmounts(campaign);

  const lines: string[] = [
    `Campaign ${live.id}`,
    `Title:            ${terms.title}`,
    `Brief:            ${terms.brief}`,
    `Stage:            ${stageLabel(live, nowMs)}`,
    `UTxO:             ${live.utxo.input.txHash}#${live.utxo.input.outputIndex}`,
    `Locked balance:   ${formatAda(live.lovelace)} (expected ${formatAda(campaignBalance(campaign))})`,
    "",
    "Terms:",
    `  Developer:        ${terms.developer}`,
    `  Sponsor:          ${terms.sponsor}`,
    `  Reserve:          ${formatAda(terms.reserve)}`,
    `  Units:            ${sold}/${terms.goal} sold (${left} left, minimum ${terms.minimum} units/contribution)`,
    `  Unit price:       ${formatAda(price)} (goal total ${formatAda(BigInt(terms.goal) * price)})`,
    `  Funding deadline: ${formatUtc(terms.fundingDeadline)}`,
    `  Protocol fee:     ${formatBps(terms.fee)} -> ${terms.feeTo}`,
    "",
    `Approvers (${terms.quorum} of ${terms.approvers.length} required):`,
  ];

  terms.approvers.forEach((hash, idx) => {
    lines.push(`  ${idx + 1}. ${hash}`);
  });

  lines.push("");
  lines.push(`Milestones (${paidCount(campaign)}/${terms.milestones.length} paid):`);
  terms.milestones.forEach((m, idx) => {
    const gross = BigInt(terms.goal) * m.unitPrice;
    const ev = campaign.evidence[idx];
    const status =
      ev !== undefined
        ? `PAID (evidence: "${ev}")`
        : idx === campaign.evidence.length
          ? "NEXT"
          : "UPCOMING";
    lines.push(
      `  ${idx + 1}. ${formatAda(m.unitPrice)}/unit (${formatAda(gross)} total) | due ${formatUtc(m.deadline)} | ${status}`,
    );
  });

  lines.push("");
  lines.push(`Contributors (${campaign.positions.length}):`);
  if (campaign.positions.length === 0) {
    lines.push("  None yet.");
  } else {
    campaign.positions.forEach((pos, idx) => {
      const refundable = BigInt(pos.units) * rate;
      lines.push(
        `  ${idx + 1}. ${pos.units} units (${formatAda(refundable)} refundable) -> ${pos.refundTo}`,
      );
    });
  }

  lines.push("");
  lines.push("Next Pay breakdown:");
  if (next === null || split === null) {
    lines.push("  All milestones have already been paid.");
  } else {
    const milestoneNum = campaign.evidence.length + 1;
    const isLast = milestoneNum === terms.milestones.length;
    if (left > 0) {
      lines.push(
        `  Not yet payable: ${left} unit(s) still needed before milestone ${milestoneNum} can be paid.`,
      );
    } else if (nowMs >= next.deadline) {
      lines.push(
        `  Not payable: milestone ${milestoneNum} deadline passed at ${formatUtc(next.deadline)}.`,
      );
    } else {
      lines.push(
        `  Payable until ${formatUtc(next.deadline)} with ${terms.quorum} approver signature(s).`,
      );
    }
    lines.push(`  Milestone ${milestoneNum} gross: ${formatAda(split.total)}`);
    lines.push(`  Developer receives: ${formatAda(split.developer)} -> ${terms.developer}`);
    lines.push(
      split.fee > 0n
        ? `  Protocol fee:       ${formatAda(split.fee)} -> ${terms.feeTo}`
        : `  Protocol fee:       0 ADA (under 2 ADA minimum or 0% rate)`,
    );
    lines.push(
      isLast
        ? `  Closes campaign:    sponsor receives ${formatAda(terms.reserve)} reserve -> ${terms.sponsor}`
        : `  Continues with:     ${formatAda(live.lovelace - split.total)} locked in campaign`,
    );
  }

  lines.push("");
  lines.push("Refund breakdown:");
  if (stage.kind === "refundDue") {
    lines.push(
      `  Status: DUE since ${formatUtc(stage.dueAt)}. Anyone can submit Refund (caller pays only the network fee).`,
    );
  } else if (due !== null) {
    lines.push(
      `  Status: Not due until ${formatUtc(due)}. Early refund requires ${terms.quorum} approver signature(s) (--early).`,
    );
  }
  lines.push(`  Protocol fee:       0 ADA (never charged on refunds)`);
  lines.push(`  Output 0 (sponsor): ${formatAda(terms.reserve)} -> ${terms.sponsor}`);
  if (refunds.length === 0) {
    lines.push("  Contributors:       0 positions (only sponsor reserve returned)");
  } else {
    refunds.forEach((payout, idx) => {
      lines.push(
        `  Output ${idx + 1} (contrib):  ${formatAda(payout.lovelace)} -> ${payout.refundTo}`,
      );
    });
  }

  return lines.join("\n");
}

export type TxSummaryDetail = {
  title?: string;
  units?: number;
  contributionCost?: bigint;
  resultingUnits?: number;
  evidence?: string;
  earlyRefund?: boolean;
  callerNote?: string;
};

const ACTION_TITLES: Record<CampaignTxSummary["action"], string> = {
  publishScript: "Publish campaign reference script",
  create: "Create campaign",
  contribute: "Contribute to campaign",
  pay: "Pay milestone",
  refund: "Refund and close campaign",
};

const ROLE_LABELS: Record<CampaignTxSummary["recipients"][number]["role"], string> = {
  referenceScript: "reference script",
  campaign: "campaign output",
  sponsor: "sponsor reserve",
  developer: "developer payment",
  protocolFee: "protocol fee",
  contributor: "contributor refund",
};

/** Format a plain-English transaction summary shown before confirmation. */
export function formatTxSummary(
  summary: CampaignTxSummary,
  detail: TxSummaryDetail = {},
): string {
  const heading =
    summary.action === "refund" && detail.earlyRefund
      ? "Early refund and close campaign (approver quorum)"
      : ACTION_TITLES[summary.action];

  const lines: string[] = [`Transaction summary: ${heading}`];
  if (summary.campaignId !== undefined) {
    lines.push(`  Campaign ID:      ${summary.campaignId}`);
  }
  if (detail.title !== undefined) {
    lines.push(`  Title:            ${detail.title}`);
  }
  if (detail.units !== undefined) {
    lines.push(
      `  Contribution:     ${detail.units} unit(s)` +
        (detail.contributionCost !== undefined
          ? ` (${formatAda(detail.contributionCost)})`
          : ""),
    );
  }
  if (detail.resultingUnits !== undefined) {
    lines.push(`  Your total units: ${detail.resultingUnits}`);
  }
  if (detail.evidence !== undefined) {
    lines.push(`  Evidence:         "${detail.evidence}"`);
  }

  lines.push("  Outputs:");
  summary.recipients.forEach((r, idx) => {
    lines.push(
      `    Output ${idx} (${ROLE_LABELS[r.role]}): ${formatAda(r.lovelace)} -> ${r.address}`,
    );
  });

  lines.push(`  Network fee:      ${formatAda(summary.fee)}`);
  if (detail.callerNote !== undefined) {
    lines.push(`  Note:             ${detail.callerNote}`);
  }
  lines.push(
    `  Required signers: ${summary.requiredSigners.length > 0 ? summary.requiredSigners.join(", ") : "none"}`,
  );
  if (summary.validFrom !== undefined) {
    lines.push(`  Valid from:       ${formatUtc(summary.validFrom)}`);
  }
  if (summary.validUntil !== undefined) {
    lines.push(`  Valid until:      ${formatUtc(summary.validUntil)}`);
  }
  lines.push(
    summary.closed
      ? "  Result:           Campaign closes (campaign token burned)."
      : summary.action === "publishScript"
        ? "  Result:           Reference script locked permanently at campaign address."
        : "  Result:           Campaign remains live on chain.",
  );

  return lines.join("\n");
}

/** Display only values obtained from the strict review of the frozen transaction. */
export function formatCosignInspection(
  info: Pick<StrictCosignReview, "action" | "txHash" | "milestone" | "evidence" | "networkFee" |
    "collateralAtRisk" | "locked" | "payouts" | "approvers" | "signed" | "missing" | "payer" | "validUntil">,
  options: { campaignId: string; network: string },
): string {
  const lines = [
    `Cosign verification: ${info.txHash}`,
    `  Campaign ID:      ${options.campaignId}`,
    `  Payload network:  ${options.network}`,
    `  Action:           ${info.action === "pay" ? "Pay milestone " + info.milestone : "Early refund"}`,
    "  Verification:     PASSED (raw CBOR, live UTxO, and spec checks verified)",
    `  Network fee:      ${formatAda(info.networkFee)}`,
    `  Collateral risk:  ${formatAda(info.collateralAtRisk)}`,
    `  Fee payer:        ${info.payer}`,
    `  Still locked:     ${formatAda(info.locked)}`,
    `  Valid until:      ${formatUtc(info.validUntil)}`,
  ];
  if (info.evidence) {
    const text = info.evidence.text === null ? "hex " + info.evidence.hex :
      JSON.stringify(info.evidence.text).replace(/[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g,
        c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
    lines.push(`  Evidence:         ${text}`);
    lines.push(`  Evidence bytes:   ${info.evidence.hex}`);
  }
  const labels = { developer: "Developer:      ", protocol: "Protocol fee:   ", sponsor: "Sponsor reserve:", refund: "Refund:         " };
  for (const payout of info.payouts) lines.push(`    ${labels[payout.role]} ${formatAda(payout.lovelace)} -> ${payout.address}`);
  if (info.action === "pay" && !info.payouts.some(p => p.role === "protocol")) lines.push("    Protocol fee:    0 ADA");
  lines.push(`  Signed approvers: ${info.approvers.filter(k => info.signed.includes(k)).join(", ") || "none"}`);
  lines.push(`  Missing approvers: ${info.missing.join(", ") || "none"}`);
  lines.push(`  Quorum:           ${info.missing.length === 0 ? "MET" : "NOT YET MET"}`);
  return lines.join("\n");
}

// ------------------------- Deploy artifacts & runner -------------------------

export type DeployOutputInfo = {
  network: Network;
  deployment: SettingsDeployment;
  settingsRef: SettingsRef;
  protocol: CampaignProtocol;
  referenceScript: ReferenceScriptLocation;
};

/** Generate copy-paste blocks for `off-chain/src/deployments.ts` and `README.md`. */
export function formatDeployOutputs(info: DeployOutputInfo): {
  tsBlock: string;
  readmeRows: string;
} {
  const tsBlock = [
    `  ${info.network}: {`,
    `    settings: {`,
    `      seedUtxo: {`,
    `        txHash: "${info.deployment.seedUtxo.txHash}",`,
    `        outputIndex: ${info.deployment.seedUtxo.outputIndex},`,
    `      },`,
    `      authKeyHash: "${info.deployment.authKeyHash}",`,
    `      applyDelay: ${info.deployment.applyDelay},`,
      ...(info.deployment.launchTxHash === undefined
        ? []
        : [`      launchTxHash: "${info.deployment.launchTxHash}",`]),
    `    },`,
    `    scriptHash: "${info.protocol.scriptHash}",`,
    `    referenceScript: {`,
    `      txHash: "${info.referenceScript.txHash}",`,
    `      outputIndex: ${info.referenceScript.outputIndex},`,
    `    },`,
    `  },`,
  ].join("\n");

  const settingsTx = info.deployment.launchTxHash === undefined
    ? "—"
    : `\`${info.deployment.launchTxHash}\``;
  const readmeRows = [
    "| Component | Origin | Script hash | Address | Policy ID | Deploy tx |",
    "|---|---|---|---|---|---|",
    `| \`settings_typed\` (Protocol Rules) | \`@contracts-library/meshjs\` v0.2.0 | \`${info.settingsRef.policyId}\` | \`${info.settingsRef.address}\` | \`${info.settingsRef.policyId}\` | ${settingsTx} |`,
    `| \`campaign\` (mint + spend) | Custom (\`on-chain/validators/campaign.ak\`) | \`${info.protocol.scriptHash}\` | \`${info.protocol.address}\` | \`${info.protocol.policyId}\` | \`${info.referenceScript.txHash}\` |`,
  ].join("\n");

  return { tsBlock, readmeRows };
}

export type DeploymentOutput =
  | { kind: "settings"; ref: SettingsRef }
  | { kind: "referenceScript"; protocol: CampaignProtocol };

export type DeployDeps = {
  network: Network;
  networkId: 0 | 1;
  requestedRules: Rules;
  applyDelay: number;
  existingDeployment: SettingsDeployment | null;
  existingReferenceHint?: ReferenceScriptLocation;
  findSettingsUtxo: (ref: SettingsRef) => Promise<UTxO | undefined>;
  launchSettings: (
    rules: Rules,
    applyDelay: number,
  ) => Promise<{ built: BuiltTx; deployment: SettingsDeployment; rules: Rules }>;
  saveDeployment: (deployment: SettingsDeployment) => void;
  resolveProtocol: (settings: SettingsRef) => CampaignProtocol;
  findReferenceScript: (
    protocol: CampaignProtocol,
    hint?: ReferenceScriptLocation,
  ) => Promise<UTxO | null>;
  buildPublishScript: (protocol: CampaignProtocol) => Promise<BuiltCampaignTx>;
  confirmAndSubmit: (
    output: DeploymentOutput,
    summaryText: string,
    built: BuiltTx,
    onPrepared: (txHash: string) => void,
  ) => Promise<string>;
  confirmOutput: (output: DeploymentOutput, txHash: string) => Promise<void>;
  log: (line: string) => void;
};

/** Promote the saved hash only after verifying that exact transaction. */
export async function reconcilePendingDeployment(
  deployment: SettingsDeployment,
  output: DeploymentOutput,
  confirmOutput: DeployDeps["confirmOutput"],
): Promise<SettingsDeployment> {
  const { pendingDeployment, ...confirmed } = deployment;
  if (pendingDeployment?.kind !== output.kind) {
    throw new Error("Pending deployment does not match the expected output.");
  }
  const { txHash } = pendingDeployment;
  await confirmOutput(output, txHash);
  return output.kind === "settings"
    ? { ...confirmed, launchTxHash: txHash }
    : { ...confirmed, referenceScript: { txHash, outputIndex: 0 } };
}

export type DeployResult = {
  deployment: SettingsDeployment;
  settingsRef: SettingsRef;
  settingsDeployTx: string | null;
  settingsReused: boolean;
  protocol: CampaignProtocol;
  referenceScript: ReferenceScriptLocation;
  referenceScriptReused: boolean;
  tsBlock: string;
  readmeRows: string;
};

/**
 * Deploy Settings and the parameterized `campaign` reference script.
 * Reuse the recorded Settings instance and any matching published script.
 */
export async function runDeploy(deps: DeployDeps): Promise<DeployResult> {
  const ruleErrors = validateRules(deps.requestedRules);
  if (ruleErrors.length > 0) {
    throw new Error(`Invalid protocol rules: ${ruleErrors.join(" ")}`);
  }

  let deployment: SettingsDeployment;
  let settingsRef: SettingsRef;
  const settingsReused = deps.existingDeployment !== null;

  if (deps.existingDeployment !== null) {
    deployment = deps.existingDeployment;
    settingsRef = settingsRefFor(deployment, deps.networkId);
    if (deployment.pendingDeployment?.kind === "settings") {
      deps.log(`Checking pending Settings launch ${deployment.pendingDeployment.txHash}.`);
      deployment = await reconcilePendingDeployment(
        deployment, { kind: "settings", ref: settingsRef }, deps.confirmOutput,
      );
      deps.saveDeployment(deployment);
    }
    const existingUtxo = await deps.findSettingsUtxo(settingsRef);
    if (existingUtxo === undefined) {
      throw new Error(
        `Recorded Settings UTxO not found at ${settingsRef.address}. Check the network and indexer before retrying.`,
      );
    }
    deps.log(
      `Settings already live at ${settingsRef.address} (${existingUtxo.input.txHash}#${existingUtxo.input.outputIndex}); reusing.`,
    );
    if (deployment.launchTxHash === undefined) {
      deps.log("Settings launch transaction is unrecorded. Verify the initial mint before filling the README table.");
    }
    if (existingUtxo.output.plutusData !== undefined) {
      try {
        const { state } = decodeSettings(existingUtxo.output.plutusData, deps.networkId);
        if (!rulesEqual(state.rules, deps.requestedRules)) {
          deps.log(
            `Note: existing on-chain Rules (${formatRules(state.rules)}) differ from requested flags. Use settings-propose/settings-apply to update them.`,
          );
        }
      } catch {
        // Existing UTxO already located; do not block reuse on display decode.
      }
    }
  } else {
    const launched = await deps.launchSettings(deps.requestedRules, deps.applyDelay);
    const ref = settingsRefFor(launched.deployment, deps.networkId);
    const summaryText = [
      "Transaction summary: Launch protocol Settings",
      `  Settings address: ${ref.address}`,
      `  Policy ID:        ${ref.policyId}`,
      `  Rules:            ${formatRules(launched.rules)}`,
      `  Apply delay:      ${launched.deployment.applyDelay} ms`,
      `  Auth key hash:    ${launched.deployment.authKeyHash}`,
      `  Network fee:      ${formatAda(launched.built.fee)}`,
    ].join("\n");
    const launchTxHash = await deps.confirmAndSubmit(
      { kind: "settings", ref },
      summaryText,
      launched.built,
      (txHash) => deps.saveDeployment({
        ...launched.deployment,
        pendingDeployment: { kind: "settings", txHash },
      }),
    );
    deployment = { ...launched.deployment, launchTxHash };
    settingsRef = ref;
    deps.saveDeployment(deployment);
  }

  const protocol = deps.resolveProtocol(settingsRef);
  let referenceScript: ReferenceScriptLocation;
  let referenceScriptReused = false;

  if (deployment.pendingDeployment?.kind === "referenceScript") {
    deps.log(`Checking pending reference publication ${deployment.pendingDeployment.txHash}.`);
    deployment = await reconcilePendingDeployment(
      deployment, { kind: "referenceScript", protocol }, deps.confirmOutput,
    );
    deps.saveDeployment(deployment);
  }
  const hint = deployment.referenceScript ?? deps.existingReferenceHint;
  const existingRef = await deps.findReferenceScript(protocol, hint);
  if (hint !== undefined && (
    existingRef?.input.txHash !== hint.txHash || existingRef.input.outputIndex !== hint.outputIndex
  )) {
    throw new Error(
      `Recorded reference script not found at ${hint.txHash}#${hint.outputIndex}. Check the network and indexer before retrying.`,
    );
  }
  if (existingRef !== null) {
    referenceScript = {
      txHash: existingRef.input.txHash,
      outputIndex: existingRef.input.outputIndex,
    };
    referenceScriptReused = true;
    deps.log(
      `Reference script already published at ${referenceScript.txHash}#${referenceScript.outputIndex}; reusing.`,
    );
  } else {
    const published = await deps.buildPublishScript(protocol);
    const summaryText = formatTxSummary(published.summary, {
      callerNote: "This output has no campaign token and stays permanently unspendable.",
    });
    const refTxHash = await deps.confirmAndSubmit(
      { kind: "referenceScript", protocol },
      summaryText,
      published.built,
      (txHash) => deps.saveDeployment({
        ...deployment,
        pendingDeployment: { kind: "referenceScript", txHash },
      }),
    );
    referenceScript = { txHash: refTxHash, outputIndex: 0 };
    deployment = { ...deployment, referenceScript };
    deps.saveDeployment(deployment);
  }

  const { tsBlock, readmeRows } = formatDeployOutputs({
    network: deps.network,
    deployment,
    settingsRef,
    protocol,
    referenceScript,
  });

  return {
    deployment,
    settingsRef,
    settingsDeployTx: deployment.launchTxHash ?? null,
    settingsReused,
    protocol,
    referenceScript,
    referenceScriptReused,
    tsBlock,
    readmeRows,
  };
}
