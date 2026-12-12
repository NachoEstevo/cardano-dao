import type { IFetcher, NetworkInput, TxBuilder, UTxO } from "@meshsdk/core";
import type { Blueprint } from "./blueprint.js";
import { assertMemberDeployment, memberProtocol, type MemberProtocol } from "./member-protocol.js";
import { readStateOutput } from "./protocol.js";
import type { SettingsRef } from "./settings.js";
import { listMemberStates } from "./state-reader.js";
import { decodeTreasuryDatum, type Treasury, treasuryBalance } from "./treasury.js";

export type TreasuryProtocol = MemberProtocol<"treasury">;

export type LiveTreasury = {
  id: string;
  unit: string;
  utxo: UTxO;
  lovelace: bigint;
  treasury: Treasury;
};

export function resolveTreasuryProtocol(settings: SettingsRef, blueprint?: Blueprint | null): TreasuryProtocol {
  return memberProtocol("treasury", settings, blueprint);
}

export function assertTreasuryDeployment(
  protocol: TreasuryProtocol, network: NetworkInput, builder?: TxBuilder,
): void {
  assertMemberDeployment("treasury", protocol, network, builder);
}

export function parseLiveTreasury(utxo: UTxO, protocol: TreasuryProtocol): LiveTreasury | null {
  const state = readStateOutput(utxo, protocol);
  if (!state) return null;
  try {
    const { id, unit, lovelace, datum } = state;
    const treasury = decodeTreasuryDatum(datum, 0);
    if (lovelace !== treasuryBalance(treasury)) return null;
    return { id, unit, lovelace, treasury, utxo };
  } catch {
    return null;
  }
}

export function listTreasuries(
  provider: IFetcher, protocol: TreasuryProtocol, id?: string,
): Promise<LiveTreasury[]> {
  return listMemberStates(provider, protocol, id, "treasury", parseLiveTreasury);
}

export async function getTreasury(
  provider: IFetcher, protocol: TreasuryProtocol, id: string,
): Promise<LiveTreasury | null> {
  return (await listTreasuries(provider, protocol, id))[0] ?? null;
}
