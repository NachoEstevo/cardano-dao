import { describe, expect, it } from "vitest";

import { mapChainError } from "./errors";

describe("wallet and chain error mapper", () => {
  it("explains a refund that is due locally while the indexer has an older block", () => {
    expect(mapChainError(Object.assign(new Error("Refund is not due yet"), { code: "REFUND_NOT_DUE_ON_CHAIN" })).kind).toBe("refund-not-due");
  });

  it("maps CIP-30 user declined errors", () => {
    expect(mapChainError({ code: 2, info: "User declined to sign the transaction." }).kind).toBe(
      "user-declined",
    );
    expect(mapChainError({ code: -3, info: "Request refused" }).kind).toBe("user-declined");
  });

  it("maps insufficient balance errors from Mesh and wallets", () => {
    expect(mapChainError({ code: "INSUFFICIENT_FUNDS", message: "missing lovelace" }).kind).toBe(
      "insufficient-balance",
    );
    expect(mapChainError(new Error("UTxO Balance Insufficient")).kind).toBe(
      "insufficient-balance",
    );
  });

  it("maps missing collateral errors", () => {
    expect(mapChainError({ code: "INSUFFICIENT_COLLATERAL", message: "none" }).kind).toBe(
      "missing-collateral",
    );
    expect(mapChainError(new Error("No collateral set in wallet")).kind).toBe(
      "missing-collateral",
    );
  });

  it("maps wrong network errors", () => {
    expect(mapChainError({ code: "NETWORK_MISMATCH", message: "mainnet vs preprod" }).kind).toBe(
      "wrong-network",
    );
    expect(mapChainError(new Error("Wallet is on a different test network")).kind).toBe(
      "wrong-network",
    );
  });

  it("maps provider unreachable and HTTP failures without echoing raw URLs", () => {
    const mapped = mapChainError(
      new Error("Failed to fetch https://secret123.cardano-preprod.blockfrost-m1.demeter.run/api/v0"),
    );
    expect(mapped.kind).toBe("provider-unreachable");
    expect(mapped.message).not.toContain("secret123");
    expect(mapped.action).not.toContain("secret123");
  });

  it("maps expired transaction and stale UTxO errors", () => {
    expect(mapChainError(new Error("OutsideValidityIntervalUTxO")).kind).toBe(
      "expired-transaction",
    );
    expect(mapChainError({ code: "CONFIRM_TIMEOUT", message: "timed out" }).kind).toBe(
      "expired-transaction",
    );
    expect(mapChainError({ code: "UTXO_NOT_FOUND", message: "spent" }).kind).toBe("stale-utxo");
    expect(mapChainError(new Error("BadInputsUTxO")).kind).toBe("stale-utxo");
  });

  it("maps Blockfrost 403/402 project_id rejections cleanly", () => {
    const mapped = mapChainError({ status: 403, message: "Invalid project token." });
    expect(mapped.kind).toBe("provider-unreachable");
    expect(mapped.title).toMatch(/key rejected/i);
    expect(mapped.action).toMatch(/Blockfrost project_id/i);
  });
});
