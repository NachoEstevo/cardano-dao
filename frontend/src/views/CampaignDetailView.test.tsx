import { renderToStaticMarkup } from "react-dom/server";
import type { LiveCampaign } from "cardao-build-off-chain";
import { describe, expect, it } from "vitest";

import type { ProviderPlan } from "../chain/config";
import type { ResolvedProtocolState } from "../chain/protocol";
import {
  computeContributionBounds,
  computeContributionPreview,
  computeMilestoneSchedule,
  computeRefundPreview,
  validateEvidenceInput,
} from "../components/campaign/campaignViewModel";
import type { ConnectedWalletSession } from "../wallet/cip30";
import type { UseWalletResult } from "../wallet/useWallet";
import { CampaignDetailView } from "./CampaignDetailView";

const PLAN: ProviderPlan = {
  kind: "koios-proxy",
  network: "preprod",
  transport: "koios",
  endpoint: "http://localhost:5173/chain",
  label: "Koios public fallback",
  detail: "Public preprod Koios API",
};

const READY_PROTOCOL: ResolvedProtocolState = {
  status: "ready",
  network: "preprod",
  source: "session",
  protocol: {
    settings: { policyId: "bb".repeat(28), tokenName: "73657474696e6773", address: "addr_test1wsettings" },
    networkId: 0,
    scriptCbor: "46010100222499",
    scriptHash: "aa".repeat(28),
    policyId: "aa".repeat(28),
    address: "addr_test1wzexample",
  },
  settingsDeployment: null,
  hashVerification: { ok: true, scriptHash: "aa".repeat(28) },
};

const EMPTY_WALLET: UseWalletResult = {
  wallets: [],
  session: null,
  status: "idle",
  error: null,
  refreshWallets: () => {},
  connect: async () => false,
  disconnect: () => {},
  refreshSession: async () => {},
  clearError: () => {},
};

const NOW_MS = Date.UTC(2026, 11, 15, 12, 0);
const ANA_ADDR =
  "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp";
const BRUNO_ADDR =
  "addr_test1qq2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2a0101";

function buildFixture(opts: {
  anaUnits: number;
  brunoUnits: number;
  fundingDeadline: number;
  m1Deadline: number;
  m2Deadline: number;
  evidence?: string[];
}): LiveCampaign {
  const evidence = opts.evidence ?? [];
  const positions = [
    ...(opts.anaUnits > 0 ? [{ refundTo: ANA_ADDR, units: opts.anaUnits }] : []),
    ...(opts.brunoUnits > 0 ? [{ refundTo: BRUNO_ADDR, units: opts.brunoUnits }] : []),
  ];
  const sold = opts.anaUnits + opts.brunoUnits;
  const remainingRate =
    (evidence.length === 0 ? 3_000_000n : 0n) + (evidence.length <= 1 ? 7_000_000n : 0n);
  const reserve = 6_000_000n;
  const lovelace = reserve + BigInt(sold) * remainingRate;

  return {
    id: "44".repeat(32),
    unit: `${"aa".repeat(28)}${"44".repeat(32)}`,
    lovelace,
    utxo: {
      input: { txHash: "55".repeat(32), outputIndex: 0 },
      output: {
        address: "addr_test1wzexample",
        amount: [
          { unit: "lovelace", quantity: lovelace.toString() },
          { unit: `${"aa".repeat(28)}${"44".repeat(32)}`, quantity: "1" },
        ],
      },
    },
    campaign: {
      terms: {
        title: "Worked Example Campaign",
        brief: "Two milestones totaling 10 tADA per unit.",
        developer: ANA_ADDR,
        sponsor: BRUNO_ADDR,
        reserve,
        approvers: ["01".repeat(28), "02".repeat(28), "03".repeat(28)],
        quorum: 2,
        goal: 100,
        minimum: 10,
        fundingDeadline: opts.fundingDeadline,
        milestones: [
          { unitPrice: 3_000_000n, deadline: opts.m1Deadline },
          { unitPrice: 7_000_000n, deadline: opts.m2Deadline },
        ],
        fee: 200,
        feeTo: BRUNO_ADDR,
      },
      positions,
      evidence,
    },
  };
}

describe("CampaignDetailView and action previews", () => {
  it("computes contribution bounds, remainder override, and refund previews", () => {
    const funding = buildFixture({
      anaUnits: 95,
      brunoUnits: 0,
      fundingDeadline: NOW_MS + 86_400_000,
      m1Deadline: NOW_MS + 5 * 86_400_000,
      m2Deadline: NOW_MS + 10 * 86_400_000,
    });
    // Only 5 units remain, which is below minimum 10 -> must buy exact 5 remaining units.
    const bounds = computeContributionBounds(funding.campaign, BRUNO_ADDR);
    expect(bounds).toEqual({
      min: 5,
      max: 5,
      remainingUnits: 5,
      existingUnits: 0,
      mustBuyAllRemaining: true,
    });
    expect(computeContributionPreview(funding.campaign, 3, BRUNO_ADDR).ok).toBe(false);
    const valid = computeContributionPreview(funding.campaign, 5, BRUNO_ADDR);
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.preview.totalCostLovelace).toBe(50_000_000n);
      expect(valid.preview.fillsGoal).toBe(true);
    }
  });

  it("validates milestone evidence UTF-8 byte cap and rejects duplicates", () => {
    expect(validateEvidenceInput("", []).error).toMatch(/Enter a delivery/);
    expect(validateEvidenceInput("a".repeat(128), []).error).toBeNull();
    expect(validateEvidenceInput("a".repeat(129), []).error).toMatch(/129 UTF-8 bytes/);
    // 65 two-byte UTF-8 chars = 130 bytes > 128
    expect(validateEvidenceInput("é".repeat(65), []).bytes).toBe(130);
    expect(validateEvidenceInput("é".repeat(65), []).error).toMatch(/130 UTF-8 bytes/);
    expect(validateEvidenceInput("v1-release", ["v1-release"]).error).toMatch(/already recorded/);
  });

  it("computes exact milestone splits and proportional refund rows", () => {
    const activeAfterM1 = buildFixture({
      anaUnits: 25,
      brunoUnits: 75,
      fundingDeadline: NOW_MS - 10 * 86_400_000,
      m1Deadline: NOW_MS - 5 * 86_400_000,
      m2Deadline: NOW_MS + 5 * 86_400_000,
      evidence: ["https://example.org/m1"],
    });
    const schedule = computeMilestoneSchedule(activeAfterM1.campaign, NOW_MS);
    expect(schedule[0]?.status).toBe("paid");
    expect(schedule[0]?.developerLovelace).toBe(294_000_000n);
    expect(schedule[0]?.protocolFeeLovelace).toBe(6_000_000n);
    expect(schedule[1]?.status).toBe("next");
    expect(schedule[1]?.developerLovelace).toBe(686_000_000n);
    expect(schedule[1]?.protocolFeeLovelace).toBe(14_000_000n);

    const refund = computeRefundPreview(activeAfterM1.campaign);
    expect(refund.rows).toHaveLength(3);
    expect(refund.rows[0]?.lovelace).toBe(6_000_000n); // sponsor reserve
    expect(refund.rows[1]?.lovelace).toBe(175_000_000n); // Ana 25 * 7 tADA
    expect(refund.rows[2]?.lovelace).toBe(525_000_000n); // Bruno 75 * 7 tADA
  });

  const APPROVER_WALLET: UseWalletResult = {
    ...EMPTY_WALLET,
    status: "connected",
    session: {
      walletName: "Eternl",
      address: "addr_test1approver",
      addresses: ["addr_test1approver"],
      paymentKeyHash: "02".repeat(28),
      paymentKeyHashes: ["02".repeat(28)],
      balanceLovelace: 50_000_000n,
      isWrongNetwork: false,
    } as Partial<ConnectedWalletSession> as ConnectedWalletSession,
  };

  function render(live: LiveCampaign, wallet: UseWalletResult = EMPTY_WALLET, protocol = READY_PROTOCOL): string {
    return renderToStaticMarkup(
      <CampaignDetailView
        campaignId={live.id}
        providerPlan={PLAN}
        protocolState={protocol}
        protocolOverride={null}
        onApplyProtocolOverride={() => {}}
        wallet={wallet}
        onOpenWalletDialog={() => {}}
        initialLive={live}
        nowMs={NOW_MS}
      />,
    );
  }

  it("offers a club search after a paid milestone, even when the next refund is due", () => {
    const project = buildFixture({ anaUnits: 25, brunoUnits: 75, evidence: ["first delivery"],
      fundingDeadline: NOW_MS - 3_000, m1Deadline: NOW_MS - 2_000, m2Deadline: NOW_MS + 60_000 });
    const deployment = { ...READY_PROTOCOL, source: "registry" } as const;
    const label = "Find this project’s backer clubs";
    expect(render(project)).not.toContain(label);
    expect(render(project, EMPTY_WALLET, deployment)).toContain(label);
    project.campaign.terms.milestones[1]!.deadline = NOW_MS - 1_000;
    expect(render(project, EMPTY_WALLET, deployment)).toContain(label);
    project.campaign.evidence = [];
    expect(render(project, EMPTY_WALLET, deployment)).not.toContain(label);
  });

  it("shows what a contributor pays, and what comes back, before signing", () => {
    const html = render(
      buildFixture({
        anaUnits: 25,
        brunoUnits: 0,
        fundingDeadline: NOW_MS + 86_400_000,
        m1Deadline: NOW_MS + 5 * 86_400_000,
        m2Deadline: NOW_MS + 10 * 86_400_000,
      }),
    );
    expect(html).toContain("250 tADA");
    expect(html).toContain("raised of 1,000 tADA");
    expect(html).toContain("Contribute 100 tADA");
    expect(html).toContain("Opening signatures are unverified");
    expect(html).not.toContain("The sponsor signed.");
    expect(html).toContain("Back if nothing is paid");
    expect(html).toContain("Back if milestone 2 is missed");
    expect(html).toContain('aria-describedby="contribute-units-hint"');
    // Only the people who run the campaign can refund it early.
    expect(html).not.toContain("Refund everyone early");
  });

  it("checks opening signatures before a visitor can contribute on public Preprod", () => {
    const project = buildFixture({ anaUnits: 25, brunoUnits: 0, fundingDeadline: NOW_MS + 60_000,
      m1Deadline: NOW_MS + 120_000, m2Deadline: NOW_MS + 180_000 });
    const html = render(project, EMPTY_WALLET, { ...READY_PROTOCOL, source: "registry" });
    expect(html).toContain("Checking opening signatures");
    expect(html.indexOf("Checking opening signatures")).toBeLessThan(html.indexOf("Units to buy"));
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled[^>]*>Contribute 100 tADA/);
  });

  it("offers the next payment only to the people who run the campaign", () => {
    const active = buildFixture({
      anaUnits: 25,
      brunoUnits: 75,
      fundingDeadline: NOW_MS - 10 * 86_400_000,
      m1Deadline: NOW_MS + 5 * 86_400_000,
      m2Deadline: NOW_MS + 10 * 86_400_000,
    });

    const visitor = render(active);
    expect(visitor).toContain("2 of 3 approvers pay for it once it is delivered.");
    expect(visitor).not.toContain("<form");

    const approver = render(active, APPROVER_WALLET, { ...READY_PROTOCOL, source: "registry" });
    expect(approver).toContain("Checking opening signatures");
    expect(approver).not.toMatch(/<input id="pay-evidence-input"[^>]*disabled/);
    expect(approver).toContain("Pay milestone 1");
    expect(approver).toContain("Refund everyone early");
    expect(approver).toContain("Which 2 approvers sign?");
    expect(approver).toContain("<fieldset");
    expect(approver).toContain('aria-describedby="pay-evidence-hint pay-evidence-counter"');
    expect(approver).toContain("294 tADA");
    expect(approver).toContain("6 tADA");
  });

  it("lets anyone send a refund that is due, and lists who gets what", () => {
    const html = render(
      buildFixture({
        anaUnits: 25,
        brunoUnits: 75,
        fundingDeadline: NOW_MS - 10 * 86_400_000,
        m1Deadline: NOW_MS - 1_000,
        m2Deadline: NOW_MS + 10 * 86_400_000,
      }),
      EMPTY_WALLET,
      { ...READY_PROTOCOL, source: "registry" },
    );
    expect(html).toContain("Checking opening signatures");
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Review refund and fee/);
    expect(html).toContain("Refund due");
    expect(html).toContain("Review refund and fee");
    expect(html).toContain("Network fee you pay");
    expect(html).not.toContain("Your refund is");
    expect(html).toContain("Back to 2 contributors");
    expect(html).toContain("Reserve back to the sponsor");
    expect(html).toContain("250 tADA");
    expect(html).toContain("750 tADA");
  });
  it("shows each backer only their own recoverable amount after a partial delivery", () => {
    const live = buildFixture({ anaUnits: 25, brunoUnits: 75, evidence: ["first delivery"],
      fundingDeadline: NOW_MS - 3_000, m1Deadline: NOW_MS - 2_000, m2Deadline: NOW_MS - 1_000 });
    for (const [address, amount] of [[ANA_ADDR, "175"], [BRUNO_ADDR, "525"]]) {
      const wallet = { ...APPROVER_WALLET, session: { ...APPROVER_WALLET.session!, address: address!, addresses: [address!] } };
      expect(render(live, wallet)).toContain(`Your refund is ${amount} tADA.`);
    }
  });

});
