import {
  core,
  type Data,
  deserializeDatum,
  mConStr0,
  mConStr1,
  pubKeyAddress,
  scriptAddress,
  serializeAddressObj,
} from "@meshsdk/core";

// Strict readers and encoders for Plutus data and Shelley addresses.
// Anyone can attach an arbitrary datum to an output, so readers accept only
// the exact expected shape and throw otherwise. No Node-only APIs are used.

/** Plutus data as Mesh's `deserializeDatum` returns it. */
export type PlutusJson = {
  constructor?: bigint;
  fields?: PlutusJson[];
  list?: PlutusJson[];
  int?: bigint;
  bytes?: string;
};

/** Parsed payment and optional inline stake credentials of a Shelley address. */
export type ParsedAddress = {
  networkId: 0 | 1;
  payment: { kind: "key" | "script"; hash: string };
  stake: { kind: "key" | "script"; hash: string } | null;
};

const HEX_RE = /^[0-9a-f]*$/i;
const HASH28_RE = /^[0-9a-f]{56}$/i;
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

const utf8Encoder = new TextEncoder();
// ignoreBOM preserves leading 0xEF 0xBB 0xBF bytes so datum round-trips stay exact.
const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const utf8LossyDecoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });

function malformed(expected: string, cause?: unknown): Error {
  return new Error(`Malformed datum: expected ${expected}`, { cause });
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !HEX_RE.test(hex)) {
    throw malformed("hex bytes");
  }
  const raw = new Uint8Array(hex.length / 2);
  for (let i = 0; i < raw.length; i++) {
    raw[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return raw;
}

/** Require an even-length hex byte string and return it in lowercase. */
export function requireHexBytes(value: string, label: string): string {
  if (typeof value !== "string" || value.length % 2 !== 0 || !HEX_RE.test(value)) {
    throw new Error(`Invalid ${label}: expected even-length hex bytes`);
  }
  return value.toLowerCase();
}

/** Return the number of UTF-8 bytes in `value`. */
export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).length;
}

/** Encode a UTF-8 string as lowercase hex bytes. */
export function utf8ToHex(value: string): string {
  const raw = utf8Encoder.encode(value);
  let out = "";
  for (const byte of raw) out += byte.toString(16).padStart(2, "0");
  return out;
}

/** Decode lowercase or uppercase hex bytes as strict UTF-8 text. */
export function hexToUtf8(hex: string): string {
  const raw = hexToBytes(hex);
  try {
    return utf8Decoder.decode(raw);
  } catch (error) {
    throw malformed("valid UTF-8 text", error);
  }
}

/** Decode lowercase or uppercase hex bytes as display text without throwing on non-UTF-8 bytes. */
export function hexToUtf8Lossy(hex: string): string {
  return utf8LossyDecoder.decode(hexToBytes(hex));
}

/** Whether `value` is a 28-byte (56-character) hex hash. */
export function isHash28(value: string): boolean {
  return HASH28_RE.test(value);
}

/** Require a 28-byte hex hash and return it in lowercase. */
export function requireHash28(value: string, label: string): string {
  if (!HASH28_RE.test(value)) {
    throw new Error(`Invalid ${label}: expected a 28-byte hex hash`);
  }
  return value.toLowerCase();
}

/**
 * Parse a bech32 Shelley base or enterprise address. Returns null for invalid
 * bech32, raw hex, Byron, pointer, or reward addresses.
 */
export function parseAddress(bech32: string): ParsedAddress | null {
  let addr: ReturnType<typeof core.Cardano.Address.fromBech32>;
  try {
    addr = core.Cardano.Address.fromBech32(bech32);
  } catch {
    return null;
  }
  const base = addr.asBase();
  const ent = addr.asEnterprise();
  const shelley = base ?? ent;
  if (!shelley) return null;

  const net = addr.getNetworkId();
  if (net !== 0 && net !== 1) return null;

  const pay = shelley.getPaymentCredential();
  const payment = {
    kind:
      pay.type === core.Cardano.CredentialType.KeyHash
        ? ("key" as const)
        : ("script" as const),
    hash: String(pay.hash).toLowerCase(),
  };
  const stakeCred = base?.getStakeCredential();
  const stake = stakeCred
    ? {
        kind:
          stakeCred.type === core.Cardano.CredentialType.KeyHash
            ? ("key" as const)
            : ("script" as const),
        hash: String(stakeCred.hash).toLowerCase(),
      }
    : null;

  return { networkId: net, payment, stake };
}

/** Whether two bech32 addresses carry the exact same network and credentials. */
export function sameAddress(a: string, b: string): boolean {
  const pa = parseAddress(a);
  const pb = parseAddress(b);
  if (pa === null || pb === null) return false;
  if (pa.networkId !== pb.networkId) return false;
  if (pa.payment.kind !== pb.payment.kind || pa.payment.hash !== pb.payment.hash) {
    return false;
  }
  if (pa.stake === null && pb.stake === null) return true;
  if (pa.stake === null || pb.stake === null) return false;
  return pa.stake.kind === pb.stake.kind && pa.stake.hash === pb.stake.hash;
}

/** Encode a boolean as Plutus `Bool` (`False = Constr 0 []`, `True = Constr 1 []`). */
export function encodeBool(value: boolean): Data {
  return value ? mConStr1([]) : mConStr0([]);
}

function encodeCredential(cred: { kind: "key" | "script"; hash: string }): Data {
  return cred.kind === "key" ? mConStr0([cred.hash]) : mConStr1([cred.hash]);
}

/**
 * Encode a bech32 Shelley base or enterprise address as Aiken's
 * `cardano/address.Address` Plutus data. Pointer, reward, and Byron addresses
 * are rejected.
 */
export function encodeAddressData(bech32: string): Data {
  const parsed = parseAddress(bech32);
  if (parsed === null) {
    throw new Error(`Invalid Shelley base or enterprise address: ${bech32}`);
  }
  const payment = encodeCredential(parsed.payment);
  const stake = parsed.stake
    ? mConStr0([mConStr0([encodeCredential(parsed.stake)])])
    : mConStr1([]);
  return mConStr0([payment, stake]);
}

/** Parse CBOR hex into a `PlutusJson` tree, throwing on invalid CBOR. */
export function parseDatum(cbor: string): PlutusJson {
  if (typeof cbor !== "string" || cbor.length === 0 || cbor.length % 2 !== 0 || !HEX_RE.test(cbor)) {
    throw malformed("Plutus CBOR hex");
  }
  try {
    const parsed = deserializeDatum<PlutusJson>(cbor);
    if (parsed === null || typeof parsed !== "object") {
      throw malformed("Plutus data");
    }
    return parsed;
  } catch (error) {
    throw malformed("Plutus data", error);
  }
}

/** Return the `count` fields of `Constr(constructor, [...])`. */
export function fields(data: PlutusJson, count: number, constructor = 0n): PlutusJson[] {
  // Every JS object inherits a `constructor` function, so strict bigint equality
  // distinguishes Plutus constructors from integers, lists, bytes, and maps.
  if (
    data === null ||
    typeof data !== "object" ||
    data.constructor !== constructor ||
    !Array.isArray(data.fields) ||
    data.fields.length !== count
  ) {
    throw malformed(`constructor ${constructor} with ${count} fields`);
  }
  return data.fields;
}

/** Return the items of a Plutus list. */
export function list(data: PlutusJson): PlutusJson[] {
  if (data === null || typeof data !== "object" || !Array.isArray(data.list)) {
    throw malformed("a list");
  }
  return data.list;
}

/** Decode Plutus `Option<T>`: `Constr 0 [x]` as `x`, `Constr 1 []` as `null`. */
export function option(data: PlutusJson): PlutusJson | null {
  if (data !== null && typeof data === "object" && data.constructor === 1n) {
    fields(data, 0, 1n);
    return null;
  }
  return fields(data, 1, 0n)[0]!;
}

/** Decode Plutus `Bool`: `Constr 0 []` as `false`, `Constr 1 []` as `true`. */
export function bool(data: PlutusJson): boolean {
  const value = data !== null && typeof data === "object" && data.constructor === 1n;
  fields(data, 0, value ? 1n : 0n);
  return value;
}

/** Decode a Plutus integer into a JavaScript safe integer. */
export function integer(data: PlutusJson): number {
  if (
    data === null ||
    typeof data !== "object" ||
    typeof data.int !== "bigint" ||
    data.int < MIN_SAFE_BIGINT ||
    data.int > MAX_SAFE_BIGINT
  ) {
    throw malformed("a safe integer");
  }
  return Number(data.int);
}

/** Decode a non-negative Plutus integer into a safe integer. */
export function nonNegativeInt(data: PlutusJson): number {
  const value = integer(data);
  if (value < 0) throw malformed("a non-negative integer");
  return value;
}

/** Decode a strictly positive Plutus integer into a safe integer. */
export function positiveInt(data: PlutusJson): number {
  const value = integer(data);
  if (value < 1) throw malformed("a positive integer");
  return value;
}

/** Decode a non-negative lovelace amount as `bigint`. */
export function lovelace(data: PlutusJson): bigint {
  if (
    data === null ||
    typeof data !== "object" ||
    typeof data.int !== "bigint" ||
    data.int < 0n
  ) {
    throw malformed("an amount of lovelace");
  }
  return data.int;
}

/** Decode a Plutus byte string as lowercase hex. */
export function bytes(data: PlutusJson): string {
  if (
    data === null ||
    typeof data !== "object" ||
    typeof data.bytes !== "string" ||
    data.bytes.length % 2 !== 0 ||
    !HEX_RE.test(data.bytes)
  ) {
    throw malformed("bytes");
  }
  return data.bytes.toLowerCase();
}

/** Decode a 28-byte Plutus hash in lowercase hex. */
export function hash(data: PlutusJson): string {
  const value = bytes(data);
  if (value.length !== 56) throw malformed("a 28-byte hash");
  return value;
}

/** Decode a Plutus byte string as strict UTF-8 text. */
export function utf8Text(data: PlutusJson): string {
  return hexToUtf8(bytes(data));
}

/**
 * Decode a Plutus byte string for display while preserving exact raw hex so
 * arbitrary on-chain bytes (spec/campaign.md) round-trip without corruption.
 */
export function decodeTextBytes(data: PlutusJson): {
  text: string;
  rawHex: string;
  validUtf8: boolean;
} {
  const rawHex = bytes(data);
  const raw = hexToBytes(rawHex);
  try {
    const text = utf8Decoder.decode(raw);
    if (utf8ToHex(text) === rawHex) {
      return { text, rawHex, validUtf8: true };
    }
  } catch {
    // Fall through to lossy display text while preserving rawHex.
  }
  return {
    text: utf8LossyDecoder.decode(raw),
    rawHex,
    validUtf8: false,
  };
}

function decodeCredential(data: PlutusJson): { isScript: boolean; value: string } {
  const isScript = data !== null && typeof data === "object" && data.constructor === 1n;
  return { isScript, value: hash(fields(data, 1, isScript ? 1n : 0n)[0]!) };
}

/** Decode a Plutus `Address` into bech32. Pointer stake credentials are refused. */
export function decodeAddress(data: PlutusJson, networkId: 0 | 1): string {
  const [payment, stake] = fields(data, 2);
  const pay = decodeCredential(payment!);
  const inline = option(stake!);
  const staking = inline !== null ? decodeCredential(fields(inline, 1, 0n)[0]!) : null;
  const build = pay.isScript ? scriptAddress : pubKeyAddress;
  return serializeAddressObj(
    build(pay.value, staking?.value, staking?.isScript),
    networkId,
  );
}

/** Decode a Plutus `Address` requiring a verification-key payment credential. */
export function decodeKeyAddress(data: PlutusJson, networkId: 0 | 1): string {
  const [payment, stake] = fields(data, 2);
  const pay = decodeCredential(payment!);
  if (pay.isScript) throw malformed("a key address");
  const inline = option(stake!);
  const staking = inline !== null ? decodeCredential(fields(inline, 1, 0n)[0]!) : null;
  return serializeAddressObj(
    pubKeyAddress(pay.value, staking?.value, staking?.isScript),
    networkId,
  );
}
