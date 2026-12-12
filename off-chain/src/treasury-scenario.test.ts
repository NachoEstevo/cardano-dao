import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { expect, it } from "vitest";

import { treasuryPayouts, treasuryScenario, type TreasuryTerms } from "./treasury.js";

const keys = ["aa", "bb"].map(byte => byte.repeat(28));
const terms: TreasuryTerms = {
  name: "Team", purpose: "Maintenance", offer: "Installation",
  members: keys.map((key, i) => ({ refundTo: serializeAddressObj(pubKeyAddress(key), 0), units: i ? 75 : 25 })),
  unitPrice: 1_000_000n, price: 20_000_000n, maxInvoice: 15_000_000n, spendLimit: 25_000_000n,
  fundingDeadline: 500_000, voteWindow: 120_000, closesAt: 2_000_000,
};

it("compares a fully funded term with the same spending and no sales, excluding the reserve", () => {
  expect(treasuryScenario(terms, 1, 10_000_000n)).toMatchObject({
    pool: 110_000_000n, shares: [27_500_000n, 82_500_000n], salesToCover: 1,
  });
  expect(treasuryScenario(terms, 0, 10_000_000n).shares).toEqual([22_500_000n, 67_500_000n]);
  expect(treasuryScenario(terms, 0, 0n).salesToCover).toBe(0);
  expect(treasuryScenario(terms, 1, 20_000_001n).salesToCover).toBe(2);
});

it("matches settlement to the last lovelace when the pool is indivisible", () => {
  const spent = 10_000_001n;
  const payouts = treasuryPayouts({
    terms, joined: [...keys].reverse(), sales: 1, spent, proposers: [keys[0]], pending: null,
  }, terms.closesAt);
  const { shares } = treasuryScenario(terms, 1, spent);
  expect(shares).toEqual([27_499_999n, 82_500_000n]);
  expect(shares).toEqual(payouts.slice(1).map(p => p.lovelace));
});

it("rejects invalid receipts and costs that cannot fit one proposal per member", () => {
  for (const sales of [-1, 1.5, 5_000_001]) expect(() => treasuryScenario(terms, sales, 0n)).toThrow();
  expect(treasuryScenario(terms, 5_000_000, 0n).gross).toBe(100_000_000_000_000n);
  for (const spent of [-1n, 1_999_999n, 25_000_001n]) expect(() => treasuryScenario(terms, 0, spent)).toThrow();
  const fixed = { ...terms, maxInvoice: 2_000_000n };
  expect(() => treasuryScenario(fixed, 0, 3_000_000n)).toThrow();
  expect(() => treasuryScenario(fixed, 0, 6_000_000n)).toThrow();
  expect(treasuryScenario(fixed, 0, 4_000_000n).pool).toBe(96_000_000n);
});
