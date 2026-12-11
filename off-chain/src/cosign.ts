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

export * from "./cosign-chain.js";
