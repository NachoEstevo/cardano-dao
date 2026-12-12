import { renderToStaticMarkup } from "react-dom/server";
import type { LiveCampaign } from "cardao-build-off-chain";
import { describe, expect, it } from "vitest";

import type { ProviderPlan } from "../chain/config";
import type { ResolvedProtocolState } from "../chain/protocol";
import { CampaignsListView } from "./CampaignsListView";

const PLAN: ProviderPlan = {
  kind: "koios-proxy",
  network: "preprod",
  transport: "koios",
  endpoint: "http://localhost:5173/chain",
  label: "Koios public fallback",
  detail: "Public preprod Koios API",
};

const NOW_MS = Date.UTC(2026, 11, 15, 12, 0);

function makeLiveCampaign(overrides: {
  id: string;
  title: string;
  unitsSold: number;
  fundingDeadline: number;
  m1Deadline: number;
  m2Deadline: number;
  evidence?: string[];
}): LiveCampaign {
  const goal = 100;
  const positions =
    overrides.unitsSold > 0
      ? [{ refundTo: "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp", units: overrides.unitsSold }]
      : [];
  const evidence = overrides.evidence ?? [];
  const unpaidRate =
    (evidence.length === 0 ? 3_000_000n : 0n) + (evidence.length <= 1 ? 7_000_000n : 0n);
  const reserve = 5_000_000n;
  const lovelace = reserve + BigInt(overrides.unitsSold) * unpaidRate;

  return {
    id: overrides.id,
    unit: `${"aa".repeat(28)}${overrides.id}`,
    lovelace,
    utxo: {
      input: { txHash: "11".repeat(32), outputIndex: 0 },
      output: {
        address: "addr_test1wzexample",
        amount: [
          { unit: "lovelace", quantity: lovelace.toString() },
          { unit: `${"aa".repeat(28)}${overrides.id}`, quantity: "1" },
        ],
      },
    },
    campaign: {
      terms: {
        title: overrides.title,
        brief: "Deliver open-source library and test suite.",
        developer: "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp",
        sponsor: "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp",
        reserve,
        approvers: ["01".repeat(28), "02".repeat(28), "03".repeat(28)],
        quorum: 2,
        goal,
        minimum: 5,
        fundingDeadline: overrides.fundingDeadline,
        milestones: [
          { unitPrice: 3_000_000n, deadline: overrides.m1Deadline },
          { unitPrice: 7_000_000n, deadline: overrides.m2Deadline },
        ],
        fee: 200,
        feeTo: "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp",
      },
      positions,
      evidence,
    },
  };
}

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

describe("CampaignsListView", () => {
  it("renders honest undeployed state without fabricating fake campaigns", () => {
    const html = renderToStaticMarkup(
      <CampaignsListView
        providerPlan={PLAN}
        protocolState={{
          status: "undeployed",
          network: "preprod",
          hasBlueprint: false,
          message: "No recorded deployment on Preprod.",
        }}
        protocolOverride={null}
        onApplyProtocolOverride={() => {}}
      />,
    );

    expect(html).toContain("Preprod deployment pending");
    expect(html).toContain("Network settings");
    expect(html).not.toContain("Open campaign");
  });

  it("renders empty state when protocol is ready and zero campaigns exist", () => {
    const html = renderToStaticMarkup(
      <CampaignsListView
        providerPlan={PLAN}
        protocolState={READY_PROTOCOL}
        protocolOverride={null}
        onApplyProtocolOverride={() => {}}
        initialCampaigns={[]}
        nowMs={NOW_MS}
      />,
    );

    expect(html).toContain("No live campaigns on chain");
    expect(html).toContain("Create a campaign");
    expect(html).toContain("View a closed campaign on Preprod");
  });

  it("renders live campaigns with their stage, money, milestones, and time left", () => {
    const fundingCampaign = makeLiveCampaign({
      id: "11".repeat(32),
      title: "Solar Telemetry Node",
      unitsSold: 40,
      fundingDeadline: NOW_MS + 3 * 86_400_000,
      m1Deadline: NOW_MS + 10 * 86_400_000,
      m2Deadline: NOW_MS + 20 * 86_400_000,
    });
    const activeCampaign = makeLiveCampaign({
      id: "22".repeat(32),
      title: "Indexer Snapshot Tool",
      unitsSold: 100,
      fundingDeadline: NOW_MS - 5 * 86_400_000,
      m1Deadline: NOW_MS - 1 * 86_400_000,
      m2Deadline: NOW_MS + 12 * 86_400_000,
      evidence: ["https://example.org/release-1"],
    });
    const refundDueCampaign = makeLiveCampaign({
      id: "33".repeat(32),
      title: "Expired Pilot",
      unitsSold: 25,
      fundingDeadline: NOW_MS - 3_600_000,
      m1Deadline: NOW_MS + 10 * 86_400_000,
      m2Deadline: NOW_MS + 20 * 86_400_000,
    });

    const html = renderToStaticMarkup(
      <CampaignsListView
        providerPlan={PLAN}
        protocolState={READY_PROTOCOL}
        protocolOverride={null}
        onApplyProtocolOverride={() => {}}
        initialCampaigns={[fundingCampaign, activeCampaign, refundDueCampaign]}
        nowMs={NOW_MS}
      />,
    );

    expect(html).toContain("Solar Telemetry Node");
    expect(html).toContain("Indexer Snapshot Tool");
    expect(html).toContain("Expired Pilot");
    expect(html).toContain("Funding");
    expect(html).toContain("Building");
    expect(html).toContain("Refund due");
    expect(html).toContain("<strong>400 tADA</strong> of 1,000 tADA");
    expect(html).toContain("3d left");
    expect(html).toContain("<strong>1,000 tADA</strong> raised");
    expect(html).toContain("1 of 2 paid");
    expect(html).toContain("<strong>250 tADA</strong> to give back");
    expect(html).toContain(`href="#/campaign/${"11".repeat(32)}"`);
    expect(html).toContain("<h2 class=\"plot__title\">");
    expect(html).toContain('role="status">Showing 3 of 3 campaigns.</p>');
  });

  it("never collapses a provider outage into 0 campaigns and shows a retry banner", () => {
    const html = renderToStaticMarkup(
      <CampaignsListView
        providerPlan={PLAN}
        protocolState={READY_PROTOCOL}
        protocolOverride={null}
        onApplyProtocolOverride={() => {}}
        initialError={{
          kind: "provider-unreachable",
          title: "Chain provider unreachable",
          message: "Endpoint timed out.",
          action: "Retry shortly.",
        }}
        nowMs={NOW_MS}
      />,
    );

    expect(html).toContain("Chain provider unreachable");
    expect(html).toContain("Retry");
    expect(html).toContain("Live campaign count is unavailable");
    expect(html).not.toContain("No live campaigns on chain");
    expect(html).not.toContain("All <span");
  });

  it("orders featured campaigns first and renders untrusted on-chain text as isolated inert text", () => {
    const community = makeLiveCampaign({
      id: "11".repeat(32),
      title: "<img src=x onerror=alert(1)>\u202ECommunity",
      unitsSold: 10,
      fundingDeadline: NOW_MS + 86_400_000,
      m1Deadline: NOW_MS + 5 * 86_400_000,
      m2Deadline: NOW_MS + 10 * 86_400_000,
    });
    const featured = makeLiveCampaign({
      id: "22".repeat(32),
      title: "Featured Pilot",
      unitsSold: 20,
      fundingDeadline: NOW_MS + 86_400_000,
      m1Deadline: NOW_MS + 5 * 86_400_000,
      m2Deadline: NOW_MS + 10 * 86_400_000,
    });

    const html = renderToStaticMarkup(
      <CampaignsListView
        providerPlan={PLAN}
        protocolState={READY_PROTOCOL}
        protocolOverride={null}
        onApplyProtocolOverride={() => {}}
        initialCampaigns={[community, featured]}
        featuredCampaignIds={[featured.id]}
        nowMs={NOW_MS}
      />,
    );

    expect(html.indexOf("Featured Pilot")).toBeLessThan(html.indexOf("Community"));
    expect(html.match(/>Featured</g)).toHaveLength(1);
    expect(html).not.toContain("<img ");
    expect(html).not.toContain("\u202E");
    expect(html).toContain("<bdi>");
  });
});
