import type { IFetcher, NetworkInput, TxBuilder, UTxO } from "@meshsdk/core";
import type { Blueprint } from "./blueprint.js";
import { assertMemberDeployment, memberProtocol, type MemberProtocol } from "./member-protocol.js";
import { readStateOutput } from "./protocol.js";
import type { SettingsRef } from "./settings.js";
import { listMemberStates } from "./state-reader.js";
import { decodeVentureDatum, type Venture, ventureBalance } from "./venture.js";

export type VentureProtocol = MemberProtocol<"venture">;

export type LiveVenture = {
  id: string;
  unit: string;
  utxo: UTxO;
  lovelace: bigint;
  venture: Venture;
};

export function resolveVentureProtocol(settings: SettingsRef, blueprint?: Blueprint | null): VentureProtocol {
  return memberProtocol("venture", settings, blueprint);
}

export function assertVentureDeployment(
  protocol: VentureProtocol, network: NetworkInput, builder?: TxBuilder,
): void {
  assertMemberDeployment("venture", protocol, network, builder);
}

export function parseLiveVenture(utxo: UTxO, protocol: VentureProtocol): LiveVenture | null {
  const state = readStateOutput(utxo, protocol);
  if (!state) return null;
  try {
    const { id, unit, lovelace, datum } = state;
    const venture = decodeVentureDatum(datum, 0);
    if (lovelace !== ventureBalance(venture)) return null;
    return { id, unit, lovelace, venture, utxo };
  } catch {
    return null;
  }
}

export function listVentures(
  provider: IFetcher, protocol: VentureProtocol, id?: string,
): Promise<LiveVenture[]> {
  return listMemberStates(provider, protocol, id, "venture", parseLiveVenture);
}

export async function getVenture(
  provider: IFetcher, protocol: VentureProtocol, id: string,
): Promise<LiveVenture | null> {
  return (await listVentures(provider, protocol, id))[0] ?? null;
}
