import { renderToStaticMarkup } from "react-dom/server";
import type { LiveCampaign } from "cardao-build-off-chain";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProviderPlan } from "../chain/config";
import type { ResolvedProtocolState } from "../chain/protocol";
import * as chain from "../chain/useChainRead";
import * as club from "../components/club/ClubDashboard";
import * as treasury from "../components/treasury/TreasuryDashboard";
import * as ventures from "../components/venture/VentureDashboard";
import type { ConnectedWalletSession } from "../wallet/cip30";
import { mapChainError } from "../wallet/errors";
import type { UseWalletResult } from "../wallet/useWallet";
import { DashboardView } from "./DashboardView";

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

const NO_WALLET: UseWalletResult = {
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
const DAY_MS = 24 * 60 * 60 * 1000;
const ME = "addr_test1me";
const MY_KEY = "0a".repeat(28);

const MY_WALLET: UseWalletResult = {
  ...NO_WALLET,
  status: "connected",
  session: {
    address: ME,
    addresses: [ME],
    paymentKeyHash: MY_KEY,
    paymentKeyHashes: [MY_KEY],
  } as Partial<ConnectedWalletSession> as ConnectedWalletSession,
};

/** A campaign of 10 tADA a unit. By default nobody in it is the connected wallet. */
function campaign(
  id: string,
  title: string,
  sold: number,
  options: {
    sponsor?: string;
    approver?: string;
    contributor?: string;
    fundingDays?: number;
    milestoneDays?: number;
  },
): LiveCampaign {
  return {
    id: id.repeat(32),
    unit: `${"aa".repeat(28)}${id.repeat(32)}`,
    lovelace: 0n,
    utxo: {
      input: { txHash: "11".repeat(32), outputIndex: 0 },
      output: { address: "addr_test1wzexample", amount: [] },
    },
    campaign: {
      terms: {
        title,
        brief: "Deliver an open-source library.",
        developer: "addr_test1developer",
        sponsor: options.sponsor ?? "addr_test1sponsor",
        reserve: 5_000_000n,
        approvers: [options.approver ?? "01".repeat(28)],
        quorum: 1,
        goal: 100,
        minimum: 5,
        fundingDeadline: NOW_MS + (options.fundingDays ?? -10) * DAY_MS,
        milestones: [
          { unitPrice: 10_000_000n, deadline: NOW_MS + (options.milestoneDays ?? 30) * DAY_MS },
        ],
        fee: 200,
        feeTo: "addr_test1fee",
      },
      positions: [{ refundTo: options.contributor ?? "addr_test1someone", units: sold }],
      evidence: [],
    },
  };
}

function render(wallet: UseWalletResult, campaigns: readonly LiveCampaign[], protocol = READY_PROTOCOL): string {
  return renderToStaticMarkup(
    <DashboardView
      providerPlan={PLAN}
      protocolState={protocol}
      wallet={wallet}
      onOpenWalletDialog={() => {}}
      initialCampaigns={campaigns}
      nowMs={NOW_MS}
    />,
  );
}

describe("DashboardView", () => {
  afterEach(() => vi.restoreAllMocks());

  const publicProtocol = { ...READY_PROTOCOL, matchesPublicDeployment: true };

  it("only looks for member tasks on the verified Preprod deployment", () => {
    expect(render(MY_WALLET, [])).not.toContain("#/treasuries");
    expect(render(NO_WALLET, [], publicProtocol)).not.toContain("#/treasuries");
    const wrongNetwork = { ...MY_WALLET, session: { ...MY_WALLET.session!, isWrongNetwork: true } };
    expect(render(wrongNetwork, [], publicProtocol)).not.toContain("#/treasuries");
    const loading = render(MY_WALLET, [], publicProtocol);
    expect(loading).toContain("Looking up live treasuries");
    expect(loading).toContain('href="#/treasuries"');
    expect(loading).not.toContain("No live treasuries");
  });

  it("reports an empty treasury list only after a successful read", () => {
    const ready = {
      result: { status: "ready", data: [] }, lastData: [], loading: false, refreshing: false, refresh: async () => {},
    } as const;
    const read = vi.spyOn(chain, "useChainRead").mockReturnValue(ready);
    expect(render(MY_WALLET, [], publicProtocol)).toContain("No live treasuries");
    read.mockReturnValue({ ...ready, refreshing: true });
    const updating = render(MY_WALLET, [], publicProtocol);
    expect(updating).toContain("Looking up live treasuries");
    expect(updating).not.toContain("No live treasuries");
    read.mockReturnValue({
      ...ready, result: { status: "error", error: mapChainError(new Error("Network error")) },
    });
    const failed = render(MY_WALLET, [], publicProtocol);
    expect(failed).toContain("Could not check your treasuries");
    expect(failed).toContain("Refresh treasuries");
    expect(failed).not.toContain("No live treasuries");
  });

  it("places project refunds above an upcoming delivery vote and links directly to the correct project", () => {
    const due = {
      id: "af".repeat(32), title: "Release approved deposits", name: "Mobile app", roles: ["Backer"],
      priority: 1, detail: "Your refund · 25 tADA", refund: 25_000_000n, date: { label: "Available since", ms: NOW_MS },
    };
    const vote = {
      ...due, id: "bb".repeat(32), title: "Review the delivery and vote", name: "Wallet tool",
      detail: "One vote pending", refund: 0n, priority: 0, date: { label: "Voting closes", ms: NOW_MS + DAY_MS },
    };
    vi.spyOn(ventures, "useVentureDashboard").mockReturnValue({
      status: "ready", refreshing: false, refresh: async () => {}, tasks: [vote, due],
    });
    const page = render(MY_WALLET, [], publicProtocol);
    expect(page).toMatch(/A refund is available.*Your refund · 25 tADA.*Next action.*Review the delivery and vote/s);
    expect(page.split("Next action</h2>")[0]).toContain(`href="#/venture/${due.id}"`);
    expect(page.split("Next action</h2>")[1]?.split("</section>")[0]).toContain(`href="#/venture/${vote.id}"`);
    expect(page).toContain("1d left");
  });

  it("highlights the closest action across lists while keeping refunds first", () => {
    const read = { status: "ready", refreshing: false, refresh: async () => {} } as const;
    const vote = {
      id: "cc".repeat(32), title: "Vote on the grant", offer: "Support", roles: ["Member"],
      priority: 0, detail: "Grant · 10 tADA", date: { label: "Voting closes", ms: NOW_MS + 3 * DAY_MS },
    };
    const join = {
      id: "aa".repeat(32), title: "Join the treasury", name: "Bui\u202eld", roles: ["Member"],
      priority: 0, detail: "Deposit 75 tADA", date: { label: "Funding closes", ms: NOW_MS + 2 * DAY_MS },
    };
    vi.spyOn(club, "useClubDashboard").mockReturnValue({ ...read, tasks: [vote] });
    const treasuries = vi.spyOn(treasury, "useTreasuryDashboard").mockReturnValue({ ...read, tasks: [join] });
    const dashboard = (days: number) => render(MY_WALLET, [
      campaign("33", "Missed goal", 25, { contributor: ME }),
      campaign("44", "Check work", 100, { approver: MY_KEY, milestoneDays: days }),
    ], publicProtocol);
    const html = dashboard(4);
    const next = (page: string) => page.split("Next action</h2>")[1]?.split("</section>")[0];
    expect(html).toMatch(/A refund is available.*Next action/s);
    expect(next(html)).toContain(`href="#/treasury/${join.id}"`);
    expect(next(html)).toContain("2d left");
    expect(html).toContain("Deposit 75 tADA");
    expect(html).toContain("2026-12-17 12:00 UTC");
    expect(html).toContain("Build");
    expect(html).not.toContain("\u202e");
    expect(next(dashboard(1))).toContain("Check milestone 1");
    treasuries.mockReturnValue({ ...read, status: "error", tasks: [] });
    const failed = dashboard(4);
    expect(next(failed)).toContain(`href="#/club/${vote.id}"`);
    expect(failed).toContain("Refresh treasuries");
    expect(failed).not.toContain("No live treasuries");
  });

  it("asks for a wallet before it says anything about campaigns", () => {
    const html = render(NO_WALLET, [campaign("11", "Not mine", 40, {})]);
    expect(html).toContain("Connect wallet");
    expect(html).not.toContain("Not mine");
  });

  it("lists only the campaigns of the wallet, with its roles", () => {
    const html = render(MY_WALLET, [
      campaign("11", "Not mine", 40, {}),
      campaign("22", "Mine twice", 40, { sponsor: ME, approver: MY_KEY, fundingDays: 4 }),
    ]);
    expect(html).not.toContain("Not mine");
    expect(html).toContain("Mine twice");
    expect(html).toContain("Sponsor, Approver");
    expect(render(MY_WALLET, [campaign("11", "Not mine", 40, {})])).toContain(
      "No active campaigns for this wallet",
    );
    expect(html).toContain("Copy public key hash");
    expect(html).toContain("Never share your recovery phrase");
  });

  it("puts money that can move now first, then the closest deadline", () => {
    const html = render(MY_WALLET, [
      campaign("11", "Looking for backers", 40, { sponsor: ME, fundingDays: 2 }),
      campaign("22", "Delivery to check", 100, { approver: MY_KEY, milestoneDays: 9 }),
      campaign("33", "Missed goal", 25, { contributor: ME }),
    ]);
    const tasks = html.slice(html.indexOf("Up next"));
    expect(html).toContain("A refund is available");
    const refund = html.indexOf("Get your 250 tADA back");
    const check = tasks.indexOf("Check milestone 1");
    const backers = tasks.indexOf("Find backers for 60 units");
    expect(refund).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(-1);
    expect(html.indexOf("Check milestone 1")).toBeGreaterThan(refund);
    expect(backers).toBeGreaterThan(check);
    expect(tasks).toContain("9d left");
  });

  it("has nothing left to ask of a contributor whose campaign is under way", () => {
    const html = render(MY_WALLET, [campaign("11", "Backed", 100, { contributor: ME })]);
    expect(html).toContain("Backed");
    expect(html).not.toContain("Up next");
  });
});
