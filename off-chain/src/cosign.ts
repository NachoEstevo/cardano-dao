import {
  core,
  DEFAULT_V3_COST_MODEL_LIST,
  networkConfig,
  type NetworkConfig,
  type SlotConfig,
  slotToBeginUnixTime,
  type UTxO,
} from "@meshsdk/core";

import {
  applyPayment,
  type Campaign,
  campaignBalance,
  decodeCampaignDatum,
  nextMilestone,
  refundAmounts,
  refundDueAt,
  unitsLeft,
} from "./campaign.js";
import {
  bytes,
  fields,
  parseAddress,
  parseDatum,
  requireHash28,
  sameAddress,
  utf8Text,
  utf8ToHex,
} from "./datum.js";

// Independent raw-CBOR cosign verification, exchange codec, and body-preserving
// witness merging for multi-approver campaign Pay and early Refund transactions.
// No Node-only APIs are used so the module runs identically in browser and Node.

/** Supported version of the JSON cosign exchange envelope. */
export const COSIGN_ENVELOPE_VERSION = 1 as const;

/** Maximum Cardano transaction size in bytes (Preprod and Mainnet protocol limit). */
export const MAX_COSIGN_TX_BYTES = 16_384;

/** Maximum length of a `#cosign=<base64url>` URL fragment in characters. */
export const MAX_COSIGN_FRAGMENT_CHARS = 8_192;

/** Default cosign validity window on Preprod (6 hours, well below the slot horizon). */
export const COSIGN_TTL_MS = 6 * 60 * 60 * 1000;

/** Networks supported by the cosign exchange envelope. */
export type CosignNetwork = "preprod" | "preview" | "mainnet" | "devnet";

/** Minimal exchange envelope carrying only the authoritative transaction CBOR. */
export type CosignEnvelope = {
  v: typeof COSIGN_ENVELOPE_VERSION;
  network: CosignNetwork;
  cbor: string;
};

/** Campaign actions that require multi-approver cosigning. */
export type CosignAction = "pay" | "early-refund";

/** Single verified ADA payout extracted from a transaction output. */
export type CosignPayout = {
  address: string;
  lovelace: bigint;
};

/** Breakdown of spec-mandated payouts decoded from a cosigned transaction. */
export type CosignPayouts = {
  developer: CosignPayout | null;
  protocolFee: CosignPayout | null;
  sponsorReserve: CosignPayout | null;
  refunds: CosignPayout[];
};

/** Inputs required to independently inspect an untrusted cosign transaction CBOR. */
export type InspectCosignTxInput = {
  /** Raw transaction CBOR hex received for cosigning. */
  cbor: string;
  /** Expected campaign script bech32 address (no stake credential). */
  campaignAddress: string;
  /** Expected 28-byte campaign policy ID (matches campaignAddress script hash). */
  policyId: string;
  /** Expected hex asset name of the campaign token. */
  tokenName: string;
  /** Current live campaign UTxO fetched independently from chain. */
  liveCampaignUtxo: UTxO;
  /** Target network (`"preprod"`, `"mainnet"`, `"devnet"`, or Mesh `NetworkConfig`). */
  network: CosignNetwork | NetworkConfig;
  /** Slot clock config (required for `"devnet"`, optional override otherwise). */
  slotConfig?: SlotConfig;
  /** Current POSIX time in milliseconds used to check expiry and validity start. */
  now: number;
  /** Resolved UTxOs for all non-campaign inputs and collateral inputs. */
  knownUtxos?: readonly UTxO[];
  /** Optional 28-byte payment key hash of the inspecting approver. */
  approverKeyHash?: string;
  /** Optional additional 28-byte payment key hashes belonging to the inspecting approver's wallet (e.g. HD accounts). */
  approverPaymentKeyHashes?: readonly string[];
  /** Optional wallet outpoints belonging to the inspecting approver (including collateral UTxOs). */
  approverWalletInputs?: readonly { txHash: string; outputIndex: number }[];
  /** Optional maximum acceptable transaction fee in lovelace. */
  maxFee?: bigint;
  /** Optional maximum acceptable collateral at risk in lovelace. */
  maxCollateral?: bigint;
  /** Optional Plutus V3 cost model parameters used to verify body field 11 (`script_data_hash`). */
  v3CostModel?: readonly number[];
  /**
   * Whether inputs or collateral belonging to the inspecting approver are expected
   * because the inspecting approver is also the fee payer. Defaults to `false`.
   */
  allowApproverAsPayer?: boolean;
};

/** Complete, human-auditable report produced by `inspectCosignTx`. */
export type CosignInspection = {
  ok: boolean;
  issues: string[];
  action: CosignAction | null;
  txHash: string | null;
  fee: bigint | null;
  validFrom: number | null;
  validUntil: number | null;
  closesCampaign: boolean;
  milestoneIndex: number | null;
  evidence: string | null;
  evidenceHex?: string | null;
  payouts: CosignPayouts;
  requiredApprovers: string[];
  signedApprovers: string[];
  missingApprovers: string[];
  verifiedSigners: string[];
  /**
   * True when every required approver listed in the transaction has a verified
   * signature and their count meets or exceeds the campaign quorum.
   */
  quorumMet: boolean;
  /** True when any non-campaign input or collateral belongs to `approverKeyHash`. */
  spendsApproverInputs: boolean;
};

/** Options controlling witness filtering during `mergeCosignWitness` and `combineCosignTransactions`. */
export type MergeCosignOptions = {
  /**
   * Allowed 28-byte verification key hashes. When provided (or derived from
   * `knownUtxos`), valid witnesses outside this set follow `unexpectedWitness`.
   */
  allowedKeyHashes?: readonly string[];
  /**
   * Resolved UTxOs for spent inputs and collateral. When `allowedKeyHashes` is
   * omitted, allowed signers are derived from `required_signers` plus key-owned
   * input and collateral payment keys.
   */
  knownUtxos?: readonly UTxO[];
  /**
   * How to handle cryptographically valid witnesses outside the allowed set:
   * `"strip"` (default) removes them so fee coverage is never broken;
   * `"reject"` throws an error.
   */
  unexpectedWitness?: "strip" | "reject";
};

const HEX_RE = /^[0-9a-f]+$/i;
const HASH32_RE = /^[0-9a-f]{64}$/i;
const VALID_NETWORKS = new Set<string>(["preprod", "preview", "mainnet", "devnet"]);
const FRAGMENT_PREFIX = "cosign=";
const MAX_ENVELOPE_CHARS = MAX_COSIGN_TX_BYTES * 2 + 256;

const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const BASE64URL_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64URL_ALPHABET.length; i++) {
    table[BASE64URL_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

function hexToBytes(hex: string, label: string, maxBytes = MAX_COSIGN_TX_BYTES): Uint8Array {
  if (typeof hex !== "string" || hex.length === 0 || hex.length % 2 !== 0 || !HEX_RE.test(hex)) {
    throw new Error(`Invalid ${label}: expected non-empty even-length hex`);
  }
  const byteLength = hex.length / 2;
  if (byteLength > maxBytes) {
    throw new Error(`Invalid ${label}: ${byteLength} bytes exceeds maximum of ${maxBytes} bytes`);
  }
  const out = new Uint8Array(byteLength);
  for (let i = 0; i < byteLength; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, "0");
  }
  return out;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function encodeBase64Url(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out +=
      BASE64URL_ALPHABET[(n >>> 18) & 63]! +
      BASE64URL_ALPHABET[(n >>> 12) & 63]! +
      BASE64URL_ALPHABET[(n >>> 6) & 63]! +
      BASE64URL_ALPHABET[n & 63]!;
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const n = bytes[i]!;
    out += BASE64URL_ALPHABET[n >>> 2]! + BASE64URL_ALPHABET[(n & 3) << 4]!;
  } else if (rem === 2) {
    const n = (bytes[i]! << 8) | bytes[i + 1]!;
    out +=
      BASE64URL_ALPHABET[n >>> 10]! +
      BASE64URL_ALPHABET[(n >>> 4) & 63]! +
      BASE64URL_ALPHABET[(n & 15) << 2]!;
  }
  return out;
}

function decodeBase64Url(encoded: string): Uint8Array {
  const len = encoded.length;
  if (len === 0 || len % 4 === 1) {
    throw new Error("Malformed base64url payload");
  }
  const groups = Math.floor(len / 4);
  const rem = len % 4;
  const outLen = groups * 3 + (rem === 2 ? 1 : rem === 3 ? 2 : 0);
  const out = new Uint8Array(outLen);

  const read = (index: number): number => {
    const code = encoded.charCodeAt(index);
    const val = code < 128 ? BASE64URL_LOOKUP[code]! : -1;
    if (val === -1) {
      throw new Error("Malformed base64url payload: unexpected character");
    }
    return val;
  };

  let inPos = 0;
  let outPos = 0;
  for (let g = 0; g < groups; g++) {
    const a = read(inPos++);
    const b = read(inPos++);
    const c = read(inPos++);
    const d = read(inPos++);
    out[outPos++] = (a << 2) | (b >>> 4);
    out[outPos++] = ((b & 15) << 4) | (c >>> 2);
    out[outPos++] = ((c & 3) << 6) | d;
  }

  if (rem === 2) {
    const a = read(inPos++);
    const b = read(inPos++);
    if ((b & 15) !== 0) {
      throw new Error("Malformed base64url payload: non-canonical trailing bits");
    }
    out[outPos++] = (a << 2) | (b >>> 4);
  } else if (rem === 3) {
    const a = read(inPos++);
    const b = read(inPos++);
    const c = read(inPos++);
    if ((c & 3) !== 0) {
      throw new Error("Malformed base64url payload: non-canonical trailing bits");
    }
    out[outPos++] = (a << 2) | (b >>> 4);
    out[outPos++] = ((b & 15) << 4) | (c >>> 2);
  }

  return out;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isCosignNetwork(value: unknown): value is CosignNetwork {
  return typeof value === "string" && VALID_NETWORKS.has(value);
}

function validateCborHex(cbor: string, label = "cbor"): string {
  hexToBytes(cbor, label, MAX_COSIGN_TX_BYTES);
  return cbor.toLowerCase();
}

/**
 * Serialize a minimal cosign exchange envelope `{ v: 1, network, cbor }` to JSON.
 * Validates version, network, hex encoding, and maximum transaction size.
 */
export function encodeCosignEnvelope(envelope: CosignEnvelope): string {
  if (envelope === null || typeof envelope !== "object") {
    throw new Error("Invalid cosign envelope: expected an object");
  }
  if (envelope.v !== COSIGN_ENVELOPE_VERSION) {
    throw new Error(`Unsupported cosign envelope version: ${String(envelope.v)}`);
  }
  if (!isCosignNetwork(envelope.network)) {
    throw new Error(`Invalid cosign network: ${String(envelope.network)}`);
  }
  const cbor = validateCborHex(envelope.cbor, "envelope.cbor");
  return JSON.stringify({
    v: COSIGN_ENVELOPE_VERSION,
    network: envelope.network,
    cbor,
  });
}

/**
 * Parse and strictly validate a JSON cosign exchange envelope. Rejects unknown
 * extra fields, unsupported versions, unknown networks, malformed hex, and
 * payloads exceeding the maximum Cardano transaction size.
 */
export function decodeCosignEnvelope(raw: string): CosignEnvelope {
  if (typeof raw !== "string" || raw.length === 0) {
    throw new Error("Invalid cosign envelope: expected a non-empty JSON string");
  }
  if (raw.length > MAX_ENVELOPE_CHARS) {
    throw new Error(
      `Invalid cosign envelope: payload exceeds maximum length of ${MAX_ENVELOPE_CHARS} characters`,
    );
  }

  assertNoDuplicateTopLevelJsonKeys(raw);

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error("Invalid cosign envelope: malformed JSON", { cause: error });
  }

  if (!isPlainObject(parsed)) {
    throw new Error("Invalid cosign envelope: expected a JSON object");
  }

  const record = parsed;
  const keys = Object.keys(record);
  if (keys.length !== 3 || !("v" in record) || !("network" in record) || !("cbor" in record)) {
    throw new Error("Invalid cosign envelope: expected exact keys v, network, and cbor");
  }
  if (record.v !== COSIGN_ENVELOPE_VERSION) {
    throw new Error(`Unsupported cosign envelope version: ${String(record.v)}`);
  }
  if (!isCosignNetwork(record.network)) {
    throw new Error(`Invalid cosign network: ${String(record.network)}`);
  }
  if (typeof record.cbor !== "string") {
    throw new Error("Invalid cosign envelope: cbor must be a hex string");
  }

  return {
    v: COSIGN_ENVELOPE_VERSION,
    network: record.network,
    cbor: validateCborHex(record.cbor, "envelope.cbor"),
  };
}

/**
 * Encode raw transaction CBOR hex into a compact URL fragment `#cosign=<base64url>`
 * using browser-safe `Uint8Array` base64url encoding.
 */
export function encodeCosignFragment(
  cbor: string,
  options: { maxChars?: number } = {},
): string {
  const maxChars = options.maxChars ?? MAX_COSIGN_FRAGMENT_CHARS;
  if (!Number.isSafeInteger(maxChars) || maxChars < FRAGMENT_PREFIX.length + 2) {
    throw new Error("Invalid maxChars option for cosign fragment");
  }
  const bytes = hexToBytes(cbor, "cbor", MAX_COSIGN_TX_BYTES);
  const fragment = `#${FRAGMENT_PREFIX}${encodeBase64Url(bytes)}`;
  if (fragment.length > maxChars) {
    throw new Error(
      `Cosign URL fragment is ${fragment.length} characters, exceeding limit of ${maxChars}; share as JSON instead`,
    );
  }
  return fragment;
}

/**
 * Decode a `#cosign=<base64url>` URL fragment (with or without leading `#`) back
 * to lowercase transaction CBOR hex. Enforces character and decoded-byte guards.
 */
export function decodeCosignFragment(
  fragment: string,
  options: { maxChars?: number } = {},
): string {
  const maxChars = options.maxChars ?? MAX_COSIGN_FRAGMENT_CHARS;
  if (!Number.isSafeInteger(maxChars) || maxChars < FRAGMENT_PREFIX.length + 2) {
    throw new Error("Invalid maxChars option for cosign fragment");
  }
  if (typeof fragment !== "string" || fragment.length === 0) {
    throw new Error("Invalid cosign fragment: expected a non-empty string");
  }
  if (fragment.length > maxChars) {
    throw new Error(
      `Invalid cosign fragment: ${fragment.length} characters exceeds limit of ${maxChars}`,
    );
  }

  const stripped = fragment.startsWith("#") ? fragment.slice(1) : fragment;
  if (!stripped.startsWith(FRAGMENT_PREFIX)) {
    throw new Error("Invalid cosign fragment: expected #cosign=<base64url>");
  }
  const payload = stripped.slice(FRAGMENT_PREFIX.length);
  const bytes = decodeBase64Url(payload);
  if (bytes.length === 0 || bytes.length > MAX_COSIGN_TX_BYTES) {
    throw new Error(
      `Invalid cosign fragment: decoded payload (${bytes.length} bytes) exceeds maximum transaction size`,
    );
  }
  return bytesToHex(bytes);
}

// ---------------------------------------------------------------------------
// Internal raw-CBOR transaction and witness helpers
// ---------------------------------------------------------------------------

type ResolvedNetwork = {
  networkId: 0 | 1;
  slotConfig: SlotConfig;
};

function resolveNetwork(
  network: CosignNetwork | NetworkConfig,
  slotConfigOverride?: SlotConfig,
): ResolvedNetwork {
  if (typeof network === "string") {
    if (network === "preprod" || network === "mainnet") {
      const cfg = networkConfig(network);
      return {
        networkId: cfg.networkId,
        slotConfig: slotConfigOverride ?? cfg.slotConfig,
      };
    }
    if (network === "devnet") {
      if (!slotConfigOverride) {
        throw new Error('slotConfig is required when network is "devnet"');
      }
      return { networkId: 0, slotConfig: slotConfigOverride };
    }
    throw new Error(`Unsupported network: ${String(network)}`);
  }
  return {
    networkId: network.networkId,
    slotConfig: slotConfigOverride ?? network.slotConfig,
  };
}

function outRefKey(txHash: string, outputIndex: number): string {
  return `${txHash.toLowerCase()}#${outputIndex}`;
}

const ALLOWED_CONWAY_BODY_KEYS = new Set<number>([
  0, 1, 2, 3, 8, 9, 11, 13, 14, 15, 16, 17, 18,
]);
const ALLOWED_CONWAY_WITNESS_KEYS = new Set<number>([0, 5, 7]);

function assertNoDuplicateTopLevelJsonKeys(raw: string): void {
  let i = 0;
  const n = raw.length;
  const skipWs = () => {
    while (i < n && (raw[i] === " " || raw[i] === "\t" || raw[i] === "\n" || raw[i] === "\r")) {
      i++;
    }
  };
  const readJsonString = (): string => {
    const start = i;
    i++; // opening quote
    while (i < n) {
      const ch = raw[i]!;
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i++;
        return JSON.parse(raw.slice(start, i)) as string;
      }
      i++;
    }
    throw new Error("Invalid cosign envelope: unterminated JSON string");
  };

  skipWs();
  if (raw[i] !== "{") return;
  i++;
  const seen = new Set<string>();
  let depth = 1;
  let expectKey = true;

  while (i < n && depth > 0) {
    skipWs();
    if (i >= n) break;
    const ch = raw[i]!;
    if (depth === 1 && expectKey) {
      if (ch === "}") {
        depth = 0;
        i++;
        break;
      }
      if (ch !== '"') return; // let JSON.parse report syntax error
      const key = readJsonString();
      if (seen.has(key)) {
        throw new Error(`Invalid cosign envelope: duplicate JSON key "${key}"`);
      }
      seen.add(key);
      skipWs();
      if (raw[i] !== ":") return;
      i++;
      expectKey = false;
      continue;
    }
    if (ch === '"') {
      readJsonString();
    } else if (ch === "{" || ch === "[") {
      depth++;
      i++;
    } else if (ch === "}" || ch === "]") {
      depth--;
      i++;
    } else if (ch === "," && depth === 1) {
      expectKey = true;
      i++;
    } else {
      i++;
    }
  }
}

function readCborMapUniqueKeys(hex: string, label: string): Map<number, core.HexBlob> {
  const reader = new core.CborReader(core.HexBlob(hex));
  const found = new Map<number, core.HexBlob>();
  reader.readStartMap();
  while (reader.peekState() !== core.Serialization.CborReaderState.EndMap) {
    const rawKey = reader.readUInt();
    if (rawKey > 255n) {
      throw new Error(`${label} CBOR map contains out-of-range key ${rawKey.toString()}`);
    }
    const key = Number(rawKey);
    if (found.has(key)) {
      throw new Error(`${label} CBOR map repeats key ${key}`);
    }
    found.set(key, core.HexBlob.fromBytes(reader.readEncodedValue()));
  }
  reader.readEndMap();
  if (reader.getBytesRemaining() !== 0) {
    throw new Error(`${label} CBOR contains trailing bytes`);
  }
  return found;
}

function hasDuplicateWitnessMapKeys(items: core.TransactionItems): boolean {
  return new Set(items.entries.map((entry) => entry.key)).size !== items.entries.length;
}

function assertCleanWitnessSetCborMap(hex: string): void {
  readCborMapUniqueKeys(hex, "Witness set");
}

type DecodedRawTx = {
  cbor: string;
  items: core.TransactionItems;
  bodyBytes: Uint8Array;
  bodyMap: Map<number, core.HexBlob>;
  witnessMap: Map<number, core.HexBlob>;
  flagHex: string;
  auxHex: string;
  txHash: string;
  tx: core.Transaction;
};

function decodeRawTx(cbor: string): DecodedRawTx {
  const normalized = validateCborHex(cbor, "transaction CBOR");
  const items = core.readTransactionItems(normalized);
  if (items.top.items.length !== 4) {
    throw new Error(
      `Expected a 4-item Conway transaction CBOR array, found ${items.top.items.length} items.`,
    );
  }
  if (hasDuplicateWitnessMapKeys(items)) {
    throw new Error("Witness set contains duplicate CBOR map keys.");
  }
  const bodyBytes = items.top.items[0]!;
  const witnessBytes = items.top.items[1]!;
  const flagHex = bytesToHex(items.top.items[2]!);
  const auxHex = bytesToHex(items.top.items[3]!);
  if (flagHex !== "f5" && flagHex !== "f4") {
    throw new Error(`Invalid transaction is_valid CBOR flag: ${flagHex}`);
  }
  // Validate unique CBOR map keys on both body and witness set before Mesh projection.
  const bodyMap = readCborMapUniqueKeys(bytesToHex(bodyBytes), "Transaction body");
  const witnessMap = readCborMapUniqueKeys(bytesToHex(witnessBytes), "Witness set");

  // Compute txHash from the untouched raw body CBOR bytes so non-canonical maps
  // never have their hash silently altered by re-serialization.
  const txHash = core.blake2b
    .hash(core.HexBlob(bytesToHex(bodyBytes)), 32)
    .toString()
    .toLowerCase();
  const tx = core.Transaction.fromCbor(core.TxCBOR(normalized));
  return {
    cbor: normalized,
    items,
    bodyBytes,
    bodyMap,
    witnessMap,
    flagHex,
    auxHex,
    txHash,
    tx,
  };
}

type VerifiedWitness = {
  keyHash: string;
  witness: core.VkeyWitness;
  valid: boolean;
};

async function verifyVkeyWitnesses(
  vkeys: readonly core.VkeyWitness[],
  txHash: string,
): Promise<VerifiedWitness[]> {
  await core.Crypto.ready();
  const message = core.HexBlob(txHash);
  return vkeys.map((witness) => {
    try {
      const pubKey = core.Ed25519PublicKey.fromHex(witness.vkey());
      const keyHash = pubKey.hash().hex().toLowerCase();
      const sig = core.Ed25519Signature.fromHex(witness.signature());
      const valid = pubKey.verify(sig, message);
      return { keyHash, witness, valid };
    } catch {
      return { keyHash: "", witness, valid: false };
    }
  });
}

function parseNonNegativeBigint(value: string, label: string): bigint {
  if (!/^\d+$/.test(value)) {
    throw new Error(`Invalid ${label}: expected non-negative integer string`);
  }
  return BigInt(value);
}

function campaignsEqual(a: Campaign, b: Campaign): boolean {
  const ta = a.terms;
  const tb = b.terms;
  const aTitleHex = (ta.titleHex ?? utf8ToHex(ta.title)).toLowerCase();
  const bTitleHex = (tb.titleHex ?? utf8ToHex(tb.title)).toLowerCase();
  const aBriefHex = (ta.briefHex ?? utf8ToHex(ta.brief)).toLowerCase();
  const bBriefHex = (tb.briefHex ?? utf8ToHex(tb.brief)).toLowerCase();
  if (
    aTitleHex !== bTitleHex ||
    aBriefHex !== bBriefHex ||
    !sameAddress(ta.developer, tb.developer) ||
    !sameAddress(ta.sponsor, tb.sponsor) ||
    ta.reserve !== tb.reserve ||
    ta.quorum !== tb.quorum ||
    ta.goal !== tb.goal ||
    ta.minimum !== tb.minimum ||
    ta.fundingDeadline !== tb.fundingDeadline ||
    ta.fee !== tb.fee ||
    !sameAddress(ta.feeTo, tb.feeTo)
  ) {
    return false;
  }
  if (ta.approvers.length !== tb.approvers.length) return false;
  for (let i = 0; i < ta.approvers.length; i++) {
    if (ta.approvers[i]!.toLowerCase() !== tb.approvers[i]!.toLowerCase()) return false;
  }
  if (ta.milestones.length !== tb.milestones.length) return false;
  for (let i = 0; i < ta.milestones.length; i++) {
    if (
      ta.milestones[i]!.unitPrice !== tb.milestones[i]!.unitPrice ||
      ta.milestones[i]!.deadline !== tb.milestones[i]!.deadline
    ) {
      return false;
    }
  }
  if (a.positions.length !== b.positions.length) return false;
  for (let i = 0; i < a.positions.length; i++) {
    if (
      !sameAddress(a.positions[i]!.refundTo, b.positions[i]!.refundTo) ||
      a.positions[i]!.units !== b.positions[i]!.units
    ) {
      return false;
    }
  }
  if (a.evidence.length !== b.evidence.length) return false;
  for (let i = 0; i < a.evidence.length; i++) {
    const aEvHex = (a.evidenceHex?.[i] ?? utf8ToHex(a.evidence[i]!)).toLowerCase();
    const bEvHex = (b.evidenceHex?.[i] ?? utf8ToHex(b.evidence[i]!)).toLowerCase();
    if (aEvHex !== bEvHex) return false;
  }
  return true;
}

function emptyPayouts(): CosignPayouts {
  return {
    developer: null,
    protocolFee: null,
    sponsorReserve: null,
    refunds: [],
  };
}

function outputAddressString(out: core.TransactionOutput): string {
  const addr = out.address();
  return addr.asByron() ? addr.toBase58() : addr.toBech32();
}

function inspectPlainPayout(
  outputs: readonly core.TransactionOutput[],
  index: number,
  expectedAddress: string,
  expectedLovelace: bigint,
  mode: "exact" | "atLeast",
  label: string,
  issues: string[],
): CosignPayout | null {
  const out = outputs[index];
  if (!out) {
    issues.push(`Missing ${label} at output ${index}.`);
    return null;
  }

  const address = outputAddressString(out);
  const value = out.amount();
  const lovelace = value.coin();
  const payout: CosignPayout = { address, lovelace };

  if (!sameAddress(address, expectedAddress)) {
    issues.push(
      `Output ${index} (${label}) pays ${address} instead of expected address ${expectedAddress}.`,
    );
  }
  const multiasset = value.multiasset();
  if (multiasset && multiasset.size > 0) {
    issues.push(`Output ${index} (${label}) must hold only ada, but contains native tokens.`);
  }
  if (out.datum() !== undefined) {
    issues.push(`Output ${index} (${label}) must not carry a datum.`);
  }
  if (out.scriptRef() !== undefined) {
    issues.push(`Output ${index} (${label}) must not carry a reference script.`);
  }
  if (mode === "exact") {
    if (lovelace !== expectedLovelace) {
      issues.push(
        `Output ${index} (${label}) pays ${lovelace} lovelace instead of exact ${expectedLovelace} lovelace.`,
      );
    }
  } else if (lovelace < expectedLovelace) {
    issues.push(
      `Output ${index} (${label}) pays ${lovelace} lovelace, less than required ${expectedLovelace} lovelace.`,
    );
  }

  return payout;
}

// ---------------------------------------------------------------------------
// Independent raw-CBOR transaction inspection
// ---------------------------------------------------------------------------

/**
 * Decode an untrusted partially signed transaction CBOR directly from its raw
 * bytes and independently verify every cryptographic and `spec/campaign.md`
 * invariant against the live campaign UTxO fetched from chain.
 *
 * Never trusts any external summary and never re-encodes the transaction body.
 */
export async function inspectCosignTx(
  input: InspectCosignTxInput,
): Promise<CosignInspection> {
  const issues: string[] = [];
  const payouts = emptyPayouts();

  const net = resolveNetwork(input.network, input.slotConfig);
  const policyId = requireHash28(input.policyId, "policyId");
  if (
    typeof input.tokenName !== "string" ||
    input.tokenName.length === 0 ||
    input.tokenName.length % 2 !== 0 ||
    input.tokenName.length > 64 ||
    !HEX_RE.test(input.tokenName)
  ) {
    throw new Error("Invalid tokenName: expected 1 to 32 bytes in hex");
  }
  const tokenName = input.tokenName.toLowerCase();
  const unit = `${policyId}${tokenName}`;

  const parsedCampaignAddr = parseAddress(input.campaignAddress);
  if (
    parsedCampaignAddr === null ||
    parsedCampaignAddr.payment.kind !== "script" ||
    parsedCampaignAddr.stake !== null ||
    parsedCampaignAddr.payment.hash !== policyId ||
    parsedCampaignAddr.networkId !== net.networkId
  ) {
    throw new Error(
      "Invalid campaignAddress: expected a stake-less script address matching policyId and network",
    );
  }

  if (!Number.isSafeInteger(input.now) || input.now < 0) {
    throw new Error("Invalid now: expected a non-negative POSIX timestamp in milliseconds");
  }

  const approverKeyHash =
    input.approverKeyHash !== undefined
      ? requireHash28(input.approverKeyHash, "approverKeyHash")
      : undefined;
  const approverWalletKeySet = new Set<string>();
  if (approverKeyHash !== undefined) approverWalletKeySet.add(approverKeyHash);
  if (input.approverPaymentKeyHashes !== undefined) {
    input.approverPaymentKeyHashes.forEach((h, i) => {
      approverWalletKeySet.add(requireHash28(h, `approverPaymentKeyHashes[${i}]`));
    });
  }
  const approverWalletOutpoints = new Set<string>();
  if (input.approverWalletInputs !== undefined) {
    for (const ref of input.approverWalletInputs) {
      if (
        !HASH32_RE.test(ref.txHash) ||
        !Number.isSafeInteger(ref.outputIndex) ||
        ref.outputIndex < 0
      ) {
        throw new Error("Invalid approverWalletInputs outpoint reference");
      }
      approverWalletOutpoints.add(outRefKey(ref.txHash, ref.outputIndex));
    }
  }
  if (input.maxFee !== undefined && input.maxFee < 0n) {
    throw new Error("Invalid maxFee: expected non-negative lovelace amount");
  }
  if (input.maxCollateral !== undefined && input.maxCollateral < 0n) {
    throw new Error("Invalid maxCollateral: expected non-negative lovelace amount");
  }

  // Validate live campaign UTxO supplied from chain lookup.
  const liveUtxo = input.liveCampaignUtxo;
  if (
    !HASH32_RE.test(liveUtxo.input.txHash) ||
    !Number.isSafeInteger(liveUtxo.input.outputIndex) ||
    liveUtxo.input.outputIndex < 0
  ) {
    throw new Error("Invalid liveCampaignUtxo input reference");
  }
  if (!sameAddress(liveUtxo.output.address, input.campaignAddress)) {
    throw new Error("liveCampaignUtxo address does not match campaignAddress");
  }
  if (!liveUtxo.output.plutusData) {
    throw new Error("liveCampaignUtxo is missing inline campaign datum (plutusData)");
  }
  const liveCampaign = decodeCampaignDatum(liveUtxo.output.plutusData, net.networkId);

  let liveLovelace = 0n;
  let liveTokenQty = 0n;
  for (const asset of liveUtxo.output.amount) {
    const qty = parseNonNegativeBigint(asset.quantity, `liveCampaignUtxo asset ${asset.unit}`);
    if (asset.unit === "lovelace") {
      liveLovelace += qty;
    } else if (asset.unit.toLowerCase() === unit) {
      liveTokenQty += qty;
    } else if (qty > 0n) {
      throw new Error(`liveCampaignUtxo holds unexpected asset ${asset.unit}`);
    }
  }
  if (liveTokenQty !== 1n) {
    throw new Error(`liveCampaignUtxo must hold exactly 1 campaign token, found ${liveTokenQty}`);
  }
  const expectedLiveBalance = campaignBalance(liveCampaign);
  if (liveLovelace !== expectedLiveBalance) {
    throw new Error(
      `liveCampaignUtxo holds ${liveLovelace} lovelace, but datum balance requires ${expectedLiveBalance} lovelace`,
    );
  }

  const baseFailure = (partial: Partial<CosignInspection> = {}): CosignInspection => ({
    ok: false,
    issues,
    action: null,
    txHash: null,
    fee: null,
    validFrom: null,
    validUntil: null,
    closesCampaign: false,
    milestoneIndex: null,
    evidence: null,
    payouts,
    requiredApprovers: [],
    signedApprovers: [],
    missingApprovers: [],
    verifiedSigners: [],
    quorumMet: false,
    spendsApproverInputs: false,
    ...partial,
  });

  // 1. Strict raw-CBOR decode without body re-encoding.
  let decoded: DecodedRawTx;
  try {
    decoded = decodeRawTx(input.cbor);
  } catch (error) {
    issues.push(
      `Malformed transaction CBOR: ${error instanceof Error ? error.message : String(error)}`,
    );
    return baseFailure();
  }

  const { tx, txHash } = decoded;
  const body = tx.body();
  const witnessSet = tx.witnessSet();
  const fee = body.fee();

  // Check is_valid flag and null auxiliary data (neither is covered by txHash).
  if (!tx.isValid() || decoded.flagHex !== "f5") {
    issues.push("Transaction has is_valid = false (collateral-drain risk).");
  }
  if (decoded.auxHex !== "f6") {
    issues.push("Transaction contains unexpected auxiliary data.");
  }

  // Enforce strict Conway body and witness CBOR field allow-lists.
  for (const key of decoded.bodyMap.keys()) {
    if (!ALLOWED_CONWAY_BODY_KEYS.has(key)) {
      issues.push(`Transaction body contains disallowed CBOR field ${key}.`);
    }
  }
  for (const key of decoded.witnessMap.keys()) {
    if (!ALLOWED_CONWAY_WITNESS_KEYS.has(key)) {
      issues.push(`Witness set contains disallowed CBOR field ${key}.`);
    }
  }

  // Verify Plutus V3 script_data_hash (body key 11) against witness redeemers.
  const bodyScriptDataHashCbor = decoded.bodyMap.get(11);
  const witnessRedeemersCbor = decoded.witnessMap.get(5);
  if (bodyScriptDataHashCbor === undefined) {
    issues.push("Transaction body is missing script_data_hash (field 11).");
  } else if (witnessRedeemersCbor === undefined) {
    issues.push("Witness set is missing redeemers (field 5) for script_data_hash verification.");
  } else {
    try {
      const rawRedeemers = core.Redeemers.fromCbor(witnessRedeemersCbor);
      const models = new core.Costmdls();
      models.insert(
        core.CostModel.newPlutusV3([
          ...(input.v3CostModel ?? DEFAULT_V3_COST_MODEL_LIST),
        ]),
      );
      const committed = core.HexBlob.fromBytes(
        new core.CborReader(bodyScriptDataHashCbor).readByteString(),
      );
      const expected = core.hashScriptData(models, rawRedeemers);
      if (expected.toLowerCase() !== committed.toLowerCase()) {
        issues.push(
          "Transaction body script_data_hash does not match witness redeemers and Plutus V3 cost model.",
        );
      }
    } catch (error) {
      issues.push(
        `Failed to verify script_data_hash: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (input.maxFee !== undefined && fee > input.maxFee) {
    issues.push(
      `Transaction fee (${fee} lovelace) exceeds maxFee (${input.maxFee} lovelace).`,
    );
  }

  // Reject unexpected side effects on the transaction body.
  const withdrawals = body.withdrawals();
  if (withdrawals && withdrawals.size > 0) {
    issues.push("Transaction contains unexpected stake withdrawals.");
  }
  const certs = body.certs();
  if (certs && certs.values().length > 0) {
    issues.push("Transaction contains unexpected certificates.");
  }
  const voting = body.votingProcedures();
  if (voting && voting.getVoters().length > 0) {
    issues.push("Transaction contains unexpected voting procedures.");
  }
  const proposals = body.proposalProcedures();
  if (proposals && proposals.values().length > 0) {
    issues.push("Transaction contains unexpected governance proposals.");
  }
  if (body.donation() !== undefined) {
    issues.push("Transaction contains an unexpected treasury donation.");
  }
  if (body.update() !== undefined) {
    issues.push("Transaction contains an unexpected protocol parameter update.");
  }
  if (body.guards() !== undefined) {
    issues.push("Transaction contains unexpected non-key guard credentials.");
  }
  const bodyNetId = body.networkId();
  if (bodyNetId !== undefined && bodyNetId !== net.networkId) {
    issues.push(
      `Transaction network_id (${bodyNetId}) does not match target network (${net.networkId}).`,
    );
  }

  // 2. Inspect inputs, collateral, key-only rule, and approver input protection.
  const liveOutRef = outRefKey(liveUtxo.input.txHash, liveUtxo.input.outputIndex);
  const rawInputs = body.inputs().values();
  const rawCollateral = body.collateral()?.values() ?? [];

  const knownMap = new Map<string, UTxO>();
  knownMap.set(liveOutRef, liveUtxo);
  for (const u of input.knownUtxos ?? []) {
    knownMap.set(outRefKey(u.input.txHash, u.input.outputIndex), u);
  }

  // Plutus spend redeemer indices follow lexicographic (txId, outputIndex) order.
  const sortedInputs = [...rawInputs].sort((a, b) => {
    const txA = a.transactionId().toString().toLowerCase();
    const txB = b.transactionId().toString().toLowerCase();
    if (txA !== txB) return txA < txB ? -1 : 1;
    return Number(a.index()) - Number(b.index());
  });

  const campaignInputIndex = sortedInputs.findIndex(
    (inp) => outRefKey(inp.transactionId().toString(), Number(inp.index())) === liveOutRef,
  );
  if (campaignInputIndex === -1) {
    issues.push(`Transaction does not spend the live campaign UTxO (${liveOutRef}).`);
  }

  if (rawCollateral.length === 0) {
    issues.push("Plutus cosign transaction is missing collateral inputs.");
  }

  const payerKeyHashes = new Set<string>();
  const approverSpentRefs: string[] = [];

  const checkKeyInput = (ref: string, kind: "input" | "collateral") => {
    const resolved = knownMap.get(ref);
    if (!resolved) {
      issues.push(
        `Unresolved ${kind} ${ref}: provide knownUtxos to verify input ownership and key-only rule.`,
      );
      return;
    }
    const parsed = parseAddress(resolved.output.address);
    if (parsed === null || parsed.payment.kind !== "key") {
      issues.push(`Non-key ${kind} ${ref} violates the campaign key-only input rule.`);
      return;
    }
    if (resolved.output.amount.some((a) => a.unit.toLowerCase() === unit)) {
      issues.push(`Unexpected duplicate campaign token on ${kind} ${ref}.`);
    }
    payerKeyHashes.add(parsed.payment.hash);
    if (
      approverWalletKeySet.has(parsed.payment.hash) ||
      approverWalletOutpoints.has(ref)
    ) {
      approverSpentRefs.push(`${kind} ${ref}`);
    }
  };

  for (const inp of sortedInputs) {
    const ref = outRefKey(inp.transactionId().toString(), Number(inp.index()));
    if (ref === liveOutRef) continue;
    if (approverWalletOutpoints.has(ref) && !knownMap.has(ref)) {
      approverSpentRefs.push(`input ${ref}`);
    }
    checkKeyInput(ref, "input");
  }
  for (const col of rawCollateral) {
    const ref = outRefKey(col.transactionId().toString(), Number(col.index()));
    if (approverWalletOutpoints.has(ref) && !knownMap.has(ref)) {
      approverSpentRefs.push(`collateral ${ref}`);
    }
    checkKeyInput(ref, "collateral");
  }

  if (input.maxCollateral !== undefined) {
    const declaredTotalCollateral = body.totalCollateral();
    let collateralAtRisk: bigint | null = declaredTotalCollateral ?? null;
    if (collateralAtRisk === null && rawCollateral.length > 0) {
      let sumCol = 0n;
      let allKnown = true;
      for (const col of rawCollateral) {
        const ref = outRefKey(col.transactionId().toString(), Number(col.index()));
        const u = knownMap.get(ref);
        if (!u) {
          allKnown = false;
          break;
        }
        const coin = u.output.amount.find((a) => a.unit === "lovelace");
        sumCol += coin ? parseNonNegativeBigint(coin.quantity, `collateral ${ref}`) : 0n;
      }
      if (allKnown) {
        const colRet = body.collateralReturn()?.amount().coin() ?? 0n;
        collateralAtRisk = sumCol >= colRet ? sumCol - colRet : sumCol;
      }
    }
    if (collateralAtRisk === null || collateralAtRisk > input.maxCollateral) {
      issues.push(
        `Transaction collateral at risk (${collateralAtRisk ?? "unknown"} lovelace) exceeds maxCollateral (${input.maxCollateral} lovelace).`,
      );
    }
  }

  const spendsApproverInputs = approverSpentRefs.length > 0;
  if (spendsApproverInputs && !input.allowApproverAsPayer) {
    issues.push(
      `Transaction spends an input or collateral belonging to the inspecting approver (${approverSpentRefs.join(", ")}).`,
    );
  }

  // 3. Inspect required_signers against campaign.terms.approvers.
  const campaignApproverSet = new Set(liveCampaign.terms.approvers.map((h) => h.toLowerCase()));
  const rawRequiredSigners = (body.requiredSigners()?.values() ?? []).map((h) =>
    h.value().toLowerCase(),
  );
  const seenRequired = new Set<string>();
  const requiredApprovers: string[] = [];
  for (const hash of rawRequiredSigners) {
    if (seenRequired.has(hash)) {
      issues.push(`Duplicate hash ${hash} in required_signers.`);
      continue;
    }
    seenRequired.add(hash);
    if (!campaignApproverSet.has(hash)) {
      issues.push(`required_signers contains non-approver key hash ${hash}.`);
    } else {
      requiredApprovers.push(hash);
    }
  }
  if (requiredApprovers.length < liveCampaign.terms.quorum) {
    issues.push(
      `required_signers lists ${requiredApprovers.length} approver(s), fewer than campaign quorum ${liveCampaign.terms.quorum}.`,
    );
  } else if (requiredApprovers.length > liveCampaign.terms.quorum) {
    issues.push(
      `required_signers lists ${requiredApprovers.length} approver(s), exceeding exact campaign quorum ${liveCampaign.terms.quorum}.`,
    );
  }
  if (approverKeyHash !== undefined && !requiredApprovers.includes(approverKeyHash)) {
    issues.push(
      `Inspecting approver key ${approverKeyHash} is not listed in this transaction's required_signers.`,
    );
  }

  // 4. Cryptographically verify every vkey witness against txHash and flag extras.
  const bootstraps = witnessSet.bootstraps()?.values() ?? [];
  if (bootstraps.length > 0) {
    issues.push("Transaction contains unexpected Byron bootstrap witnesses.");
  }

  const rawVkeys = witnessSet.vkeys()?.values() ?? [];
  const checkedWitnesses = await verifyVkeyWitnesses(rawVkeys, txHash);
  const expectedSignerHashes = new Set<string>([...requiredApprovers, ...payerKeyHashes]);
  const verifiedSignerSet = new Set<string>();
  const seenWitnessKeys = new Set<string>();

  for (const item of checkedWitnesses) {
    if (!item.valid) {
      issues.push(
        item.keyHash
          ? `Invalid Ed25519 witness signature for key ${item.keyHash}.`
          : "Malformed or invalid Ed25519 witness signature.",
      );
      continue;
    }
    if (seenWitnessKeys.has(item.keyHash)) {
      issues.push(`Duplicate vkey witness for key ${item.keyHash}.`);
      continue;
    }
    seenWitnessKeys.add(item.keyHash);
    verifiedSignerSet.add(item.keyHash);
    if (!expectedSignerHashes.has(item.keyHash)) {
      issues.push(
        `Unexpected unrequested witness from key ${item.keyHash} (fee inflation risk).`,
      );
    }
  }

  const verifiedSigners = Array.from(verifiedSignerSet);
  const signedApprovers = requiredApprovers.filter((h) => verifiedSignerSet.has(h));
  const missingApprovers = requiredApprovers.filter((h) => !verifiedSignerSet.has(h));
  const quorumMet =
    requiredApprovers.length === liveCampaign.terms.quorum &&
    signedApprovers.length === liveCampaign.terms.quorum &&
    missingApprovers.length === 0;

  // 5. Decode and verify spend and mint redeemers.
  const redeemers = witnessSet.redeemers()?.values() ?? [];
  const spendRedeemers: core.Redeemer[] = [];
  const mintRedeemers: core.Redeemer[] = [];
  for (const r of redeemers) {
    const tag = r.tag();
    if (tag === core.RedeemerTag.Spend) {
      spendRedeemers.push(r);
    } else if (tag === core.RedeemerTag.Mint) {
      mintRedeemers.push(r);
    } else {
      issues.push(`Unexpected redeemer tag ${tag}.`);
    }
  }

  if (spendRedeemers.length !== 1) {
    issues.push(`Expected exactly 1 spend redeemer, found ${spendRedeemers.length}.`);
  }

  const campaignSpendRedeemer =
    campaignInputIndex >= 0
      ? spendRedeemers.find((r) => Number(r.index()) === campaignInputIndex)
      : undefined;

  let action: CosignAction | null = null;
  let evidence: string | null = null;
  let evidenceHex: string | null = null;
  let milestoneIndex: number | null = null;

  if (!campaignSpendRedeemer) {
    if (campaignInputIndex >= 0) {
      issues.push(
        `Missing spend redeemer for live campaign input at sorted index ${campaignInputIndex}.`,
      );
    }
  } else {
    try {
      const redeemerData = parseDatum(campaignSpendRedeemer.data().toCbor());
      if (redeemerData.constructor === 0n) {
        issues.push("Approver cosigning does not accept Contribute redeemers.");
      } else if (redeemerData.constructor === 1n) {
        const [evidenceRaw] = fields(redeemerData, 1, 1n);
        action = "pay";
        evidenceHex = bytes(evidenceRaw!);
        evidence = utf8Text(evidenceRaw!);
        milestoneIndex = liveCampaign.evidence.length;
      } else if (redeemerData.constructor === 2n) {
        fields(redeemerData, 0, 2n);
        action = "early-refund";
      } else {
        issues.push(
          `Unknown spend redeemer constructor ${String(redeemerData.constructor)}.`,
        );
      }
    } catch (error) {
      issues.push(
        `Malformed campaign spend redeemer: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // 6. Validity interval converted from slots to POSIX ms.
  const startSlot = body.validityStartInterval();
  const ttlSlot = body.ttl();
  const validFrom =
    startSlot !== undefined ? slotToBeginUnixTime(Number(startSlot), net.slotConfig) : null;
  const validUntil =
    ttlSlot !== undefined ? slotToBeginUnixTime(Number(ttlSlot), net.slotConfig) : null;

  if (validFrom !== null && validUntil !== null && validFrom >= validUntil) {
    issues.push("Transaction validity start is not earlier than validity end.");
  }
  if (validFrom !== null && validFrom > input.now) {
    issues.push(
      `Transaction validity start (${validFrom}) is in the future relative to now (${input.now}).`,
    );
  }
  if (validUntil !== null && validUntil <= input.now) {
    issues.push(
      `Transaction has already expired: validity end (${validUntil}) is not after now (${input.now}).`,
    );
  }

  // 7. Mints/burns and spec-mandated outputs (0..n).
  const outputs = body.outputs();
  const mintMap = body.mint();
  let closesCampaign = false;

  const verifyBurnClose = () => {
    if (!mintMap || mintMap.size !== 1) {
      issues.push(
        `Closing transaction must burn exactly 1 campaign token and mint nothing else (found ${mintMap?.size ?? 0} mint entries).`,
      );
    } else {
      const entries = Array.from(mintMap.entries());
      const [assetId, qty] = entries[0]!;
      if (assetId.toString().toLowerCase() !== unit || qty !== -1n) {
        issues.push(
          `Closing transaction must burn -1 of ${unit}, found ${qty.toString()} of ${assetId.toString()}.`,
        );
      }
    }
    if (mintRedeemers.length !== 1 || Number(mintRedeemers[0]!.index()) !== 0) {
      issues.push("Closing transaction must carry exactly 1 mint redeemer at index 0.");
    } else {
      try {
        const mintData = parseDatum(mintRedeemers[0]!.data().toCbor());
        fields(mintData, 0, 1n); // Mint.Close = Constr 1 []
      } catch {
        issues.push("Closing transaction mint redeemer must be Mint.Close (constructor 1).");
      }
    }
  };

  if (action === "pay" && evidence !== null) {
    if (unitsLeft(liveCampaign) !== 0) {
      issues.push(
        `Campaign is not fully funded (${unitsLeft(liveCampaign)} units remaining).`,
      );
    }
    const milestone = nextMilestone(liveCampaign);
    if (milestone === null) {
      issues.push("All campaign milestones have already been paid.");
    } else {
      if (validUntil === null) {
        issues.push("Pay transaction must specify a validity end (ttl) before the milestone deadline.");
      } else if (validUntil > milestone.deadline) {
        issues.push(
          `Pay validity end (${validUntil}) exceeds milestone ${(milestoneIndex ?? 0) + 1} deadline (${milestone.deadline}).`,
        );
      }
    }

    let transition: ReturnType<typeof applyPayment> | null = null;
    try {
      transition = applyPayment(liveCampaign, evidence);
    } catch (error) {
      issues.push(error instanceof Error ? error.message : String(error));
    }

    if (transition !== null) {
      closesCampaign = transition.closed;
      if (transition.closed) {
        verifyBurnClose();
        payouts.sponsorReserve = inspectPlainPayout(
          outputs,
          0,
          liveCampaign.terms.sponsor,
          liveCampaign.terms.reserve,
          "atLeast",
          "sponsor reserve payout",
          issues,
        );
      } else {
        // Non-final Pay: zero mints/burns, Output 0 continues campaign.
        if (mintMap && mintMap.size > 0) {
          issues.push("Non-final Pay transaction must not mint or burn any assets.");
        }
        if (mintRedeemers.length > 0) {
          issues.push("Non-final Pay transaction must not carry mint redeemers.");
        }

        const out0 = outputs[0];
        if (!out0) {
          issues.push("Missing continuing campaign output at output 0.");
        } else {
          const out0Addr = outputAddressString(out0);
          if (!sameAddress(out0Addr, input.campaignAddress)) {
            issues.push(
              `Output 0 must return to campaign address ${input.campaignAddress}, found ${out0Addr}.`,
            );
          }
          const expectedRemaining = liveLovelace - transition.split.total;
          const out0Val = out0.amount();
          if (out0Val.coin() !== expectedRemaining) {
            issues.push(
              `Output 0 holds ${out0Val.coin()} lovelace instead of expected ${expectedRemaining} lovelace.`,
            );
          }
          const out0Assets = out0Val.multiasset();
          const out0Entries = out0Assets ? Array.from(out0Assets.entries()) : [];
          if (
            out0Entries.length !== 1 ||
            out0Entries[0]![0].toString().toLowerCase() !== unit ||
            out0Entries[0]![1] !== 1n
          ) {
            issues.push(
              `Output 0 must hold exactly 1 campaign token (${unit}) and no other native assets.`,
            );
          }
          if (out0.scriptRef() !== undefined) {
            issues.push("Continuing campaign output 0 must not carry a reference script.");
          }

          const out0Datum = out0.datum();
          const inlineDatum =
            out0Datum?.kind() === core.DatumKind.InlineData
              ? out0Datum.asInlineData()
              : undefined;
          if (!inlineDatum) {
            issues.push("Continuing campaign output 0 must carry an inline datum.");
          } else {
            try {
              const decodedNext = decodeCampaignDatum(inlineDatum.toCbor(), net.networkId);
              const expectedNext: Campaign = {
                ...transition.campaign,
                evidenceHex:
                  evidenceHex !== null
                    ? [
                        ...(liveCampaign.evidenceHex ??
                          liveCampaign.evidence.map((e) => utf8ToHex(e))),
                        evidenceHex,
                      ]
                    : transition.campaign.evidenceHex,
              };
              if (!campaignsEqual(decodedNext, expectedNext)) {
                issues.push(
                  "Continuing campaign output 0 datum does not match expected state transition (terms, positions, or evidence mismatch).",
                );
              }
            } catch (error) {
              issues.push(
                `Continuing campaign output 0 has malformed datum: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        }
      }

      payouts.developer = inspectPlainPayout(
        outputs,
        1,
        liveCampaign.terms.developer,
        transition.split.developer,
        "exact",
        "developer payout",
        issues,
      );

      if (transition.split.fee > 0n) {
        payouts.protocolFee = inspectPlainPayout(
          outputs,
          2,
          liveCampaign.terms.feeTo,
          transition.split.fee,
          "exact",
          "protocol fee payout",
          issues,
        );
      }
    }
  } else if (action === "early-refund") {
    closesCampaign = true;
    const dueAt = refundDueAt(liveCampaign);
    if (validUntil === null) {
      issues.push("Early refund transaction must specify a validity end (ttl).");
    } else if (dueAt !== null && validUntil > dueAt) {
      issues.push(
        `Early refund validity end (${validUntil}) exceeds deadline (${dueAt}).`,
      );
    }

    verifyBurnClose();

    payouts.sponsorReserve = inspectPlainPayout(
      outputs,
      0,
      liveCampaign.terms.sponsor,
      liveCampaign.terms.reserve,
      "atLeast",
      "sponsor reserve payout",
      issues,
    );

    const expectedRefunds = refundAmounts(liveCampaign);
    expectedRefunds.forEach((expected, i) => {
      const verified = inspectPlainPayout(
        outputs,
        1 + i,
        expected.refundTo,
        expected.lovelace,
        "atLeast",
        `contributor refund #${i + 1}`,
        issues,
      );
      if (verified !== null) {
        payouts.refunds.push(verified);
      }
    });
  }

  return {
    ok: issues.length === 0,
    issues,
    action,
    txHash,
    fee,
    validFrom,
    validUntil,
    closesCampaign,
    milestoneIndex,
    evidence,
    evidenceHex,
    payouts,
    requiredApprovers,
    signedApprovers,
    missingApprovers,
    verifiedSigners,
    quorumMet,
    spendsApproverInputs,
  };
}

// ---------------------------------------------------------------------------
// Body-preserving witness merging
// ---------------------------------------------------------------------------

function resolveAllowedKeyHashes(
  base: DecodedRawTx,
  options: MergeCosignOptions,
): Set<string> | null {
  if (options.allowedKeyHashes !== undefined) {
    return new Set(
      options.allowedKeyHashes.map((h, i) => requireHash28(h, `allowedKeyHashes[${i}]`)),
    );
  }
  if (options.knownUtxos === undefined) {
    return null;
  }

  const body = base.tx.body();
  const allowed = new Set<string>(
    (body.requiredSigners()?.values() ?? []).map((h) => h.value().toLowerCase()),
  );
  const utxoMap = new Map<string, UTxO>();
  for (const u of options.knownUtxos) {
    utxoMap.set(outRefKey(u.input.txHash, u.input.outputIndex), u);
  }
  const refs = [
    ...body.inputs().values(),
    ...(body.collateral()?.values() ?? []),
  ];
  for (const inp of refs) {
    const u = utxoMap.get(outRefKey(inp.transactionId().toString(), Number(inp.index())));
    if (!u) continue;
    const parsed = parseAddress(u.output.address);
    if (parsed !== null && parsed.payment.kind === "key") {
      allowed.add(parsed.payment.hash);
    }
  }
  return allowed;
}

function extractIncomingVkeys(
  witnessOrTxCbor: string,
  base: DecodedRawTx,
): readonly core.VkeyWitness[] {
  const normalized = validateCborHex(witnessOrTxCbor, "witness or transaction CBOR");

  // Distinguish full transaction CBOR (top-level array) from CIP-30 witness set (top-level map).
  const firstByte = Number.parseInt(normalized.slice(0, 2), 16);
  const majorType = firstByte >>> 5;

  if (majorType === 4) {
    const other = decodeRawTx(normalized);
    if (!other.tx.isValid() || other.flagHex !== "f5") {
      throw new Error("Incoming transaction has is_valid = false (collateral-drain risk).");
    }
    if (other.auxHex !== "f6") {
      throw new Error("Incoming transaction contains unexpected auxiliary data.");
    }
    if (!bytesEqual(other.bodyBytes, base.bodyBytes) || other.txHash !== base.txHash) {
      throw new Error(
        `Incoming transaction body does not match base transaction (${other.txHash} !== ${base.txHash}).`,
      );
    }
    return other.tx.witnessSet().vkeys()?.values() ?? [];
  }

  if (majorType === 5) {
    assertCleanWitnessSetCborMap(normalized);
    const ws = core.TransactionWitnessSet.fromCbor(core.HexBlob(normalized));
    return ws.vkeys()?.values() ?? [];
  }

  throw new Error(
    "Expected either a CBOR transaction (array) or a CIP-30 witness set (map).",
  );
}

/**
 * Safely merge vkey witnesses from a CIP-30 partial witness set CBOR or another
 * partially signed copy of the same transaction onto `baseTxCbor`.
 *
 * Uses Mesh 2's raw-body-preserving witness splice (`withoutKeyWitnesses` +
 * `withKeyWitnesses`) so the original body bytes, `txHash`, and `is_valid = true`
 * are preserved byte-for-byte. Rejects forged signatures, `is_valid = false`,
 * mismatched bodies, and duplicate CBOR map keys; deduplicates repeated vkeys
 * and strips (or rejects) unrequested extra witnesses when allowed keys are given.
 */
export async function mergeCosignWitness(
  baseTxCbor: string,
  witnessOrTxCbor: string,
  options: MergeCosignOptions = {},
): Promise<string> {
  const base = decodeRawTx(baseTxCbor);
  if (!base.tx.isValid() || base.flagHex !== "f5") {
    throw new Error("Base transaction has is_valid = false (collateral-drain risk).");
  }
  if (base.auxHex !== "f6") {
    throw new Error("Base transaction contains unexpected auxiliary data.");
  }

  const allowedKeys = resolveAllowedKeyHashes(base, options);
  const unexpectedPolicy = options.unexpectedWitness ?? "strip";

  const baseVkeys = base.tx.witnessSet().vkeys()?.values() ?? [];
  const incomingVkeys = extractIncomingVkeys(witnessOrTxCbor, base);

  const [verifiedBase, verifiedIncoming] = await Promise.all([
    verifyVkeyWitnesses(baseVkeys, base.txHash),
    verifyVkeyWitnesses(incomingVkeys, base.txHash),
  ]);

  const keptByKeyHash = new Map<string, core.VkeyWitness>();

  const accept = (list: VerifiedWitness[], source: string) => {
    for (const item of list) {
      if (!item.valid) {
        throw new Error(
          item.keyHash
            ? `${source} holds an invalid Ed25519 signature for key ${item.keyHash}.`
            : `${source} holds a malformed or invalid Ed25519 signature.`,
        );
      }
      if (allowedKeys !== null && !allowedKeys.has(item.keyHash)) {
        if (unexpectedPolicy === "reject") {
          throw new Error(
            `${source} holds an unrequested witness for key ${item.keyHash}.`,
          );
        }
        continue;
      }
      if (!keptByKeyHash.has(item.keyHash)) {
        keptByKeyHash.set(item.keyHash, item.witness);
      }
    }
  };

  accept(verifiedBase, "Base transaction");
  accept(verifiedIncoming, "Incoming witness");

  // Sort witnesses by key hash so sequential and parallel merges converge to identical CBOR.
  const sortedWitnessBytes = Array.from(keptByKeyHash.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, witness]) => hexToBytes(witness.toCbor(), "vkey witness"));

  const stripped = core.withoutKeyWitnesses(base.items);
  const merged =
    sortedWitnessBytes.length === 0
      ? stripped
      : core.withKeyWitnesses(stripped, { vkeys: sortedWitnessBytes });

  // Verify post-conditions: untouched body bytes, identical txHash, and isValid preserved.
  const check = decodeRawTx(merged);
  if (!bytesEqual(check.bodyBytes, base.bodyBytes) || check.txHash !== base.txHash) {
    throw new Error("Witness merge unexpectedly altered transaction body bytes.");
  }
  if (!check.tx.isValid()) {
    throw new Error("Witness merge did not preserve is_valid = true.");
  }

  return merged;
}

/**
 * Combine one or more partially signed copies of the same transaction into a
 * single transaction preserving the exact original body bytes and `txHash`.
 */
export async function combineCosignTransactions(
  transactions: readonly string[],
  options: MergeCosignOptions = {},
): Promise<string> {
  if (transactions.length === 0) {
    throw new Error("Expected at least one transaction CBOR to combine.");
  }
  // Normalize the first transaction through mergeCosignWitness against itself
  // so base validity, existing signatures, deduplication, and allowed keys are checked.
  let combined = await mergeCosignWitness(transactions[0]!, transactions[0]!, options);
  for (let i = 1; i < transactions.length; i++) {
    combined = await mergeCosignWitness(combined, transactions[i]!, options);
  }
  return combined;
}

export * from "./cosign-chain.js";
