import {
  applyParamsToScript,
  type IFetcher,
  networkConfig,
  type NetworkInput,
  resolveScriptHash,
  type TxBuilder,
  type UTxO,
} from "@meshsdk/core";
import { bundledBlueprint, findValidator, LANGUAGE_VERSION, type Blueprint } from "./blueprint.js";
import { type Club, clubBalance, decodeClubDatum } from "./club.js";
import { requireHash28 } from "./datum.js";
import { getDeployment } from "./deployments.js";
import {
  type CampaignProtocol, type StateScript, campaignAddress, readStateOutput,
} from "./protocol.js";
import { fetchAddressUtxosChecked } from "./settings.js";

export type ClubProtocol = StateScript & {
  networkId: 0;
  campaign: CampaignProtocol;
};

export type LiveClub = {
  id: string;
  unit: string;
  utxo: UTxO;
  lovelace: bigint;
  club: Club;
};

/** Apply the same guard before both the one-time publication and every spend. */
export function assertClubDeployment(
  protocol: ClubProtocol, network: NetworkInput, builder?: TxBuilder,
) {
  const config = networkConfig(network);
  if (config.networkId !== 0 || protocol.networkId !== 0 ||
      !(config.name === "devnet" || (config.name === "preprod" && config.magic === 1))) {
    throw new Error("Clubs are available on Cardano Preprod and local devnet only.");
  }
  if (builder && (builder.network.name !== config.name || builder.network.magic !== config.magic ||
      builder.network.networkId !== config.networkId)) {
    throw new Error("The transaction builder is configured for a different network.");
  }
  if (config.name === "preprod") {
    const registry = getDeployment("preprod");
    if (registry?.scriptHash !== protocol.campaign.policyId ||
        registry.club?.scriptHash !== protocol.scriptHash) {
      throw new Error("Unexpected campaign or club policy on Preprod.");
    }
  }
  const expected = resolveClubProtocol(protocol.campaign);
  if (expected.scriptHash !== protocol.scriptHash || expected.scriptCbor !== protocol.scriptCbor ||
      expected.policyId !== protocol.policyId || expected.address !== protocol.address) {
    throw new Error("The club script does not match the compiled deployment.");
  }
}

export function resolveClubProtocol(
  campaign: CampaignProtocol,
  blueprint: Blueprint | null = bundledBlueprint,
): ClubProtocol {
  if (!blueprint) throw new Error("Club blueprint missing. Run just build.");
  const policy = requireHash28(campaign.policyId, "campaign policy");
  if (campaign.networkId !== 0 || campaign.scriptHash !== policy ||
      campaign.address !== campaignAddress(policy, 0)) {
    throw new Error("A matching testnet campaign deployment is required.");
  }
  const code = findValidator(blueprint, "club.spend");
  if (code !== findValidator(blueprint, "club.mint")) {
    throw new Error("Club mint and spend validators differ.");
  }
  const scriptCbor = applyParamsToScript(code, [policy], "Mesh");
  const scriptHash = resolveScriptHash(scriptCbor, LANGUAGE_VERSION).toLowerCase();
  return {
    campaign, networkId: 0, scriptHash, policyId: scriptHash, scriptCbor,
    address: campaignAddress(scriptHash, 0),
  };
}

export function parseLiveClub(utxo: UTxO, protocol: ClubProtocol): LiveClub | null {
  const state = readStateOutput(utxo, protocol);
  if (!state) return null;
  try {
    const { id, unit, lovelace, datum } = state;
    const club = decodeClubDatum(datum, 0);
    if (lovelace !== clubBalance(club)) return null;
    return { id, unit, lovelace, club, utxo };
  } catch {
    return null;
  }
}

/** A tokenless reference script is expected. A malformed club token must
 * never be reported as an empty or closed club. */
export async function listClubs(
  provider: IFetcher,
  protocol: ClubProtocol,
  clubId?: string,
): Promise<LiveClub[]> {
  const id = clubId?.toLowerCase();
  if (id !== undefined && !/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid club ID.");
  const unit = id ? protocol.policyId + id : undefined;
  const outputs = await fetchAddressUtxosChecked(provider, protocol.address, unit);
  const seen = new Set<string>();
  const clubs: LiveClub[] = [];
  for (const utxo of outputs) {
    const key = `${utxo.input.txHash.toLowerCase()}#${utxo.input.outputIndex}`;
    if (seen.has(key)) throw new Error("Duplicate club outpoint from provider.");
    seen.add(key);
    const hasToken = utxo.output.amount.some(a => unit
      ? a.unit.toLowerCase() === unit
      : a.unit.toLowerCase().startsWith(protocol.policyId));
    if (!hasToken) continue;
    const parsed = parseLiveClub(utxo, protocol);
    if (!parsed) throw new Error("Unverifiable club output. Check the provider.");
    if (seen.has(parsed.id)) throw new Error("Multiple outputs claim the same club token.");
    seen.add(parsed.id);
    clubs.push(parsed);
  }
  return clubs;
}

export async function getClub(
  provider: IFetcher,
  protocol: ClubProtocol,
  id: string,
): Promise<LiveClub | null> {
  return (await listClubs(provider, protocol, id))[0] ?? null;
}
