import { describe, expect, it } from "vitest";
import {
  decodeCosignEnvelope, decodeCosignFragment, encodeCosignEnvelope, encodeCosignFragment,
  MAX_COSIGN_FRAGMENT_CHARS, MAX_COSIGN_TX_BYTES,
} from "./cosign.js";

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
