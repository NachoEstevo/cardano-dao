import { core, type DataSignature } from "@meshsdk/core";
import { parseAddress, utf8ToHex } from "./datum.js";
import { getDeployment } from "./deployments.js";
import type { VentureHistory } from "./venture-receipt.js";

/** Supply local output from readActiveVentureHistory or readVentureReceipt.
 * Never accept a history object from the other party. */
export type ServicePurchase = { history: VentureHistory; saleTxHash: string };

const lifetimeMs = 10 * 60_000;
const maxResponseLength = 2304;
const maxInvitationLength = 2450;
const hash32 = /^[0-9a-f]{64}$/;
const hash28 = /^[0-9a-f]{56}$/;
const hexBytes = /^(?:[0-9a-f]{2})+$/;
const hex = core.HexBlob.fromBytes;

function checkTime(nowMs: number) {
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0) throw new Error("Invalid local time.");
}

function checkWindow(expiresAt: number, nowMs: number) {
  checkTime(nowMs);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= nowMs || expiresAt - lifetimeMs > nowMs) {
    throw new Error("This service request has expired or starts in the future.");
  }
}

function buildRequest({ history, saleTxHash }: ServicePurchase, expiresAt: number, nonce: string) {
  const policy = getDeployment("preprod")?.venture?.scriptHash;
  const { terms, sales, salesClose } = history.venture;
  const sellerAddress = parseAddress(terms.developer);
  const matches = history.events.filter(event => event.txHash === saleTxHash);
  const [sale] = matches;
  if (!policy || !hash28.test(policy) || !hash32.test(history.id) || !hash32.test(saleTxHash) ||
      sellerAddress?.networkId !== 0 || sellerAddress.payment.kind !== "key" ||
      salesClose === null || sales < 1 || matches.length !== 1 || sale.action !== "buy" ||
      !hash28.test(sale.buyer) || typeof sale.amount !== "bigint" || sale.amount <= 0n ||
      sale.amount !== terms.price) {
    throw new Error("Select one verified Preprod project purchase.");
  }
  const { buyer, amount } = sale;
  const seller = sellerAddress.payment.hash;
  const scope = [
    "Cardano Preprod", `Paid ${amount} lovelace`,
    `Project ${history.id}`, `Sale ${saleTxHash}`, `Seller ${seller}`, `Buyer ${buyer}`,
    `Policy ${policy}`, `Expires ${new Date(expiresAt).toISOString()}`, `Nonce ${nonce}`,
  ].join(" | ");
  return {
    text: `Rally v1 | Request one service only | ${scope}`,
    sellerText: `Rally v1 | Verify one buyer only | ${scope}`,
    nonce, details: { buyer, seller, amount, expiresAt },
  };
}

/** Keep this exact string locally until replaced, consumed or expired. */
export function createServiceChallenge(purchase: ServicePurchase, nowMs: number): string {
  checkTime(nowMs);
  const nonce = hex(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  return buildRequest(purchase, nowMs + lifetimeMs, nonce).text;
}

function checkedRequest(purchase: ServicePurchase, challenge: string, nowMs: number) {
  const suffix = typeof challenge === "string" && challenge.length <= 640 &&
    / \| Expires ([0-9T:.Z+-]{24,27}) \| Nonce ([0-9a-f]{64})$/.exec(challenge);
  if (!suffix) throw new Error("Invalid service request.");
  const expiresAt = Date.parse(suffix[1]);
  checkWindow(expiresAt, nowMs);
  const request = buildRequest(purchase, expiresAt, suffix[2]);
  if (challenge !== request.text) throw new Error("The request does not match this purchase.");
  return request;
}

/** Inspect a local challenge. Buyers must authenticate the seller with readServiceInvitation. */
export function readServiceChallenge(purchase: ServicePurchase, challenge: string, nowMs: number) {
  return checkedRequest(purchase, challenge, nowMs).details;
}

/** The seller signs a separate purpose even if both roles use the same key. */
export function sellerMessage(purchase: ServicePurchase, challenge: string, nowMs: number): string {
  return checkedRequest(purchase, challenge, nowMs).sellerText;
}

function signatureFields({ key, signature }: DataSignature): string {
  if (typeof key !== "string" || typeof signature !== "string" || key.length > 256 ||
      signature.length > 2048 || !hexBytes.test(key) || !hexBytes.test(signature)) {
    throw new Error("Invalid wallet response.");
  }
  return `${key}.${signature}`;
}

/** Pack only the two CIP-30 fields. The seller supplies the expected challenge separately. */
export function encodeServiceResponse(proof: DataSignature): string {
  const response = `Rally1.${signatureFields(proof)}`;
  if (response.length > maxResponseLength) throw new Error("Wallet response is too long.");
  return response;
}

// Read the small, flat COSE maps without losing repeated labels or re-encoding signed bytes.
function coseFields(encoded: core.HexBlob, labels: (bigint | string)[]) {
  const reader = new core.CborReader(encoded);
  const size = reader.readStartMap();
  if (size === null || size > labels.length) throw new Error("Unexpected COSE fields.");
  const state = core.Serialization.CborReaderState;
  const fields = new Map<bigint | string, bigint | core.HexBlob>();
  for (let i = 0; i < size; i++) {
    const label = reader.peekState() === state.TextString ? reader.readDefiniteLengthTextString() : reader.readInt();
    if (!labels.includes(label) || fields.has(label)) throw new Error("Invalid COSE label.");
    const value = reader.peekState() === state.ByteString ? hex(reader.readDefiniteLengthByteString()) : reader.readInt();
    fields.set(label, value);
  }
  reader.readEndMap();
  if (reader.getBytesRemaining()) throw new Error("Extra COSE fields.");
  return fields;
}

function verifyCose({ key, signature }: DataSignature, message: string, expectedKey: string): boolean {
  const fields = coseFields(core.HexBlob(key), [1n, 2n, 3n, -1n, -2n]);
  const x = fields.get(-2n);
  if (fields.get(1n) !== 1n || fields.get(3n) !== -8n || fields.get(-1n) !== 6n ||
      typeof x !== "string" || x.length !== 64) return false;
  const pub = core.Ed25519PublicKey.fromHex(core.Ed25519PublicKeyHex(x));
  if (pub.hash().hex() !== expectedKey) return false;

  const sign1 = new core.CborReader(core.HexBlob(signature));
  if (sign1.readStartArray() !== 4) return false;
  const protectedBytes = sign1.readDefiniteLengthByteString();
  const headers = coseFields(hex(protectedBytes), [1n, 4n, "address"]);
  const address = headers.get("address");
  if (headers.get(1n) !== -8n || typeof address !== "string") return false;
  const signer = parseAddress(core.Address.fromBytes(address).toBech32());
  if (signer?.networkId !== 0 || signer.payment.kind !== "key" || signer.payment.hash !== expectedKey) return false;

  // CIP-30 permits matching optional key IDs. Mesh 2.0.1 puts x only in protected kid.
  const kid = headers.get(4n);
  if (kid !== undefined && typeof kid !== "string") return false;
  if (kid !== fields.get(2n) && !(kid === x && !fields.has(2n))) return false;
  if (sign1.readStartMap() !== 1 || sign1.readDefiniteLengthTextString() !== "hashed" || sign1.readBoolean()) return false;
  sign1.readEndMap();
  const payload = sign1.readDefiniteLengthByteString();
  if (hex(payload) !== utf8ToHex(message)) return false;
  const proof = core.Ed25519Signature.fromBytes(sign1.readDefiniteLengthByteString());
  sign1.readEndArray();
  if (sign1.getBytesRemaining()) return false;
  const signed = new core.CborWriter().writeStartArray(4).writeTextString("Signature1")
    .writeByteString(protectedBytes).writeByteString(new Uint8Array()).writeByteString(payload).encodeAsHex();
  return pub.verify(proof, signed);
}

async function requireProof(proof: DataSignature, message: string, expectedKey: string, role: "buyer" | "seller") {
  await core.Crypto.ready();
  try {
    if (verifyCose(proof, message, expectedKey)) return;
  } catch {
    // Do not expose pasted data through decoder errors.
  }
  throw new Error(`The ${role} signature does not match this service request.`);
}

function invitationCode(expiresAt: number, nonce: string, proof: DataSignature) {
  return `RallyAsk1.${expiresAt}.${nonce}.${signatureFields(proof)}`;
}

/** Verify the seller's wallet result before sharing the private invitation. */
export async function createServiceInvitation(
  purchase: ServicePurchase, challenge: string, sellerSignature: DataSignature, nowMs: number,
): Promise<string> {
  const { sellerText, details, nonce } = checkedRequest(purchase, challenge, nowMs);
  const proof = { key: sellerSignature.key, signature: sellerSignature.signature };
  const code = invitationCode(details.expiresAt, nonce, proof);
  await requireProof(proof, sellerText, details.seller, "seller");
  return code;
}

/** Only return a signable challenge after authenticating the project's seller. */
export async function readServiceInvitation(purchase: ServicePurchase, code: string, nowMs: number) {
  if (typeof code !== "string" || code.length > maxInvitationLength) throw new Error("Invalid service invitation.");
  const [, expiry, nonce, key, signature] = code.split(".");
  const expiresAt = Number(expiry);
  const proof = { key, signature };
  if (!hash32.test(nonce) || invitationCode(expiresAt, nonce, proof) !== code) {
    throw new Error("Invalid service invitation.");
  }
  checkWindow(expiresAt, nowMs);
  const { text, sellerText, details } = buildRequest(purchase, expiresAt, nonce);
  await requireProof(proof, sellerText, details.seller, "seller");
  return { challenge: text, ...details };
}

/** Check against the seller's current local challenge. The caller must consume the sale once. */
export async function verifyServiceResponse(
  purchase: ServicePurchase, challenge: string, response: string, nowMs: number,
) {
  const details = readServiceChallenge(purchase, challenge, nowMs);
  if (typeof response !== "string" || response.length > maxResponseLength) throw new Error("Invalid service response.");
  const [, key, signature] = response.split(".");
  const proof = { key, signature };
  if (encodeServiceResponse(proof) !== response) throw new Error("Invalid service response.");
  await requireProof(proof, challenge, details.buyer, "buyer");
  return details;
}
