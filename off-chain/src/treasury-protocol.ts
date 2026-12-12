import {
  applyParamsToScript, type IFetcher, type NetworkInput, resolveScriptHash, type TxBuilder, type UTxO,
} from "@meshsdk/core";
import { type Blueprint, bundledBlueprint, findValidator, LANGUAGE_VERSION } from "./blueprint.js";
import { parseAddress, requireHash28, requireHexBytes } from "./datum.js";
import { getDeployment } from "./deployments.js";
import { campaignAddress, readStateOutput, type StateScript } from "./protocol.js";
import { type SettingsRef, settingsRefFor } from "./settings.js";
import { ensureTestDeployment, listMemberStates } from "./state-reader.js";
import { decodeTreasuryDatum, type Treasury, treasuryBalance } from "./treasury.js";

export type TreasuryProtocol = StateScript & {
  kind: "treasury";
  networkId: 0;
  settings: SettingsRef;
};

export type LiveTreasury = {
  id: string;
  unit: string;
  utxo: UTxO;
  lovelace: bigint;
  treasury: Treasury;
};

export function resolveTreasuryProtocol(
  settings: SettingsRef, blueprint: Blueprint | null = bundledBlueprint,
): TreasuryProtocol {
  if (!blueprint) throw new Error("Treasury blueprint missing. Run just build.");
  const policy = requireHash28(settings.policyId, "Settings policy");
  const token = requireHexBytes(settings.tokenName, "Settings token");
  const address = parseAddress(settings.address);
  if (token.length > 64 || address?.networkId !== 0 || address.payment.kind !== "script" ||
      address.payment.hash !== policy) {
    throw new Error("A matching testnet Settings deployment is required.");
  }
  const script = findValidator(blueprint, "treasury.spend");
  if (script !== findValidator(blueprint, "treasury.mint")) {
    throw new Error("Treasury mint and spend validators differ.");
  }
  const scriptCbor = applyParamsToScript(script, [policy, token], "Mesh");
  const scriptHash = resolveScriptHash(scriptCbor, LANGUAGE_VERSION).toLowerCase();
  return {
    kind: "treasury", networkId: 0, settings, policyId: scriptHash, scriptHash, scriptCbor,
    address: campaignAddress(scriptHash, 0),
  };
}

export function assertTreasuryDeployment(
  protocol: TreasuryProtocol, network: NetworkInput, builder?: TxBuilder,
): void {
  const config = ensureTestDeployment(protocol, network, builder);
  if (config.name === "preprod") {
    const deployment = getDeployment("preprod");
    if (!deployment || deployment.treasury?.scriptHash !== protocol.scriptHash) {
      throw new Error("Unexpected treasury policy on Preprod.");
    }
    const registered = settingsRefFor(deployment.settings, 0);
    const { address, policyId, tokenName } = protocol.settings;
    if (registered.address !== address || registered.policyId !== policyId || registered.tokenName !== tokenName) {
      throw new Error("Unexpected treasury Settings on Preprod.");
    }
  }
  const expected = resolveTreasuryProtocol(protocol.settings);
  if (protocol.kind !== "treasury" || protocol.address !== expected.address ||
      protocol.scriptHash !== expected.scriptHash || protocol.policyId !== expected.policyId ||
      protocol.scriptCbor !== expected.scriptCbor) {
    throw new Error("The treasury script does not match the compiled deployment.");
  }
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
