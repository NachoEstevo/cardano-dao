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

  it("renders Contribute panel while Funding, Pay panel while Active, and Due Refund panel when overdue", () => {
    const funding = buildFixture({
      anaUnits: 25,
      brunoUnits: 0,
      fundingDeadline: NOW_MS + 86_400_000,
      m1Deadline: NOW_MS + 5 * 86_400_000,
      m2Deadline: NOW_MS + 10 * 86_400_000,
    });
    const fundingHtml = renderToStaticMarkup(
      <CampaignDetailView
        campaignId={funding.id}
        providerPlan={PLAN}
        protocolState={READY_PROTOCOL}
        protocolOverride={null}
        onApplyProtocolOverride={() => {}}
        wallet={EMPTY_WALLET}
        onOpenWalletDialog={() => {}}
        initialLive={funding}
        nowMs={NOW_MS}
      />,
    );
    expect(fundingHtml).toContain("Contribute units");
    expect(fundingHtml).toContain("Early refund (approvers)");
    expect(fundingHtml).toContain('aria-expanded="false"');
    expect(fundingHtml).toContain("<h2 class=\"card__title\">What happens to my contribution?</h2>");
    expect(fundingHtml).toContain('aria-describedby="');
    expect(fundingHtml).toContain("250 tADA");

    const active = buildFixture({
      anaUnits: 25,
      brunoUnits: 75,
      fundingDeadline: NOW_MS - 10 * 86_400_000,
      m1Deadline: NOW_MS + 5 * 86_400_000,
      m2Deadline: NOW_MS + 10 * 86_400_000,
    });
    const activeHtml = renderToStaticMarkup(
      <CampaignDetailView
        campaignId={active.id}
        providerPlan={PLAN}
        protocolState={READY_PROTOCOL}
        protocolOverride={null}
        onApplyProtocolOverride={() => {}}
        wallet={EMPTY_WALLET}
        onOpenWalletDialog={() => {}}
        initialLive={active}
        nowMs={NOW_MS}
      />,
    );
    expect(activeHtml).toContain("Pay Milestone 1");
    expect(activeHtml).toContain("Choose exact 2 approvers");
    expect(activeHtml).toContain("<fieldset");
    expect(activeHtml).toContain('aria-describedby="pay-evidence-hint pay-evidence-counter"');
    expect(activeHtml).toContain("294 tADA");
    expect(activeHtml).toContain("6 tADA");

    const overdue = buildFixture({
      anaUnits: 25,
      brunoUnits: 75,
      fundingDeadline: NOW_MS - 10 * 86_400_000,
      m1Deadline: NOW_MS - 1_000,
      m2Deadline: NOW_MS + 10 * 86_400_000,
    });
    const overdueHtml = renderToStaticMarkup(
      <CampaignDetailView
        campaignId={overdue.id}
        providerPlan={PLAN}
        protocolState={READY_PROTOCOL}
        protocolOverride={null}
        onApplyProtocolOverride={() => {}}
        wallet={EMPTY_WALLET}
        onOpenWalletDialog={() => {}}
        initialLive={overdue}
        nowMs={NOW_MS}
      />,
    );
    expect(overdueHtml).toContain("Trigger due refund (anyone)");
    expect(overdueHtml).toContain("Permissionless closing refund");
    expect(overdueHtml).toContain("250 tADA");
    expect(overdueHtml).toContain("750 tADA");
  });
});
