import { core, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";
import { decodeCosignEnvelope, decodeCosignFragment, encodeCosignEnvelope, encodeCosignFragment,
  MAX_COSIGN_FRAGMENT_CHARS, MAX_COSIGN_TX_BYTES, mergeCosignWitness } from "./cosign.js";

type TestSigner = {
  priv: core.Ed25519PrivateKey;
  pubHex: core.Ed25519PublicKeyHex;
  keyHash: string;
  address: string;
};

let approver1: TestSigner;
let approver2: TestSigner;

function makeSigner(seedByte: number): TestSigner {
  const seed = new Uint8Array(32).fill(seedByte);
  const priv = core.Ed25519PrivateKey.fromNormalBytes(seed);
  const pub = priv.toPublic();
  const keyHash = pub.hash().hex().toLowerCase();
  const address = serializeAddressObj(pubKeyAddress(keyHash), 0);
  return { priv, pubHex: pub.hex(), keyHash, address };
}

function signWitnessSet(txCbor: string, signer: TestSigner, tagged258 = true): string {
  const txHash = core.Transaction.fromCbor(core.TxCBOR(txCbor)).getId();
  const sig = signer.priv.sign(core.HexBlob(txHash));
  const vkeyHex = signer.pubHex;
  const sigHex = sig.hex();
  // Map { 0: [#6.258]([ [vkey(32B), sig(64B)] ]) }
  const tuple = `825820${vkeyHex}5840${sigHex}`;
  return tagged258 ? `a100d9010281${tuple}` : `a10081${tuple}`;
}

function rawBodyHex(txCbor: string): string {
  const body = core.readTransactionItems(txCbor).top.items[0]!;
  let hex = "";
  for (const b of body) hex += b.toString(16).padStart(2, "0");
  return hex;
}

beforeAll(async () => {
  await core.Crypto.ready();
  approver1 = makeSigner(1);
  approver2 = makeSigner(2);
});

describe("Cosign exchange payload codec", () => {
  it("round-trips minimal JSON envelopes and normalizes hex case", () => {
    const encoded = encodeCosignEnvelope({
      v: 1,
      network: "preprod",
      cbor: "84A40080018002000300A0F5F6",
    });
    expect(JSON.parse(encoded)).toEqual({
      v: 1,
      network: "preprod",
      cbor: "84a40080018002000300a0f5f6",
    });
    expect(decodeCosignEnvelope(encoded)).toEqual({
      v: 1,
      network: "preprod",
      cbor: "84a40080018002000300a0f5f6",
    });
    expect(
      decodeCosignEnvelope(
        encodeCosignEnvelope({ v: 1, network: "mainnet", cbor: "a0" }),
      ).network,
    ).toBe("mainnet");
    expect(
      decodeCosignEnvelope(
        encodeCosignEnvelope({ v: 1, network: "devnet", cbor: "a0" }),
      ).network,
    ).toBe("devnet");
  });

  it("rejects malformed envelopes, unknown keys, wrong versions, bad networks, and oversized payloads", () => {
    expect(() => decodeCosignEnvelope("")).toThrow();
    expect(() => decodeCosignEnvelope("not json")).toThrow();
    expect(() => decodeCosignEnvelope("[]")).toThrow();
    expect(() =>
      decodeCosignEnvelope(JSON.stringify({ v: 2, network: "preprod", cbor: "a0" })),
    ).toThrow(/version/i);
    expect(() =>
      decodeCosignEnvelope(JSON.stringify({ v: 1, network: "unknown", cbor: "a0" })),
    ).toThrow(/network/i);
    // Reject extra untrusted summary fields
    expect(() =>
      decodeCosignEnvelope(
        JSON.stringify({ v: 1, network: "preprod", cbor: "a0", summary: "Pay 10 ADA" }),
      ),
    ).toThrow(/exact keys/i);
    expect(() =>
      decodeCosignEnvelope(JSON.stringify({ v: 1, network: "preprod", cbor: "abc" })),
    ).toThrow(/hex/i);
    expect(() =>
      decodeCosignEnvelope(JSON.stringify({ v: 1, network: "preprod", cbor: "zzzz" })),
    ).toThrow(/hex/i);

    const tooLargeCbor = "aa".repeat(MAX_COSIGN_TX_BYTES + 1);
    expect(() =>
      encodeCosignEnvelope({ v: 1, network: "preprod", cbor: tooLargeCbor }),
    ).toThrow(/exceeds maximum/i);
    expect(() =>
      decodeCosignEnvelope(
        JSON.stringify({ v: 1, network: "preprod", cbor: tooLargeCbor }),
      ),
    ).toThrow(/exceeds maximum/i);
  });

  it("round-trips #cosign=<base64url> fragments across byte lengths without Buffer", () => {
    for (const hex of ["ab", "abcd", "abcdef", "00ff807f0102030405", "deadbeef".repeat(120)]) {
      const fragment = encodeCosignFragment(hex);
      expect(fragment.startsWith("#cosign=")).toBe(true);
      expect(fragment.slice("#cosign=".length)).not.toMatch(/[+/=]/);
      expect(decodeCosignFragment(fragment)).toBe(hex);
      expect(decodeCosignFragment(fragment.slice(1))).toBe(hex);
    }
  });

  it("rejects malformed and oversized URL fragments", () => {
    expect(() => decodeCosignFragment("")).toThrow();
    expect(() => decodeCosignFragment("#tx=abcd")).toThrow(/#cosign=/i);
    expect(() => decodeCosignFragment("#cosign=")).toThrow();
    expect(() => decodeCosignFragment("#cosign=abc+def")).toThrow(/unexpected character/i);
    expect(() => decodeCosignFragment("#cosign=abc=")).toThrow(/unexpected character/i);
    // Non-canonical trailing bits for 2-char base64url (low 4 bits must be 0)
    expect(() => decodeCosignFragment("#cosign=AB")).toThrow(/trailing bits/i);

    const oversizedHex = "ab".repeat(MAX_COSIGN_FRAGMENT_CHARS);
    expect(() => encodeCosignFragment(oversizedHex)).toThrow(/exceeding limit/i);
    expect(() => decodeCosignFragment(`#cosign=${"A".repeat(MAX_COSIGN_FRAGMENT_CHARS)}`)).toThrow(
      /exceeds limit/i,
    );
  });
});

describe("Fee payer witnesses", () => {
  it("preserves non-canonical CBOR body bytes and txHash across witness merges", async () => {
    // Hand-craft a minimal valid Conway tx whose body map puts key 2 (fee) before key 0 (inputs).
    const fakeTxId = "ab".repeat(32);
    const nonCanonicalBody =
      `a3` + // map(3)
      `021a00029810` + // key 2 (fee) = 170000
      `0081825820${fakeTxId}00` + // key 0 (inputs) = [[txId, 0]]
      `0180`; // key 1 (outputs) = []
    const nonCanonicalTx = `84${nonCanonicalBody}a0f5f6`;
    const origBody = rawBodyHex(nonCanonicalTx);
    const origHash = core.blake2b.hash(core.HexBlob(origBody), 32).toString().toLowerCase();

    const ws1 = signWitnessSet(nonCanonicalTx, approver1, false);
    const ws2 = signWitnessSet(nonCanonicalTx, approver2, true);
    const merged = await mergeCosignWitness(
      await mergeCosignWitness(nonCanonicalTx, ws1),
      ws2,
    );

    expect(rawBodyHex(merged)).toBe(origBody);
    expect(core.Transaction.fromCbor(core.TxCBOR(merged)).getId()).toBe(origHash);
    // Verify both signatures still validate against the untouched non-canonical body hash
    const vkeys = core.Transaction.fromCbor(core.TxCBOR(merged)).witnessSet().vkeys()!.values();
    expect(vkeys).toHaveLength(2);
    for (const vw of vkeys) {
      const ok = core.Ed25519PublicKey.fromHex(vw.vkey()).verify(
        core.Ed25519Signature.fromHex(vw.signature()),
        core.HexBlob(origHash),
      );
      expect(ok).toBe(true);
    }
  });
});
