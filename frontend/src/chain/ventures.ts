import type { CampaignProtocol, LiveVenture, Venture, VentureProtocol, VentureReceipt } from "cardao-build-off-chain";
import { loadMeshCore, loadOffChainLibrary } from "../lib/offchain";
import type { ProviderPlan } from "./config";
import { createMeshProvider } from "./provider";
import { publicReader, receiptSource } from "./receiptSource";

export const ventureExamples = {
  mixed: "da3082f7726c1549044734c815c106363a157d495dd0ac0afd8b4f966ec5e9cc",
  majority: "b49e68cbb19100f0c25c9d8974b076b5eafb6ae0b1f1dd4e373ef3b024560f75",
  zero: "8f1972da2a126c9a3eea8e314c05a49bedae27f35f9ed41e928e173bb2535c1b",
  missing: "3f201e823a32cec6cd6ef64da734f2e448626c1da7c6891dcda4704664efed5a",
  short: "25f27a9dd41c8b2825c961c2e470eba09b7d4dd8afe13c2656559aad01be88e2",
} as const;

export async function loadVentureProtocol(campaign: CampaignProtocol) {
  const lib = await loadOffChainLibrary();
  const protocol = lib.resolveVentureProtocol(campaign.settings);
  lib.assertVentureDeployment(protocol, "preprod");
  return protocol;
}

export async function liveVentures(plan: ProviderPlan, protocol: VentureProtocol) {
  const [provider, lib] = await Promise.all([createMeshProvider(plan), loadOffChainLibrary()]);
  const source = receiptSource("venture", protocol.policyId);
  return (await lib.listVentures(provider, protocol)).filter(live => !source.archived(live.id));
}

/** Each phase has exactly one relevant boundary, even after it passes. */
export function ventureDeadline(v: Venture) {
  if (v.salesClose !== null) return { phase: "sales", label: "Sales close", ms: v.salesClose } as const;
  if (v.evidence !== null) return { phase: "voting", label: "Voting closes", ms: v.terms.voteClose } as const;
  const funded = v.positions.reduce((n, p) => n + p.units, 0) === v.terms.goal;
  return funded ? { phase: "delivery", label: "Delivery due", ms: v.terms.deliveryDeadline } as const
    : { phase: "funding", label: "Funding closes", ms: v.terms.fundingDeadline } as const;
}

/** Local time suggests the next step. Every review checks the actual chain tip. */
export function venturePhase(v: Venture, now: number) {
  const { ms, phase } = ventureDeadline(v);
  return now < ms ? phase : phase === "sales" ? "settle" : "resolve";
}

export async function ventureSummary(v: Venture) {
  const [lib, mesh] = await Promise.all([loadOffChainLibrary(), loadMeshCore()]);
  const decision = lib.ventureDecision(v);
  const { terms } = v;
  const backers = v.positions.map(position => {
    const key = mesh.deserializeAddress(position.refundTo).pubKeyHash;
    return {
      ...position, key, ballot: v.ballots.find(b => b.voter === key)?.approve,
      deposit: BigInt(position.units) * terms.unitPrice,
    };
  });
  return {
    developerKey: mesh.deserializeAddress(terms.developer).pubKeyHash, backers, decision,
    deposits: BigInt(decision.fundedUnits) * terms.unitPrice, target: BigInt(terms.goal) * terms.unitPrice,
    reserve: lib.VENTURE_RESERVE, gross: BigInt(v.sales) * terms.price, pool: BigInt(v.sales) * terms.perSale,
    balance: lib.ventureBalance(v),
  };
}

export type VentureSummary = Awaited<ReturnType<typeof ventureSummary>>;
export type VentureDetail = {
  protocol: VentureProtocol;
  live: LiveVenture | null;
  receipt: VentureReceipt | null;
  archived: boolean;
  venture: Venture;
  summary: VentureSummary;
};

async function settledDetail(
  protocol: VentureProtocol, receipt: VentureReceipt, archived: boolean,
): Promise<VentureDetail> {
  return {
    protocol, live: null, receipt, archived,
    venture: receipt.venture, summary: await ventureSummary(receipt.venture),
  };
}

export async function loadVentureDetail(
  plan: ProviderPlan, protocol: VentureProtocol, id: string,
): Promise<VentureDetail> {
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error("Invalid project ID.");
  const lib = await loadOffChainLibrary();
  const source = receiptSource("venture", protocol.policyId);
  const archived = source.archived(id);
  const live = archived ? null : await lib.getVenture(await createMeshProvider(plan), protocol, id);
  if (live) return {
    protocol, live, receipt: null, archived: false,
    venture: live.venture, summary: await ventureSummary(live.venture),
  };
  const read = await source.reader(id, publicReader(plan));
  const receipt = await lib.readVentureReceipt(protocol, id, read);
  if (!receipt) throw new Error("No active project or settlement found. Check the ID or retry after indexing.");
  return settledDetail(protocol, receipt, archived);
}

/** A missing history must not prevent refunds. A burn contradicting the live
 * snapshot should disable signing until we have verified which one is current. */
export async function activeVentureHistory(plan: ProviderPlan, protocol: VentureProtocol, live: LiveVenture) {
  const lib = await loadOffChainLibrary();
  const read = publicReader(plan);
  try {
    const history = await lib.readActiveVentureHistory(protocol, live, read);
    return { status: "active", history } as const;
  } catch (error) {
    if (!(error instanceof lib.StateAlreadySettled)) throw error;
    const receipt = await lib.readVentureReceipt(protocol, live.id, read).catch(() => null);
    return receipt
      ? { status: "settled", detail: await settledDetail(protocol, receipt, false) } as const
      : { status: "conflict" } as const;
  }
}
