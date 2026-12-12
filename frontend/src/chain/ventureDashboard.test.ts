import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import {
  backVenture, buyFromVenture, deliverVenture, openVenture, resolveVenture, type Venture, voteOnVenture,
} from "cardao-build-off-chain";
import { expect, it } from "vitest";
import { walletIdentity } from "../components/campaign/campaignRoles";
import { ventureSnapshot, ventureTasks } from "./ventureDashboard";
import { ventureDeadline, venturePhase } from "./ventures";

const key = (n: number) => n.toString(16).padStart(56, "a");
const address = (n: number) => serializeAddressObj(pubKeyAddress(key(n)), 0);
const rules = { open: true, maxContributors: 7, minQuorum: 1, fee: 200, feeTo: address(7) };
const terms = {
  title: "Report kit", brief: "Ship a CSV export", developer: address(4), goal: 5, unitPrice: 25_000_000n,
  minimumYes: 4, quorum: 2, fundingDeadline: 360_000, deliveryDeadline: 450_000, voteClose: 600_000,
  offer: "Report", price: 100_000_000n, perSale: 40_000_001n, saleWindow: 120_000, fee: 200, feeTo: address(7),
};
const one = backVenture(openVenture(terms, rules, 1, 5), address(1), 1, 6);
const full = backVenture(backVenture(one, address(2), 3, 7), address(3), 1, 8);
const voting = deliverVenture(full, "Release 1", 9);
const solo = voteOnVenture(voting, key(2), true, 10);
const approved = voteOnVenture(solo, key(1), true, 11);
const selling = resolveVenture(approved, terms.voteClose, terms.voteClose + 10).next!;
const sold = buyFromVenture(selling, 620_000).next;
const id = "ac".repeat(32);

async function task(venture: Venture, now: number, keys: number[], addresses: number[] = []) {
  const wallet = walletIdentity({
    address: address(9), addresses: addresses.map(address), paymentKeyHash: key(9),
    paymentKeyHashes: keys.map(n => key(n).toUpperCase()),
  });
  return ventureTasks([await ventureSnapshot({ id, venture })], wallet!, now)[0];
}

it("uses the actual next deadline and exposes refunds at the boundary", async () => {
  expect(venturePhase(one, terms.fundingDeadline - 1)).toBe("funding");
  expect(await task(one, terms.fundingDeadline, [1])).toMatchObject({
    refund: 25_000_000n, date: { label: "Available since", ms: terms.fundingDeadline },
  });
  expect(venturePhase(full, terms.fundingDeadline)).toBe("delivery");
  expect(await task(full, terms.fundingDeadline, [4])).toMatchObject({ title: "Submit delivery evidence", priority: 0 });
  expect(await task(full, terms.deliveryDeadline, [2])).toMatchObject({ refund: 75_000_000n });
  expect(await task(full, terms.deliveryDeadline, [4])).toMatchObject({ refund: 0n, detail: "Reserve · 15 tADA" });
  expect(ventureDeadline(solo)).toMatchObject({ ms: terms.voteClose });
});

it("recognizes a second key, leaves a missed vote refundable and combines only this account’s refunds", async () => {
  expect(await task(solo, 300, [5])).toBeUndefined();
  expect(await task(solo, 300, [1, 2])).toMatchObject({ title: "Review the delivery and vote", priority: 0 });
  expect(await task(solo, 300, [], [3])).toMatchObject({ title: "Connect a backer key to vote" });
  expect(await task(solo, 300, [2])).toMatchObject({ title: "Review or change your vote", priority: 2 });
  expect(await task(solo, terms.voteClose, [1, 2])).toMatchObject({ refund: 100_000_000n });
  expect(await task(approved, terms.voteClose, [1, 3])).toMatchObject({ refund: 25_000_000n });
  expect(await task(approved, terms.voteClose, [2])).toMatchObject({ refund: 0n });
});

it("separates sales from refunds and the developer’s reserve, including the last lovelace", async () => {
  const end = selling.salesClose!;
  expect(venturePhase(selling, end - 1)).toBe("sales");
  expect(await task(selling, end, [1])).toMatchObject({ detail: "Your sales share · 0 tADA" });
  expect(await task(sold, end, [1])).toMatchObject({ detail: "Your sales share · 10 tADA" });
  expect(await task(sold, end, [2])).toMatchObject({ detail: "Your sales share · 30.000001 tADA" });
  expect(await task(sold, end, [3])).toMatchObject({ title: "Refund sent at resolution", refund: 0n });
  expect(await task(sold, end, [4])).toMatchObject({ detail: "Reserve · 15 tADA" });
});
