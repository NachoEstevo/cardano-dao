import { core, type UTxO } from "@meshsdk/core";
import { parseAddress, requireHash28 } from "./datum.js";

/** Supported version of the JSON cosign exchange envelope. */
export const COSIGN_ENVELOPE_VERSION = 1 as const;

/** Maximum Cardano transaction size in bytes (Preprod and Mainnet protocol limit). */
export const MAX_COSIGN_TX_BYTES = 16_384;

/** Maximum length of a `#cosign=<base64url>` URL fragment in characters. */
export const MAX_COSIGN_FRAGMENT_CHARS = 8_192;

/** Networks supported by the cosign exchange envelope. */
export type CosignNetwork = "preprod" | "preview" | "mainnet" | "devnet";

/** Minimal exchange envelope carrying only the authoritative transaction CBOR. */
export type CosignEnvelope = {
  v: typeof COSIGN_ENVELOPE_VERSION;
  network: CosignNetwork;
  cbor: string;
};

/** Options controlling witness filtering during `mergeCosignWitness`. */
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

function outRefKey(txHash: string, outputIndex: number): string {
  return `${txHash.toLowerCase()}#${outputIndex}`;
}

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

export * from "./cosign-chain.js";
