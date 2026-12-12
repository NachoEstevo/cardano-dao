import type { NetworkInput, TxBuilder } from "@meshsdk/core";
import type { Terms } from "./campaign.js";
import { isHash28, parseAddress } from "./datum.js";
import { getDeployment } from "./deployments.js";
import { type CampaignProtocol, resolveCampaignProtocol } from "./protocol.js";
import { settingsRefFor } from "./settings.js";
import { ensureTestDeployment } from "./state-reader.js";

export type LaunchSigners = "developer" | "team";

/** Only this exact mint is shared. The signatures convey no right to pay a milestone. */
export function launchKeys(terms: Terms, mode: LaunchSigners): string[] {
  if (mode !== "developer" && mode !== "team") throw new Error("Unknown joint launch mode.");
  const sponsor = parseAddress(terms.sponsor);
  const developer = parseAddress(terms.developer);
  if (sponsor?.networkId !== 0 || sponsor.payment.kind !== "key" ||
      developer?.networkId !== 0 || developer.payment.kind !== "key" ||
      !terms.approvers.every(isHash28)) {
    throw new Error("A joint launch requires testnet payment keys.");
  }
  const hidden = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF\p{Cs}]/u;
  if (terms.titleHex !== undefined || terms.briefHex !== undefined ||
      [terms.title, terms.brief].some(text => !text.trim() || hidden.test(text))) {
    throw new Error("Use readable UTF-8 text without hidden controls for a joint launch.");
  }
  const keys = [sponsor.payment.hash, developer.payment.hash];
  if (mode === "team") keys.push(...terms.approvers.map(k => k.toLowerCase()));
  return [...new Set(keys)];
}

export function assertLaunchDeployment(protocol: CampaignProtocol, network: NetworkInput, builder?: TxBuilder) {
  const config = ensureTestDeployment(protocol, network, builder);
  const local = resolveCampaignProtocol({ settings: protocol.settings, networkId: 0 });
  if (protocol.address !== local.address || protocol.policyId !== local.policyId ||
      protocol.scriptHash !== local.scriptHash || protocol.scriptCbor !== local.scriptCbor) {
    throw new Error("The campaign launch does not match the compiled validator.");
  }
  if (config.name === "preprod") {
    const deployment = getDeployment("preprod");
    if (!deployment || deployment.scriptHash !== protocol.policyId) throw new Error("Unknown Preprod campaign.");
    const settings = settingsRefFor(deployment.settings, 0);
    if (protocol.settings.address !== settings.address || protocol.settings.policyId !== settings.policyId ||
        protocol.settings.tokenName !== settings.tokenName) throw new Error("Unknown Preprod Settings.");
  }
}
