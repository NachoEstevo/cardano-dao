import { core } from "@meshsdk/core";
import {
  getDeployment, readClubReceipt, resolveCampaignProtocol, resolveClubProtocol, settingsRefFor,
  type ClubRecord,
} from "cardao-build-off-chain";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ClubStatement } from "../views/ClubsView";
import { clubLedger } from "./clubLedger";
import { clubCampaign, clubDemoProject, clubPhase, demoClubs, loadClubDetail } from "./clubs";
import type { ProviderPlan } from "./config";
import type { ResolvedProtocolState } from "./protocol";

const plan: ProviderPlan = { kind: "koios-proxy", network: "preprod", endpoint: "https://example.invalid",
  transport: "koios", label: "Preprod", detail: "Offline" };
const registry = getDeployment("preprod")!;
const campaign = resolveCampaignProtocol({ settings: settingsRefFor(registry.settings, 0), networkId: 0 });
const protocol = resolveClubProtocol(campaign);
const proofs = import.meta.glob<Record<string, ClubRecord[]>>("./club-receipts/*.json", { eager: true, import: "default" });
const [joint, solo] = demoClubs;

it("enables clubs only on the registered Preprod deployment", () => {
  const ready = { status: "ready", source: "registry", network: "preprod", protocol: campaign,
    hashVerification: null, settingsDeployment: null } as const satisfies ResolvedProtocolState;
  expect(clubCampaign(plan, ready)).toEqual(campaign);
  expect(clubCampaign(plan, { ...ready, source: "session" })).toBeNull();
  expect(clubCampaign(plan, { ...ready, source: "session", matchesPublicDeployment: true })).toEqual(campaign);
  expect(clubCampaign({ ...plan, network: "mainnet" }, ready)).toBeNull();
  expect(clubCampaign({ ...plan, kind: "devnet", transport: "yaci" }, ready)).toBeNull();
  expect(clubCampaign(plan, { status: "loading", network: "preprod" })).toBeNull();
});

describe("Preprod club receipts", () => {
  it.each([
    { id: joint.id, grant: 10_000_000n, shares: [7_500_000n, 22_500_000n], keys: 2, units: 4 },
    { id: solo.id, grant: 0n, shares: [10_000_000n, 30_000_000n], keys: 1, units: 3 },
  ])("replays $id without a wallet or provider", async ({ id, grant, shares, keys, units }) => {
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("No network in archive replay"));
    try {
      const detail = await loadClubDetail(plan, campaign, id);
      expect(network).not.toHaveBeenCalled();
      expect(detail.archived).toBe(true);
      expect(detail.live).toBeNull();
      const { receipt, summary, club } = detail;
      const { terms } = club;
      expect(terms.campaignId).toBe(clubDemoProject);
      expect(receipt?.projectTx).toBe("28caebe97a7398d834fc831ebbf561a486ce7d972c6062ad85c908286268050d");
      expect(receipt?.events.map(e => e.action)).toEqual([
        "open", "buy", ...Array(keys).fill("vote"), "settle",
      ]);
      expect(summary).toMatchObject({ gross: 100_000_000n, developer: 60_000_000n, reserve: 10_000_000n,
        decision: { yesKeys: keys, yesUnits: units, totalUnits: 4, treasury: 40_000_000n, grant, approved: keys === 2 } });
      expect(summary.members.map(m => m.amount)).toEqual(shares);
      expect(summary.members.map(m => m.ballot)).toEqual([keys === 2 ? true : undefined, true]);
      expect(summary.developer + grant + shares[0]! + shares[1]!).toBe(summary.gross);
      expect(clubPhase(club, terms.salesClose - 1)).toBe("Sales open");
      expect(clubPhase(club, terms.salesClose)).toBe("Voting window");
      expect(clubPhase(club, terms.voteClose)).toBe("Ready to settle");
      const csv = clubLedger(receipt!, summary.reserve);
      expect(csv.match(/,network_fee,/g)).toHaveLength(receipt!.events.length);
      expect(csv).toContain(`,sale_seller,${terms.developer},60000000,`);
      expect(csv).toContain(",sale_treasury,,40000000,");
      expect(csv.includes(",grant,")).toBe(grant !== 0n);
      expect(csv).toContain(`,reserve_returned,${terms.developer},10000000,${receipt!.settled}`);
      detail.summary.members.forEach((m, i) => expect(csv).toContain(`,member,${m.refundTo},${shares[i]},${receipt!.settled}`));
      expect(csv).not.toContain(terms.offer);
      const html = renderToStaticMarkup(<ClubStatement detail={detail} plan={plan} now={0} />);
      expect(html).toContain("Archived Preprod receipt");
      expect(html).toContain(id);
      expect(html).toContain(`#/campaign/${clubDemoProject}`);
      expect(html).toContain(`#/treasuries/new/club/${id}`);
      expect(html).toContain("Each member chooses whether to sign");
      expect(html).toContain(`https://preprod.cardanoscan.io/transaction/${receipt!.settled}`);
      expect(html).toContain(grant ? "Grant approved" : "The grant did not pass");
      expect(html).toContain(`rally-club-${id}.csv`);
      expect(html).toContain("Copy CSV");
      expect(html).toContain("2026-12-12 16:14:38 UTC");
      expect(html).not.toMatch(/Sign in|Buy now/);
    } finally {
      network.mockRestore();
    }
  });

  const replay = (proof: Record<string, ClubRecord[]>, id = String(joint.id)) =>
    readClubReceipt(protocol, id, async <T,>(path: string) => proof[path.split("?")[0]!] as T[]);
  const archive = () => structuredClone(proofs[`./club-receipts/${protocol.policyId}-${joint.id}.json`]!);
  it("never substitutes a different club, a missing opening or duplicate chain records", async () => {
    const proof = archive();
    await expect(replay(proof, solo.id)).resolves.toBeNull();
    await expect(replay(proof, "../")).rejects.toThrow("Invalid club ID");
    const rows = proof["/tx_cbor"]!;
    const last = rows.pop()!;
    await expect(replay(proof)).rejects.toThrow("Missing or ambiguous");
    rows.push(last, last);
    await expect(replay(proof)).rejects.toThrow("Missing or ambiguous");
  });
  it("requires confirmation metadata and the exact signed body", async () => {
    const proof = archive();
    const row = proof["/tx_cbor"]![0]!;
    const block = row.block_hash;
    row.block_hash = "";
    await expect(replay(proof)).rejects.toThrow("confirmed Preprod");
    row.block_hash = block;
    row.cbor = proof["/tx_cbor"]![1]!.cbor;
    await expect(replay(proof)).rejects.toThrow("transaction body");
  });
  it("rejects a ballot whose witness signature is changed without changing its transaction ID", async () => {
    const proof = archive();
    const row = proof["/tx_cbor"]!.find(r => r.tx_hash === "36f75e93e207324c625eee649ed6b9a9762c1f47cbed186413def8cc165d1145")!;
    const signature = core.Transaction.fromCbor(core.TxCBOR(row.cbor)).witnessSet().vkeys()!.values()[0]!.signature();
    expect(row.cbor).toContain(signature);
    row.cbor = row.cbor.replace(signature, "00".repeat(64));
    await expect(replay(proof)).rejects.toThrow();
  });
});
