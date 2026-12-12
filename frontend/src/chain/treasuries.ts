import type {
  CampaignProtocol, LiveTreasury, Treasury, TreasuryProtocol, TreasuryReceipt,
} from "cardao-build-off-chain";

import { loadMeshCore, loadOffChainLibrary } from "../lib/offchain";
import type { ProviderPlan } from "./config";
import { createMeshProvider } from "./provider";
import { publicReader, receiptSource } from "./receiptSource";

export const treasuryExamples = {
  invoices: "d210499ab8f33bd766fb4c9d5509ba5f12aa99629add933b84ed415ec6ed73b6",
  refund: "91c2b8e40822ea0340118a79425d6479bacfecd636acec2d8a154bc1e945f638",
} as const;

export async function loadTreasuryProtocol(campaign: CampaignProtocol) {
  const lib = await loadOffChainLibrary();
  const protocol = lib.resolveTreasuryProtocol(campaign.settings);
  lib.assertTreasuryDeployment(protocol, "preprod");
  return protocol;
}

export async function liveTreasuries(plan: ProviderPlan, protocol: TreasuryProtocol) {
  const [provider, lib] = await Promise.all([createMeshProvider(plan), loadOffChainLibrary()]);
  const source = receiptSource("treasury", protocol.policyId);
  return (await lib.listTreasuries(provider, protocol)).filter(live => !source.archived(live.id));
}

export function treasuryPhase(t: Treasury, now: number) {
  if (t.joined.length < t.terms.members.length) {
    return now < t.terms.fundingDeadline ? "funding" : "refund";
  }
  if (t.pending) return now < t.pending.voteClose ? "voting" : "resolve";
  return now < t.terms.closesAt ? "operating" : "settle";
}

export async function treasurySummary(t: Treasury) {
  const [lib, mesh] = await Promise.all([loadOffChainLibrary(), loadMeshCore()]);
  const decision = lib.treasuryDecision(t);
  const members = t.terms.members.map(member => {
    const key = mesh.deserializeAddress(member.refundTo).pubKeyHash;
    return {
      ...member, key, joined: t.joined.includes(key), proposed: t.proposers.includes(key),
      ballot: t.pending?.ballots.find(b => b.voter === key)?.approve,
      deposit: BigInt(member.units) * t.terms.unitPrice,
    };
  });
  const deposits = members.reduce((n, m) => m.joined ? n + m.deposit : n, 0n);
  return {
    members, funded: lib.treasuryFunded(t), decision, deposits,
    recipientKey: t.pending ? mesh.deserializeAddress(t.pending.recipient).pubKeyHash : null,
    target: BigInt(decision.totalUnits) * t.terms.unitPrice, reserve: lib.TREASURY_RESERVE,
    gross: BigInt(t.sales) * t.terms.price, balance: lib.treasuryBalance(t),
  };
}

export type TreasuryDetail = {
  protocol: TreasuryProtocol;
  live: LiveTreasury | null;
  receipt: TreasuryReceipt | null;
  archived: boolean;
  treasury: Treasury;
  summary: Awaited<ReturnType<typeof treasurySummary>>;
};

export async function loadTreasuryDetail(
  plan: ProviderPlan, protocol: TreasuryProtocol, id: string,
): Promise<TreasuryDetail> {
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error("Invalid treasury ID.");
  const lib = await loadOffChainLibrary();
  const source = receiptSource("treasury", protocol.policyId);
  const archived = source.archived(id);
  const live = archived ? null : await lib.getTreasury(await createMeshProvider(plan), protocol, id);
  if (live) return {
    protocol, live, receipt: null, archived: false,
    treasury: live.treasury, summary: await treasurySummary(live.treasury),
  };
  const receipt = await lib.readTreasuryReceipt(protocol, id, await source.reader(id, publicReader(plan)));
  if (!receipt) throw new Error("No treasury or settlement found. Check the ID and try again after indexing.");
  return settledDetail(protocol, receipt, archived);
}

async function settledDetail(
  protocol: TreasuryProtocol, receipt: TreasuryReceipt, archived: boolean,
): Promise<TreasuryDetail> {
  return {
    protocol, live: null, receipt, archived,
    treasury: receipt.treasury, summary: await treasurySummary(receipt.treasury),
  };
}

/** Keep the right to exit independent of access to every old transaction. */
export async function activeTreasuryHistory(
  plan: ProviderPlan, protocol: TreasuryProtocol, live: LiveTreasury,
) {
  const lib = await loadOffChainLibrary();
  const read = publicReader(plan);
  try {
    const history = await lib.readActiveTreasuryHistory(protocol, live, read);
    return { status: "active", history } as const;
  } catch (error) {
    if (!(error instanceof lib.StateAlreadySettled)) throw error;
    // A burn contradicts the UTxO read. Never turn an unverified burn into
    // either a payout claim or an invitation to sign against an old state.
    const receipt = await lib.readTreasuryReceipt(protocol, live.id, read).catch(() => null);
    return receipt
      ? { status: "settled", detail: await settledDetail(protocol, receipt, false) } as const
      : { status: "conflict" } as const;
  }
}
