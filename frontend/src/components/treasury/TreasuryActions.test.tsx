import { pubKeyAddress, serializeAddressObj, serializeData } from "@meshsdk/core";
import {
  type LiveTreasury, type Treasury, type TreasuryProtocol,
  joinTreasury, openTreasury, proposeInvoice, resolveInvoice, treasuryDatum, voteOnInvoice,
} from "cardao-build-off-chain";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { treasurySummary } from "../../chain/treasuries";
import type { UseWalletResult } from "../../wallet/useWallet";
import { OpenTreasury } from "./OpenTreasury";
import { TreasuryActions } from "./TreasuryActions";
import type { TreasuryWalletProps } from "./TreasuryTransaction";

const key = (n: number) => n.toString(16).padStart(56, "0");
const address = (n: number) => serializeAddressObj(pubKeyAddress(key(n)), 0);
const terms = {
  name: "Integration", purpose: "Maintenance", offer: "Installation",
  members: [{ refundTo: address(1), units: 25 }, { refundTo: address(2), units: 75 }],
  unitPrice: 1_000_000n, price: 20_000_000n, maxInvoice: 15_000_000n, spendLimit: 25_000_000n,
  fundingDeadline: 500_000, voteWindow: 120_000, closesAt: 2_000_000,
};
const funding = openTreasury(terms, 0, 1);
const active = joinTreasury(funding, key(2), 100);
const voting = proposeInvoice(active, {
  proposer: key(1), recipient: address(4), title: "Build", evidence: "Public report", amount: 5_000_000n,
}, 101, 102);

function props(nowMs: number, keys: number[]): TreasuryWalletProps {
  const session = keys.length ? {
    expectedNetwork: "preprod", networkId: 0, networkMagic: 1, address: address(9),
    paymentKeyHash: key(9), paymentKeyHashes: keys.map(key),
  } : null;
  return {
    protocol: {} as TreasuryProtocol, nowMs,
    providerPlan: { kind: "koios-proxy", network: "preprod", transport: "koios", endpoint: "/chain", label: "", detail: "" },
    wallet: { session } as UseWalletResult, onOpenWalletDialog() {}, onRefresh() {},
  };
}

async function actions(treasury: Treasury, nowMs: number, ...keys: number[]) {
  const summary = await treasurySummary(treasury);
  const unit = "a".repeat(120);
  const live: LiveTreasury = {
    treasury, id: unit.slice(56), unit, lovelace: summary.balance,
    utxo: {
      input: { txHash: "f".repeat(64), outputIndex: 0 },
      output: {
        address: address(5), plutusData: serializeData(treasuryDatum(treasury)),
        amount: [{ unit, quantity: "1" }, { unit: "lovelace", quantity: String(summary.balance) }],
      },
    },
  };
  return renderToStaticMarkup(<TreasuryActions {...props(nowMs, keys)} live={live} summary={summary} />);
}

it("starts the original club's one and three units with valid suggested deposits", () => {
  const team = terms.members.map((member, i) => ({ ...member, units: i === 0 ? 1 : 3 }));
  const html = renderToStaticMarkup(<OpenTreasury {...props(0, [])} suggestedMembers={team} />);
  expect(html).toContain("25 tADA deposit");
  expect(html).toContain("75 tADA deposit");
  expect(html).toContain("75 tADA of 100 tADA");
});

it("keeps earlier teammates editable and explains why deposits need new consent", () => {
  const html = renderToStaticMarkup(<OpenTreasury {...props(0, [])} suggestedMembers={terms.members} />);
  expect(html).toContain(address(1));
  expect(html).toContain(address(2));
  expect(html).toContain("Make member 2 founder");
  expect(html).toContain("No funds or consent carry over");
  expect(html).toContain("75 tADA of 100 tADA");
  expect(html).toContain("Connect the founder");
});

it("only offers the unjoined HD key a deposit, then switches to refunds at the deadline", async () => {
  expect(await actions(funding, 100)).toContain("Connect an invited wallet");
  const html = await actions(funding, 100, 1, 2);
  expect(html).toContain("Review deposit · 75 tADA");
  expect(html).not.toContain("Review deposit · 25 tADA");
  expect(html).not.toContain("Review purchase");
  const refund = await actions(funding, terms.fundingDeadline, 3);
  expect(refund).toContain("Review refunds");
  expect(refund).not.toContain("Review deposit");
});

it("distinguishes buying from member proposals and keeps public actions visible when disconnected", async () => {
  expect(await actions(active, 200)).toContain("Connect a wallet to buy");
  const buyer = await actions(active, 200, 3);
  expect(buyer).toContain("Review purchase · 20 tADA");
  expect(buyer).toContain("no membership or automatic refund");
  expect(buyer).not.toContain("Review invoice");
  const member = await actions(active, 200, 2);
  expect(member).toContain("Buy from your own treasury");
  expect(member).toContain("Public evidence");
  expect(member).toContain("Review invoice");
  expect(await actions(active, terms.closesAt - terms.voteWindow, 2)).not.toContain("Review invoice");
});

it("offers a replacement vote, allows concurrent sales, then requires a resolution before settlement", async () => {
  const voted = voteOnInvoice(voting, key(2), true, 150);
  const html = await actions(voted, 160, 2);
  expect(html).toContain("Change vote to NO");
  expect(html).not.toContain("Change vote to YES");
  expect(html).toContain("Review purchase");
  expect(html).not.toContain("Review invoice");
  const closed = await actions(voted, terms.closesAt, 3);
  expect(closed).toContain("Review resolution");
  expect(closed).not.toContain("Review purchase");
  expect(closed).not.toContain("Review settlement");
  expect(await actions(active, terms.closesAt, 3)).toContain("Review settlement");
});

it("offers a GitHub file check before approval and keeps a no vote available", async () => {
  const invoice = proposeInvoice(active, {
    proposer: key(1), recipient: address(4), title: "Build", amount: 5_000_000n,
    evidence: "https://github.com/team/project/blob/abcde/README.md",
  }, 101, 102);
  const html = await actions(invoice, 200, 1);
  expect(html).toContain("Check file on GitHub");
  expect(html).toMatch(/<button[^>]*disabled[^>]*>Vote YES<\/button>/);
  expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Vote NO<\/button>/);
});

it("prevents another sale at the receipts cap and preserves the unused proposal key after rejection", async () => {
  const rejected = resolveInvoice(voting, voting.pending!.voteClose);
  expect(await actions(rejected, 200_000, 1)).not.toContain("Review invoice");
  const html = await actions({ ...rejected, sales: 5_000_000 }, 200_000, 1, 2);
  expect(html).toContain("Review invoice");
  expect(html).toContain("Another sale would exceed");
  expect(html).not.toContain("Review purchase");
});
