import {
  backVenture, buyFromVenture, deliverVenture, encodeVentureDatum, openVenture, resolveVenture,
  voteOnVenture, type Venture, type VentureTerms,
} from "cardao-build-off-chain";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import { reviewEvidence } from "../../chain/evidenceReview";
import { address, key, wallet } from "../../chain/memberWallet.fixture";
import * as chainRead from "../../chain/useChainRead";
import { ventureSummary } from "../../chain/ventures";
import * as evidence from "../campaign/EvidenceReview";
import { OpenVenture } from "./OpenVenture";
import { VentureActions } from "./VentureActions";
import type { VentureWalletProps } from "./VentureTransaction";

const now = Date.UTC(2027, 0, 1);
const rules = { open: true, minQuorum: 2, maxContributors: 7, fee: 200, feeTo: address(15) };
const terms: VentureTerms = {
  title: "Reports", brief: "Export CSV", developer: address(1), goal: 5, minimumYes: 4, quorum: 2,
  fundingDeadline: now + 300_000, deliveryDeadline: now + 600_000, voteClose: now + 900_000,
  unitPrice: 25_000_000n, offer: "One report · Contact @reports", price: 100_000_000n,
  perSale: 40_000_000n, saleWindow: 120_000, fee: 200, feeTo: rules.feeTo,
};
const opened = openVenture(terms, rules, now, now + 1);
const backing = backVenture(opened, address(2), 1, now + 2);
const funded = backVenture(backVenture(backing, address(3), 3, now + 3), address(4), 1, now + 4);
const delivered = deliverVenture(funded, "CSV download", now + 5);
const voted = voteOnVenture(delivered, key(2), true, now + 6);
const approved = voteOnVenture(voted, key(3), true, now + 7);
const sales = resolveVenture(approved, terms.voteClose, terms.voteClose + 1).next!;

function props(nowMs: number, keys: number[]): VentureWalletProps {
  const session = keys.length ? { ...wallet(9).session, paymentKeyHashes: keys.map(key) } : null;
  return {
    nowMs, onOpenWalletDialog: vi.fn(), onRefresh: vi.fn(),
    protocol: {
      kind: "venture", scriptCbor: "", scriptHash: key(12), policyId: key(12), address: address(12), networkId: 0,
      settings: { policyId: key(14), tokenName: "ab", address: address(14) },
    },
    providerPlan: { kind: "koios-proxy", network: "preprod", transport: "koios", endpoint: "/chain", label: "", detail: "" },
    wallet: {
      session, wallets: [], status: session ? "connected" : "idle", error: null, refreshWallets: vi.fn(),
      connect: vi.fn(), disconnect: vi.fn(), refreshSession: vi.fn(), clearError: vi.fn(),
    },
  };
}

async function actions(venture: Venture, at: number, ...keys: number[]) {
  const summary = await ventureSummary(venture);
  const base = props(at, keys);
  const id = "ab".repeat(32);
  const unit = base.protocol.policyId + id;
  const utxo = {
    input: { txHash: "cc".repeat(32), outputIndex: 0 },
    output: {
      address: base.protocol.address, plutusData: encodeVentureDatum(venture),
      amount: [{ unit, quantity: "1" }, { unit: "lovelace", quantity: String(summary.balance) }],
    },
  };
  const live = { id, unit, utxo, venture, lovelace: summary.balance };
  return renderToStaticMarkup(<VentureActions {...base} live={live} summary={summary} />);
}

afterEach(() => { vi.restoreAllMocks(); });

it("shows the public example budget, UTC deadlines and connected developer without editable payment destinations", () => {
  const data = { rules: { ...rules }, reserve: 15_000_000n };
  vi.spyOn(chainRead, "useChainRead").mockReturnValue({
    result: { status: "ready", data }, refresh: vi.fn(), loading: false, refreshing: false, lastData: data,
  });
  const html = renderToStaticMarkup(<OpenVenture {...props(now, [9])} />);
  for (const text of ["125 tADA", "100 tADA", "98 tADA", "2 tADA", "60 tADA", "40 tADA", "15 tADA",
    "2027-01-08T00:00", "2027-01-22T00:00", "2027-01-29T00:00", address(9), "Review project and fee"]) {
    expect(html).toContain(text);
  }
  expect(html).not.toMatch(/name="(developer|feeTo|quorum)"/);
  expect(renderToStaticMarkup(<OpenVenture {...props(now, [])} />)).toContain("Connect the developer wallet");
  data.rules.open = false;
  expect(renderToStaticMarkup(<OpenVenture {...props(now, [9])} />)).not.toContain("Review project and fee");
});

it("uses the connected refund address and excludes developer or previous deposits across HD keys", async () => {
  const html = await actions(opened, now, 9);
  expect(html).toContain(address(9));
  expect(html).toContain("Review deposit · 25 tADA");
  expect(html).toContain('value="4"');
  expect(html).not.toContain('value="5"');
  expect(html).toMatch(/type="checkbox" required/);
  expect(await actions(opened, now, 1)).not.toContain("Review deposit");
  expect(await actions(backing, now, 2)).not.toContain("Review deposit");
  expect(await actions(funded, now, 1)).toContain("Review delivery");
  expect(await actions(funded, now, 2)).not.toContain("Review delivery");
});

it("lets every funded HD key vote separately and only offers changes to confirmed ballots", async () => {
  const html = await actions(voted, now, 2, 3);
  expect(html).toContain("Change vote to NO");
  expect(html).not.toContain("Change vote to YES");
  expect(html).toContain("Vote YES");
  expect(html).toContain(address(2));
  expect(html).toContain(address(3));
  expect(html).not.toContain(address(4));
  expect(html).toContain("75 tADA");
  expect(await actions(voted, now, 9)).not.toContain("Vote YES");
});

it("blocks approval and purchase for a missing GitHub file without blocking NO", async () => {
  const link = "https://github.com/org/repo/blob/123abc/report.md";
  const project = { ...delivered, evidence: link };
  expect(await actions(project, now, 2)).toContain("Check file on GitHub");
  vi.spyOn(evidence, "useEvidenceReview").mockImplementation((text, scope) => ({
    ...reviewEvidence(text, scope, { text, scope, status: "missing" }), verify: vi.fn(), confirm: vi.fn(),
  }));
  const html = await actions(project, now, 2);
  expect(html).toMatch(/<button[^>]*disabled[^>]*>Vote YES/);
  expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Vote NO/);
  expect(await actions({ ...sales, evidence: link }, terms.voteClose + 2, 9))
    .toMatch(/<button[^>]*disabled[^>]*>Review purchase/);
});

it("keeps resolution and refunds available to outsiders at each deadline, even with unreadable text", async () => {
  expect(await actions(backing, terms.fundingDeadline, 9)).toContain("Review refunds");
  expect(await actions(funded, terms.deliveryDeadline, 9)).toContain("Review refunds");
  const unsafe = { ...delivered, evidence: "test\u202e" };
  expect(await actions(unsafe, now, 3)).toMatch(/<button(?![^>]*disabled)[^>]*>Vote NO/);
  expect(await actions(unsafe, terms.voteClose, 9)).toContain("Review refunds");
  expect(await actions(approved, terms.voteClose, 9)).toContain("Review resolution");
});

it("sells one service after approval, respects the sales cap and enables public settlement even without sales", async () => {
  const at = terms.voteClose + 2;
  const html = await actions(sales, at, 9);
  expect(html).toContain("Review purchase · 100 tADA");
  expect(html).toContain("Payment is final");
  expect(html).toContain("60 tADA");
  expect(html).toContain("40 tADA");
  expect(html).toMatch(/type="checkbox" required/);
  expect(await actions({ ...sales, sales: 1_000_000 }, at, 9)).not.toContain("Review purchase");
  const end = sales.salesClose!;
  expect(await actions(sales, end, 9)).toContain("There were no sales");
  const closed = await actions(buyFromVenture(sales, at).next, end, 9);
  expect(closed).toContain("Review settlement");
  expect(closed).toContain("40 tADA");
  expect(closed).not.toContain("Review purchase");
});
