import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import {
  buyFromTreasury, joinTreasury, openTreasury, proposeInvoice, resolveInvoice, voteOnInvoice,
} from "cardao-build-off-chain";
import { expect, it } from "vitest";

import { walletIdentity } from "../components/campaign/campaignRoles";
import { treasurySnapshot, treasuryTasks } from "./treasuryDashboard";

const key = (n: number) => n.toString(16).padStart(56, "a");
const address = (n: number) => serializeAddressObj(pubKeyAddress(key(n)), 0);
function wallet(keys: number[], addresses: number[] = []) {
  return walletIdentity({
    address: address(9), addresses: addresses.map(address),
    paymentKeyHash: key(9), paymentKeyHashes: keys.map(n => key(n).toUpperCase()),
  })!;
}
const terms = {
  name: "Integration", purpose: "Maintenance", offer: "Installation",
  members: [{ refundTo: address(1), units: 25 }, { refundTo: address(2), units: 75 }],
  unitPrice: 1_000_000n, price: 20_000_000n, maxInvoice: 15_000_000n, spendLimit: 25_000_000n,
  fundingDeadline: 500_000, voteWindow: 120_000, closesAt: 2_000_000,
};
const id = "ab".repeat(32);
const funding = openTreasury(terms, 0, 1);
const active = buyFromTreasury(joinTreasury(funding, key(2), 100), 101);
const voting = proposeInvoice(active, {
  proposer: key(1), recipient: address(3), title: "Build", evidence: "Public report", amount: 10_000_000n,
}, 102, 103);
const closed = voting.pending!.voteClose;
const approved = voteOnInvoice(voteOnInvoice(voting, key(1), true, 104), key(2), true, 105);

it("matches all invited keys locally and follows up only when this wallet has joined", async () => {
  const rows = [await treasurySnapshot({ id, treasury: funding })];
  expect(treasuryTasks(rows, wallet([7]), 100)).toEqual([]);
  expect(treasuryTasks(rows, wallet([1]), 100)[0]).toMatchObject({
    roles: ["Founder"], title: "Follow up with member 2", date: { ms: terms.fundingDeadline },
  });
  expect(treasuryTasks(rows, wallet([1, 2, 2], [2]), 100)).toMatchObject([{
    title: "Join the treasury", detail: "Deposit 75 tADA", priority: 0,
  }]);
  expect(treasuryTasks(rows, wallet([], [2]), 100)[0]?.title).toContain("Connect");
});

it("returns only actual deposits and the founder reserve when funding fails", async () => {
  const rows = [await treasurySnapshot({ id, treasury: funding })];
  expect(treasuryTasks(rows, wallet([1, 2]), terms.fundingDeadline)[0]).toMatchObject({
    detail: "Your refund · 25 tADA + 15 tADA reserve", priority: 1,
  });
  expect(treasuryTasks(rows, wallet([2]), terms.fundingDeadline)[0]?.detail).toContain("No deposit to refund");
});

it("prioritizes an uncast vote over a confirmed no and distinguishes payees from voters", async () => {
  const rows = [await treasurySnapshot({ id, treasury: voteOnInvoice(voting, key(2), false, 104) })];
  expect(treasuryTasks(rows, wallet([2]), closed - 1)[0]?.title).toBe("Review or change your vote");
  expect(treasuryTasks(rows, wallet([1, 2, 3]), closed - 1)[0]).toMatchObject({
    title: "Vote on the invoice", roles: ["Founder", "Member", "Payee"], priority: 0,
  });
  expect(treasuryTasks(rows, wallet([], [2]), closed - 1)[0]?.title).toBe("Connect a member key to vote");
  for (const payee of [wallet([3]), wallet([], [3])]) {
    expect(treasuryTasks(rows, payee, closed - 1)[0]).toMatchObject({
      title: "Track the invoice vote", detail: "Invoice · 10 tADA",
    });
    expect(treasuryTasks(rows, payee, closed)[0]?.detail).toContain("will not be paid");
  }
});

it("resolves before settlement and shows exact distributions only after expiry", async () => {
  const rows = [await treasurySnapshot({ id, treasury: approved })];
  expect(treasuryTasks(rows, wallet([3]), closed)[0]?.detail).toBe("Treasury pays 10 tADA on resolution");
  expect(treasuryTasks(rows, wallet([1]), terms.closesAt)[0]?.title).toBe("Resolve the invoice before settlement");
  const resolved = [await treasurySnapshot({ id, treasury: resolveInvoice(approved, closed) })];
  expect(treasuryTasks(resolved, wallet([3]), closed)).toEqual([]);
  expect(treasuryTasks(resolved, wallet([1]), terms.closesAt - 1)[0]?.detail).toContain("125 tADA");
  expect(treasuryTasks(resolved, wallet([1]), terms.closesAt)[0]).toMatchObject({
    title: "Settle the treasury", detail: "Your share · 27.5 tADA + 15 tADA reserve",
  });
  expect(treasuryTasks(resolved, wallet([1, 2], [2]), terms.closesAt)[0]?.detail)
    .toBe("Your share · 110 tADA + 15 tADA reserve");
});

it("ranks expiring votes and deposits before settlement and passive tracking", async () => {
  const later = openTreasury({ ...terms, fundingDeadline: 3_000_000, closesAt: 4_000_000 }, 0, 1);
  const operating = joinTreasury(later, key(2), 100);
  const proposal = proposeInvoice(operating, {
    proposer: key(1), recipient: address(3), title: "Docs", evidence: "Release", amount: 10_000_000n,
  }, terms.closesAt, terms.closesAt + 1);
  const rows = await Promise.all([operating, active, later, approved, proposal].map((treasury, n) =>
    treasurySnapshot({ id: String(n).repeat(64), treasury })));
  const tasks = treasuryTasks(rows, wallet([2]), terms.closesAt);
  expect(tasks.map(task => task.title)).toEqual([
    "Vote on the invoice", "Join the treasury", "Resolve the invoice before settlement", "Settle the treasury",
    "Track sales and invoices",
  ]);
});
