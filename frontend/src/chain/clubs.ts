import type {
  CampaignProtocol, Club, ClubProtocol, ClubReceipt, LiveClub,
} from "cardao-build-off-chain";
import { loadMeshCore, loadOffChainLibrary } from "../lib/offchain";
import { publicReader, receiptSource } from "./receiptSource";
import type { ProviderPlan } from "./config";
import type { ResolvedProtocolState } from "./protocol";
import { createMeshProvider } from "./provider";

export const clubDemoProject = "f9f59ebed5179dac9b8c2f11e12571804410f58d4ff0907212ad8ceafaede99c";
export const demoClubs = [
  { id: "0e09be5afd76ad54a88395acebac5dd3b0d6d40868b73e9e4f5b749b75ec8908", label: "Both members approve" },
  { id: "52f7cff9626aa7d5c3a550a8f870a1ad68d585be52caf399dd3547528741ebfc", label: "Only the 75% member approves" },
] as const;

export function clubCampaign(plan: ProviderPlan, state: ResolvedProtocolState) {
  return plan.kind !== "devnet" && plan.network === "preprod" && state.status === "ready" &&
    state.network === "preprod" && (state.source === "registry" || state.matchesPublicDeployment)
      ? state.protocol : null;
}

export async function loadClubProtocol(campaign: CampaignProtocol) {
  const lib = await loadOffChainLibrary();
  const protocol = lib.resolveClubProtocol(campaign);
  lib.assertClubDeployment(protocol, "preprod");
  return protocol;
}

export async function liveClubs(plan: ProviderPlan, campaign: CampaignProtocol) {
  const [provider, lib, protocol] = await Promise.all([
    createMeshProvider(plan), loadOffChainLibrary(), loadClubProtocol(campaign),
  ]);
  const source = receiptSource("club", protocol.policyId);
  return (await lib.listClubs(provider, protocol)).filter(live => !source.archived(live.id));
}

export function clubPhase(club: Club, now: number) {
  return now < club.terms.salesClose ? "Sales open"
    : now < club.terms.voteClose ? "Voting window" : "Ready to settle";
}

export async function clubSummary(club: Club) {
  const [lib, mesh] = await Promise.all([loadOffChainLibrary(), loadMeshCore()]);
  const decision = lib.clubDecision(club);
  const { terms, ballots, sales } = club;
  const members = terms.members.map((m, i) => {
    const key = mesh.deserializeAddress(m.refundTo).pubKeyHash;
    return {
      ...m, key, ballot: ballots.find(b => b.voter === key)?.approve,
      amount: decision.shares[i]?.amount ?? 0n,
    };
  });
  return {
    decision, members, gross: BigInt(sales) * terms.price,
    sellerKey: mesh.deserializeAddress(terms.developer).pubKeyHash,
    beneficiaryKey: mesh.deserializeAddress(terms.beneficiary).pubKeyHash,
    developer: BigInt(sales) * (terms.price - terms.perSale), reserve: lib.CLUB_RESERVE,
  };
}

export type ClubDetail = {
  protocol: ClubProtocol;
  live: LiveClub | null;
  receipt: ClubReceipt | null;
  archived: boolean;
  club: Club;
  summary: Awaited<ReturnType<typeof clubSummary>>;
};

export async function loadClubDetail(
  plan: ProviderPlan, campaign: CampaignProtocol, id: string,
): Promise<ClubDetail> {
  const lib = await loadOffChainLibrary();
  const protocol = await loadClubProtocol(campaign);
  const source = receiptSource("club", protocol.policyId);
  const archived = source.archived(id);
  const reader = publicReader(plan);
  const live = archived ? null : await lib.getClub(await createMeshProvider(plan), protocol, id);
  if (live) return {
    protocol, live, receipt: null, archived: false, club: live.club, summary: await clubSummary(live.club),
  };
  const receipt = await lib.readClubReceipt(protocol, id, await source.reader(id, reader));
  if (!receipt) throw new Error("No live club or confirmed settlement found. Check the ID or retry after indexing.");
  return {
    protocol, live: null, receipt, archived,
    club: receipt.club, summary: await clubSummary(receipt.club),
  };
}
