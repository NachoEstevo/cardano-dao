import {
  type BuiltTx,
  core,
  deserializeAddress,
  signedKeyHashes,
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
  type CosignInspection,
  type CosignNetwork,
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
  network: string;
  cbor: string;
};

export type ParsedTxPayload = {
  v: 1;
  network?: string;
  cbor: string;
};

const COSIGN_NETWORKS = new Set<string>(["preprod", "mainnet", "devnet"]);

function isCosignNetworkName(value: string): value is CosignNetwork {
  return COSIGN_NETWORKS.has(value);
}

/** Serialize a partial or signed transaction payload in the `{ v: 1, network, cbor }` format. */
export function serializeTxPayload(payload: TxExchangePayload): string {
  const cbor = payload.cbor.toLowerCase();
  if (isCosignNetworkName(payload.network)) {
    const encoded = encodeCosignEnvelope({
      v: 1,
      network: payload.network,
      cbor,
    });
    return `${JSON.stringify(JSON.parse(encoded), null, 2)}\n`;
  }
  return `${JSON.stringify({ v: 1, network: payload.network, cbor }, null, 2)}\n`;
}

/**
 * Parse a `{ v: 1, network, cbor }` exchange JSON file (or bare CBOR hex) and
 * verify that the CBOR decodes cleanly with `is_valid === true`. Uses
 * `decodeCosignEnvelope` for strict key and size validation on cosign networks.
 */
export function parseTxPayload(raw: string): ParsedTxPayload {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error("Transaction file is empty.");
  }

  let network: string | undefined;
  let cbor: string;

  if (trimmed.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(
        `Invalid JSON in transaction file: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Transaction file must be a JSON object with { v: 1, network, cbor }.");
    }
    const obj = parsed as Record<string, unknown>;
    if (obj.v !== 1) {
      throw new Error(`Unsupported transaction payload version: ${String(obj.v)} (expected 1).`);
    }
    if (typeof obj.network !== "string" || obj.network.trim().length === 0) {
      throw new Error('Transaction payload must include a non-empty "network" string.');
    }
    if (isCosignNetworkName(obj.network.trim())) {
      const env = decodeCosignEnvelope(trimmed);
      network = env.network;
      cbor = env.cbor;
    } else {
      if (typeof obj.cbor !== "string" || obj.cbor.trim().length === 0) {
        throw new Error('Transaction payload must include a non-empty "cbor" hex string.');
      }
      network = obj.network.trim();
      cbor = obj.cbor.trim().toLowerCase();
    }
  } else {
    cbor = trimmed.toLowerCase();
  }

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

// --------------------- Raw Partial-Tx Inspection -----------------------------

export type PartialTxInspection = {
  txHash: string;
  network?: string;
  isValid: true;
  fee: bigint;
  inputCount: number;
  outputs: { index: number; address: string; lovelace: bigint; extraAssetCount: number }[];
  mints: { unit: string; quantity: bigint }[];
  validFrom?: number;
  validUntil?: number;
  requiredSigners: string[];
  signedSigners: string[];
  missingSigners: string[];
  spendsMyWalletUtxo: boolean;
  myKeyIsRequired: boolean;
  myKeyAlreadySigned: boolean;
};

/** Inspect a loaded `BuiltTx` + raw CBOR before signing or submitting. */
export async function inspectPartialTx(args: {
  cbor: string;
  built: BuiltTx;
  network?: string;
  myKeyHash?: string;
}): Promise<PartialTxInspection> {
  const rawTx = core.Transaction.fromCbor(core.TxCBOR(args.cbor));
  if (!rawTx.isValid()) {
    throw new Error(
      "Transaction has is_valid = false (collateral-drain risk) and cannot be signed or submitted.",
    );
  }

  const verified = (await signedKeyHashes(args.cbor)).map((h) => h.toLowerCase());
  const verifiedSet = new Set(verified);
  const requiredSigners = [...args.built.signers.keyHashes].map((h) => h.toLowerCase());
  const missingSigners = args.built.missing.map((m) => m.keyHash.toLowerCase());
  const signedSigners = requiredSigners.filter((h) => verifiedSet.has(h));

  const outputs = args.built.outputs.map((out, index) => {
    const assetKeys = Object.keys(out.value).filter((k) => k !== "lovelace");
    return {
      index,
      address: out.address,
      lovelace: out.value.lovelace,
      extraAssetCount: assetKeys.length,
    };
  });

  const mintMap = rawTx.toCore().body.mint;
  const mints: { unit: string; quantity: bigint }[] = [];
  if (mintMap) {
    for (const [assetId, qty] of mintMap.entries()) {
      mints.push({ unit: String(assetId), quantity: qty });
    }
  }

  const myLower = args.myKeyHash?.toLowerCase();
  const allInputs = [...args.built.inputs, ...(args.built.collateral?.inputs ?? [])];
  const spendsMyWalletUtxo =
    myLower !== undefined &&
    allInputs.some((u) => {
      try {
        return deserializeAddress(u.address).pubKeyHash.toLowerCase() === myLower;
      } catch {
        return false;
      }
    });

  return {
    txHash: args.built.txHash,
    network: args.network,
    isValid: true,
    fee: args.built.fee,
    inputCount: args.built.inputs.length,
    outputs,
    mints,
    validFrom: args.built.validity?.from,
    validUntil: args.built.validity?.until,
    requiredSigners,
    signedSigners,
    missingSigners,
    spendsMyWalletUtxo,
    myKeyIsRequired: myLower !== undefined && requiredSigners.includes(myLower),
    myKeyAlreadySigned: myLower !== undefined && verifiedSet.has(myLower),
  };
}

/** Format a partial/signed tx inspection in plain English before signing or submitting. */
export function formatPartialTxInspection(info: PartialTxInspection): string {
  const lines: string[] = [
    `Transaction inspection: ${info.txHash}`,
    ...(info.network !== undefined ? [`  Payload network:  ${info.network}`] : []),
    `  is_valid flag:    true (safe)`,
    `  Inputs:           ${info.inputCount}`,
    `  Network fee:      ${formatAda(info.fee)}`,
    "  Outputs:",
  ];
  for (const out of info.outputs) {
    const extra =
      out.extraAssetCount > 0 ? ` + ${out.extraAssetCount} native asset(s)` : "";
    lines.push(
      `    Output ${out.index}: ${formatAda(out.lovelace)}${extra} -> ${out.address}`,
    );
  }
  if (info.mints.length > 0) {
    lines.push("  Mints / burns:");
    for (const m of info.mints) {
      lines.push(`    ${m.quantity > 0n ? "+" : ""}${m.quantity.toString()} ${m.unit}`);
    }
  }
  if (info.validFrom !== undefined) {
    lines.push(`  Valid from:       ${formatUtc(info.validFrom)}`);
  }
  if (info.validUntil !== undefined) {
    lines.push(`  Valid until:      ${formatUtc(info.validUntil)}`);
  }
  lines.push(
    `  Signed (${info.signedSigners.length}/${info.requiredSigners.length}): ${info.signedSigners.length > 0 ? info.signedSigners.join(", ") : "none"}`,
  );
  lines.push(
    `  Missing (${info.missingSigners.length}):       ${info.missingSigners.length > 0 ? info.missingSigners.join(", ") : "none (ready to submit)"}`,
  );
  if (info.spendsMyWalletUtxo) {
    lines.push("  Warning:          This transaction spends an input or collateral from your wallet.");
  }
  return lines.join("\n");
}

/** Format an independent raw-CBOR `inspectCosignTx` report in plain English. */
export function formatCosignInspection(
  info: CosignInspection,
  options: { campaignId?: string; title?: string; network?: string } = {},
): string {
  const actionLabel =
    info.action === "pay"
      ? `Pay milestone ${info.milestoneIndex !== null ? info.milestoneIndex + 1 : "?"}`
      : info.action === "early-refund"
        ? "Early refund and close campaign"
        : "Unknown action";

  const lines: string[] = [
    `Cosign verification: ${info.txHash ?? "unknown"}`,
    ...(options.campaignId !== undefined ? [`  Campaign ID:      ${options.campaignId}`] : []),
    ...(options.title !== undefined ? [`  Title:            ${options.title}`] : []),
    ...(options.network !== undefined ? [`  Payload network:  ${options.network}`] : []),
    `  Action:           ${actionLabel}`,
    ...(info.evidence !== null ? [`  Evidence:         "${info.evidence}"`] : []),
    `  Verification:     ${info.ok ? "PASSED (raw CBOR, live UTxO, and spec checks verified)" : `FAILED (${info.issues.length} issue(s))`}`,
    ...(info.fee !== null ? [`  Network fee:      ${formatAda(info.fee)}`] : []),
    `  Closes campaign:  ${info.closesCampaign ? "yes (campaign token burned)" : "no (campaign continues)"}`,
  ];

  lines.push("  Verified payouts:");
  let hasPayout = false;
  if (info.payouts.sponsorReserve !== null) {
    lines.push(
      `    Sponsor reserve: ${formatAda(info.payouts.sponsorReserve.lovelace)} -> ${info.payouts.sponsorReserve.address}`,
    );
    hasPayout = true;
  }
  if (info.payouts.developer !== null) {
    lines.push(
      `    Developer:       ${formatAda(info.payouts.developer.lovelace)} -> ${info.payouts.developer.address}`,
    );
    hasPayout = true;
  }
  if (info.payouts.protocolFee !== null) {
    lines.push(
      `    Protocol fee:    ${formatAda(info.payouts.protocolFee.lovelace)} -> ${info.payouts.protocolFee.address}`,
    );
    hasPayout = true;
  }
  info.payouts.refunds.forEach((r, idx) => {
    lines.push(
      `    Refund #${idx + 1}:       ${formatAda(r.lovelace)} -> ${r.address}`,
    );
    hasPayout = true;
  });
  if (!hasPayout) {
    lines.push("    (none decoded)");
  }

  if (info.validFrom !== null) {
    lines.push(`  Valid from:       ${formatUtc(info.validFrom)}`);
  }
  if (info.validUntil !== null) {
    lines.push(`  Valid until:      ${formatUtc(info.validUntil)}`);
  }
  lines.push(
    `  Signed approvers (${info.signedApprovers.length}/${info.requiredApprovers.length}): ${info.signedApprovers.length > 0 ? info.signedApprovers.join(", ") : "none"}`,
  );
  lines.push(
    `  Missing approvers (${info.missingApprovers.length}):      ${info.missingApprovers.length > 0 ? info.missingApprovers.join(", ") : "none"}`,
  );
  lines.push(`  Quorum:           ${info.quorumMet ? "MET" : "NOT YET MET"}`);
  if (info.spendsApproverInputs) {
    lines.push(
      "  Warning:          This transaction spends an input or collateral belonging to your wallet.",
    );
  }
  if (info.issues.length > 0) {
    lines.push("  Issues:");
    for (const issue of info.issues) {
      lines.push(`    - ${issue}`);
    }
  }
  return lines.join("\n");
}

// ------------------------- Deploy artifacts & runner -------------------------

export type DeployOutputInfo = {
  network: Network;
  deployment: SettingsDeployment;
  settingsRef: SettingsRef;
  settingsDeployTx: string;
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
    `    },`,
    `    scriptHash: "${info.protocol.scriptHash}",`,
    `    referenceScript: {`,
    `      txHash: "${info.referenceScript.txHash}",`,
    `      outputIndex: ${info.referenceScript.outputIndex},`,
    `    },`,
    `  },`,
  ].join("\n");

  const readmeRows = [
    "| Component | Origin | Script hash | Address | Policy ID | Deploy tx |",
    "|---|---|---|---|---|---|",
    `| \`settings_typed\` (Protocol Rules) | \`@contracts-library/meshjs\` v0.2.0 | \`${info.settingsRef.policyId}\` | \`${info.settingsRef.address}\` | \`${info.settingsRef.policyId}\` | \`${info.settingsDeployTx}\` |`,
    `| \`campaign\` (mint + spend) | Custom (\`on-chain/validators/campaign.ak\`) | \`${info.protocol.scriptHash}\` | \`${info.protocol.address}\` | \`${info.protocol.policyId}\` | \`${info.referenceScript.txHash}\` |`,
  ].join("\n");

  return { tsBlock, readmeRows };
}

export type DeployDeps = {
  network: Network;
  networkId: 0 | 1;
  walletAddress: string;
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
    step: "settings" | "referenceScript",
    summaryText: string,
    built: BuiltTx,
    waitAddress: string,
  ) => Promise<string>;
  log: (line: string) => void;
};

export type DeployResult = {
  deployment: SettingsDeployment;
  settingsRef: SettingsRef;
  settingsDeployTx: string;
  settingsReused: boolean;
  protocol: CampaignProtocol;
  referenceScript: ReferenceScriptLocation;
  referenceScriptReused: boolean;
  tsBlock: string;
  readmeRows: string;
};

/**
 * Idempotently deploy Settings and the parameterized `campaign` reference
 * script. Safe to re-run after partial failure: never duplicates Settings or
 * the reference script once present on chain.
 */
export async function runDeploy(deps: DeployDeps): Promise<DeployResult> {
  const ruleErrors = validateRules(deps.requestedRules);
  if (ruleErrors.length > 0) {
    throw new Error(`Invalid protocol rules: ${ruleErrors.join(" ")}`);
  }

  let deployment: SettingsDeployment | null = null;
  let settingsRef: SettingsRef | null = null;
  let settingsDeployTx = "";
  let settingsReused = false;

  if (deps.existingDeployment !== null) {
    const candidateRef = settingsRefFor(deps.existingDeployment, deps.networkId);
    const existingUtxo = await deps.findSettingsUtxo(candidateRef);
    if (existingUtxo !== undefined) {
      deployment = deps.existingDeployment;
      settingsRef = candidateRef;
      settingsDeployTx = existingUtxo.input.txHash;
      settingsReused = true;
      deps.log(
        `Settings already live at ${candidateRef.address} (${existingUtxo.input.txHash}#${existingUtxo.input.outputIndex}); reusing.`,
      );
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
    }
  }

  if (deployment === null || settingsRef === null) {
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
    settingsDeployTx = await deps.confirmAndSubmit(
      "settings",
      summaryText,
      launched.built,
      deps.walletAddress,
    );
    deployment = launched.deployment;
    settingsRef = ref;
    deps.saveDeployment(deployment);
  }

  const protocol = deps.resolveProtocol(settingsRef);
  let referenceScript: ReferenceScriptLocation;
  let referenceScriptReused = false;

  const existingRef = await deps.findReferenceScript(protocol, deps.existingReferenceHint);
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
      "referenceScript",
      summaryText,
      published.built,
      protocol.address,
    );
    referenceScript = { txHash: refTxHash, outputIndex: 0 };
  }

  const { tsBlock, readmeRows } = formatDeployOutputs({
    network: deps.network,
    deployment,
    settingsRef,
    settingsDeployTx,
    protocol,
    referenceScript,
  });

  return {
    deployment,
    settingsRef,
    settingsDeployTx,
    settingsReused,
    protocol,
    referenceScript,
    referenceScriptReused,
    tsBlock,
    readmeRows,
  };
}
