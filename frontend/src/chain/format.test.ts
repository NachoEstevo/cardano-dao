import { describe, expect, it } from "vitest";

import {
  computeProtocolFee,
  formatAda,
  formatFeePercent,
  formatUtcDateTime,
  getWorkedMilestones,
  LOVELACE_PER_ADA,
  parseAdaToLovelace,
  parseUtcDateTimeLocal,
  sanitizeOnChainText,
  shortenAddress,
  toUtcDateTimeLocalValue,
  utf8ByteLength,
  WORKED_EXAMPLE_OUTCOMES,
} from "./format";

describe("ADA formatting and worked example math", () => {
  it("formats lovelace exactly using bigint arithmetic", () => {
    expect(formatAda(0n)).toBe("0 tADA");
    expect(formatAda(1_000_000n)).toBe("1 tADA");
    expect(formatAda(1_000_000_000n)).toBe("1,000 tADA");
    expect(formatAda(1_234_567n)).toBe("1.234567 tADA");
    expect(formatAda(2_500_000n, { unit: "ADA" })).toBe("2.5 ADA");
    expect(formatAda(250_000_000n, { nonBreakingSpace: true })).toBe("250\u00A0tADA");
  });

  it("shortens long bech32 addresses while leaving short strings intact", () => {
    const addr =
      "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp";
    expect(shortenAddress(addr)).toBe("addr_test1qz...wq2ytjqp");
    expect(shortenAddress("addr_test1short")).toBe("addr_test1short");
  });

  it("computes the 2% protocol fee and zeroes fees below 2 ADA per spec", () => {
    expect(computeProtocolFee(300n * LOVELACE_PER_ADA)).toBe(6n * LOVELACE_PER_ADA);
    expect(computeProtocolFee(700n * LOVELACE_PER_ADA)).toBe(14n * LOVELACE_PER_ADA);
    // 2% of 99 ADA is 1.98 ADA, which is below the 2 ADA minimum output rule
    expect(computeProtocolFee(99n * LOVELACE_PER_ADA)).toBe(0n);
    // 2% of 100 ADA is exactly 2 ADA
    expect(computeProtocolFee(100n * LOVELACE_PER_ADA)).toBe(2n * LOVELACE_PER_ADA);
  });

  it("matches Milestone 1 and Milestone 2 payouts from spec/campaign.md", () => {
    const [m1, m2] = getWorkedMilestones();
    expect(m1?.grossLovelace).toBe(300n * LOVELACE_PER_ADA);
    expect(m1?.developerLovelace).toBe(294n * LOVELACE_PER_ADA);
    expect(m1?.protocolFeeLovelace).toBe(6n * LOVELACE_PER_ADA);

    expect(m2?.grossLovelace).toBe(700n * LOVELACE_PER_ADA);
    expect(m2?.developerLovelace).toBe(686n * LOVELACE_PER_ADA);
    expect(m2?.protocolFeeLovelace).toBe(14n * LOVELACE_PER_ADA);
  });

  it("matches all four worked-example outcomes in spec/campaign.md exactly", () => {
    const byId = Object.fromEntries(WORKED_EXAMPLE_OUTCOMES.map((o) => [o.id, o]));

    expect(byId["funding-shortfall"]).toMatchObject({
      developerLovelace: 0n,
      protocolLovelace: 0n,
      anaRefundLovelace: 250n * LOVELACE_PER_ADA,
      brunoRefundLovelace: 740n * LOVELACE_PER_ADA,
    });

    expect(byId["first-milestone-missed"]).toMatchObject({
      developerLovelace: 0n,
      protocolLovelace: 0n,
      anaRefundLovelace: 250n * LOVELACE_PER_ADA,
      brunoRefundLovelace: 750n * LOVELACE_PER_ADA,
    });

    expect(byId["second-milestone-missed"]).toMatchObject({
      developerLovelace: 294n * LOVELACE_PER_ADA,
      protocolLovelace: 6n * LOVELACE_PER_ADA,
      anaRefundLovelace: 175n * LOVELACE_PER_ADA,
      brunoRefundLovelace: 525n * LOVELACE_PER_ADA,
    });

    expect(byId["both-paid"]).toMatchObject({
      developerLovelace: 980n * LOVELACE_PER_ADA,
      protocolLovelace: 20n * LOVELACE_PER_ADA,
      anaRefundLovelace: 0n,
      brunoRefundLovelace: 0n,
    });

    // Conservation invariant: every lovelace pooled goes to developer, protocol, or refunds.
    for (const outcome of WORKED_EXAMPLE_OUTCOMES) {
      const distributed =
        outcome.developerLovelace +
        outcome.protocolLovelace +
        outcome.anaRefundLovelace +
        outcome.brunoRefundLovelace;
      expect(distributed).toBe(outcome.totalPooledLovelace);
    }
  });

  it("formats UTC dates, fee percentages, UTF-8 byte lengths, and parses exact ADA amounts", () => {
    expect(formatUtcDateTime(Date.UTC(2026, 11, 20, 14, 30))).toBe("2026-12-20 14:30 UTC");
    expect(toUtcDateTimeLocalValue(Date.UTC(2026, 11, 20, 14, 30))).toBe("2026-12-20T14:30");
    expect(parseUtcDateTimeLocal("2026-12-20T14:30")).toBe(Date.UTC(2026, 11, 20, 14, 30));
    expect(parseUtcDateTimeLocal("not-a-date")).toBeNull();

    expect(formatFeePercent(200)).toBe("2%");
    expect(formatFeePercent(125)).toBe("1.25%");
    expect(formatFeePercent(0)).toBe("0%");

    expect(utf8ByteLength("abc")).toBe(3);
    expect(utf8ByteLength("é")).toBe(2);

    expect(parseAdaToLovelace("2")).toBe(2_000_000n);
    expect(parseAdaToLovelace("10.5")).toBe(10_500_000n);
    expect(parseAdaToLovelace("0.123456")).toBe(123_456n);
    expect(parseAdaToLovelace("1.1234567")).toBeNull();
    expect(parseAdaToLovelace("-5")).toBeNull();
    expect(parseAdaToLovelace("")).toBeNull();
  });

  it("sanitizes BiDi override and control characters from untrusted on-chain text", () => {
    expect(sanitizeOnChainText("Clean title \u202Espoof\u0007")).toBe("Clean title spoof");
    expect(sanitizeOnChainText("Line 1\nLine 2")).toBe("Line 1\nLine 2");
  });
});
