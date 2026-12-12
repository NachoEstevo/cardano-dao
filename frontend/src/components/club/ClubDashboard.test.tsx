import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { getDeployment, resolveCampaignProtocol, settingsRefFor, type Club } from "cardao-build-off-chain";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import { clubSummary } from "../../chain/clubs";
import * as chain from "../../chain/useChainRead";
import { mapChainError } from "../../wallet/errors";
import { walletIdentity } from "../campaign/campaignRoles";
import { ClubDashboard, useClubDashboard } from "./ClubDashboard";

const plan = {
  kind: "koios-proxy", network: "preprod", transport: "koios", endpoint: "/chain", label: "", detail: "",
} as const;
const campaign = resolveCampaignProtocol({
  networkId: 0, settings: settingsRefFor(getDeployment("preprod")!.settings, 0),
});
const key = (n: number) => n.toString(16).padStart(56, "a");
const address = (n: number) => serializeAddressObj(pubKeyAddress(key(n)), 0);
const salesClose = Date.UTC(2027, 0, 15, 10);
const voteClose = salesClose + 3_600_000;
const id = "bb".repeat(32);
const club: Club = {
  terms: {
    campaignId: "cc".repeat(32), developer: address(3), beneficiary: address(4),
    members: [{ refundTo: address(1), units: 25 }, { refundTo: address(2), units: 75 }],
    grant: 10_000_000n, price: 100_000_000n, perSale: 40_000_000n,
    proposal: "Write docs", offer: "Support", salesClose, voteClose,
  },
  sales: 1, ballots: [],
};

function render(now: number, keys: number[], addresses: number[] = []) {
  const identity = walletIdentity({
    address: address(9), addresses: addresses.map(address),
    paymentKeyHash: key(9), paymentKeyHashes: keys.map(n => key(n).toUpperCase()),
  })!;
  function Dashboard() {
    const clubs = useClubDashboard(plan, campaign, identity, now);
    return <ClubDashboard {...clubs} />;
  }
  return renderToStaticMarkup(<Dashboard />);
}

async function snapshot(...clubs: Club[]) {
  const data = await Promise.all(clubs.map(async (club, index) => ({
    id: index === 0 ? id : index.toString(16).padStart(64, "0"), club, summary: await clubSummary(club),
  })));
  vi.spyOn(chain, "useChainRead").mockReturnValue({
    result: { status: "ready", data },
    loading: false, refreshing: false, lastData: null, refresh: async () => {},
  });
}

afterEach(() => vi.restoreAllMocks());

it("switches wallet roles locally and counts a member once across repeated keys and addresses", async () => {
  await snapshot(club);
  const html = render(salesClose, [2, 2], [2]);
  expect(html).toContain(`href="#/club/${id}"`);
  expect(html).toContain("Vote on the grant");
  expect(html).toContain("30 tADA");
  expect(html).not.toContain(key(2));
  expect(render(salesClose, [3])).toContain("Seller");
  expect(render(salesClose, [], [4])).toContain("Grant beneficiary");
  const unrelated = render(salesClose, [5]);
  expect(unrelated).not.toContain(id);
  expect(unrelated).toContain("No live clubs");
});

it("moves from sales to voting to settlement at the exact deadlines", async () => {
  await snapshot(club);
  const selling = render(salesClose - 1, [3]);
  expect(selling).toContain("Share your club link");
  expect(selling).toContain("2027-01-15 10:00 UTC");
  expect(selling).toContain("Reserve returned at settlement · 10 tADA");
  const voting = render(salesClose, [1]);
  expect(voting).toContain("Vote on the grant");
  expect(voting).toContain("2027-01-15 11:00 UTC");
  expect(voting).toContain("subject to final votes");
  expect(render(voteClose - 1, [4])).toContain("10 tADA if approved");
  const final = render(voteClose, [4]);
  expect(final).toContain("Review settlement");
  expect(final).toContain("At settlement · 0 tADA");
  expect(final).not.toContain("if approved");
});

it("distinguishes a confirmed no from a pending vote on another key", async () => {
  await snapshot({ ...club, ballots: [{ voter: key(1), approve: false }] });
  expect(render(salesClose, [1])).toContain("Review or change your vote");
  const both = render(salesClose, [1, 2]);
  expect(both).toContain("Vote on the grant");
  expect(both).toContain("40 tADA");
  expect(render(salesClose, [], [2])).toContain("Connect a member key to vote");
});

it("uses confirmed shares, grant and reserve without counting past seller proceeds", async () => {
  await snapshot({ ...club, ballots: [1, 2].map(n => ({ voter: key(n), approve: true })) });
  expect(render(voteClose, [2])).toContain("At settlement · 22.5 tADA");
  expect(render(voteClose, [2, 3, 4])).toContain("Member, Seller, Grant beneficiary · At settlement · 42.5 tADA");
});

it("skips voting when the grant is underfunded", async () => {
  await snapshot({ ...club, sales: 0 });
  const html = render(salesClose, [1]);
  expect(html).toContain("Settlement opens");
  expect(html).not.toContain("Vote on the grant");
  expect(html).toContain("At settlement · 0 tADA");
});

it("lists pending votes by closest deadline before an open-ended settlement", async () => {
  const round = (offer: string, offset: number) => ({
    ...club, terms: { ...club.terms, offer, salesClose: salesClose + offset, voteClose: voteClose + offset },
  });
  await snapshot(round("Finished", -3_600_000), round("Later", 0), round("Soon", -120_000));
  const html = render(salesClose, [1]);
  expect(html).toMatch(/Soon.*Later.*Finished/s);
});

it("distinguishes an unavailable provider from an empty list and offers a retry", () => {
  vi.spyOn(chain, "useChainRead").mockReturnValue({
    result: { status: "error", error: mapChainError(new Error("Network error")) },
    loading: false, refreshing: false, lastData: null, refresh: async () => {},
  });
  const html = render(salesClose, [2]);
  expect(html).toContain('role="alert"');
  expect(html).toContain("Refresh clubs");
  expect(html).not.toContain("No live clubs");
});
