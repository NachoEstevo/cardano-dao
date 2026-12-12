import { applyParamsToScript, type NetworkInput, resolveScriptHash, type TxBuilder } from "@meshsdk/core";
import { type Blueprint, bundledBlueprint, findValidator, LANGUAGE_VERSION } from "./blueprint.js";
import { parseAddress, requireHash28, requireHexBytes } from "./datum.js";
import { getDeployment } from "./deployments.js";
import { campaignAddress, type StateScript } from "./protocol.js";
import { type SettingsRef, settingsRefFor } from "./settings.js";
import { ensureTestDeployment } from "./state-reader.js";

type Kind = "treasury" | "venture";

export type MemberProtocol<K extends Kind> = StateScript & { kind: K; networkId: 0; settings: SettingsRef };

/** Both policies are parameterized by the Settings NFT. Clubs use a different, campaign-derived policy. */
export function memberProtocol<K extends Kind>(
  kind: K, settings: SettingsRef, blueprint: Blueprint | null = bundledBlueprint,
): MemberProtocol<K> {
  const label = kind === "treasury" ? "Treasury" : "Venture";
  if (!blueprint) throw new Error(`${label} blueprint missing. Run just build.`);
  const policy = requireHash28(settings.policyId, "Settings policy");
  const token = requireHexBytes(settings.tokenName, "Settings token");
  const address = parseAddress(settings.address);
  if (token.length > 64 || address?.networkId !== 0 || address.payment.kind !== "script" ||
      address.payment.hash !== policy) {
    throw new Error("A matching testnet Settings deployment is required.");
  }
  const script = findValidator(blueprint, `${kind}.spend`);
  if (script !== findValidator(blueprint, `${kind}.mint`)) {
    throw new Error(`${label} mint and spend validators differ.`);
  }
  const scriptCbor = applyParamsToScript(script, [policy, token], "Mesh");
  const scriptHash = resolveScriptHash(scriptCbor, LANGUAGE_VERSION).toLowerCase();
  return {
    kind, networkId: 0, settings, policyId: scriptHash, scriptHash, scriptCbor,
    address: campaignAddress(scriptHash, 0),
  };
}

export function assertMemberDeployment(
  kind: Kind, protocol: MemberProtocol<Kind>, network: NetworkInput, builder?: TxBuilder,
) {
  const config = ensureTestDeployment(protocol, network, builder);
  if (config.name === "preprod") {
    const deployment = getDeployment("preprod");
    if (!deployment || deployment[kind]?.scriptHash !== protocol.scriptHash) {
      throw new Error(`Unexpected ${kind} policy on Preprod.`);
    }
    const registered = settingsRefFor(deployment.settings, 0);
    const { address, policyId, tokenName } = protocol.settings;
    if (registered.address !== address || registered.policyId !== policyId || registered.tokenName !== tokenName) {
      throw new Error(`Unexpected ${kind} Settings on Preprod.`);
    }
  }
  const expected = memberProtocol(kind, protocol.settings);
  if (protocol.kind !== kind || protocol.address !== expected.address ||
      protocol.scriptHash !== expected.scriptHash || protocol.policyId !== expected.policyId ||
      protocol.scriptCbor !== expected.scriptCbor) {
    throw new Error(`The ${kind} script does not match the compiled deployment.`);
  }
}
