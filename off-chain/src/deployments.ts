import type { SettingsDeployment } from "./settings.js";

// Versioned registry of public network deployments. Each entry binds a
// Settings deployment to the expected parameterized `campaign` script hash so
// the app detects Aiken or blueprint drift instead of silently showing zero
// campaigns. No Node-only APIs are used.

/** Public Cardano networks tracked in the deployment registry. */
export type PublicNetwork = "preview" | "preprod" | "mainnet";

/** On-chain location of a published reference script UTxO. */
export type ReferenceScriptLocation = {
  txHash: string;
  outputIndex: number;
};

/** Recorded protocol deployment for a public network. */
export type NetworkDeployment = {
  /** Settings instance that campaign creation reads as a reference input. */
  settings: SettingsDeployment;
  /** Expected 28-byte hex hash of the parameterized `campaign` validator. */
  scriptHash: string;
  /** Optional published reference script UTxO at the campaign address. */
  referenceScript?: ReferenceScriptLocation;
  /** Backer clubs deployed against this exact campaign policy. */
  club?: { scriptHash: string; referenceScript: ReferenceScriptLocation };
  /** Fixed-term member treasury anchored to the same Settings instance. */
  treasury?: { scriptHash: string; referenceScript?: ReferenceScriptLocation };
  /** Backer projects bind the sales split before accepting funds. */
  venture?: { scriptHash: string; referenceScript?: ReferenceScriptLocation };
};

/** Result of comparing a locally compiled script hash against a deployment. */
export type DeploymentVerification =
  | { ok: true; scriptHash: string }
  | {
      ok: false;
      expectedScriptHash: string;
      compiledScriptHash: string;
      message: string;
    };

/**
 * Versioned public network deployments. Entries stay `null` until the protocol
 * is deployed on that network and its Settings + script hash are recorded here.
 */
export const DEPLOYMENTS: Readonly<Record<PublicNetwork, NetworkDeployment | null>> = {
  preview: null,
  preprod: {
    settings: {
      seedUtxo: { txHash: "a0752305363c3b308ad33dc36e1e2b6765d38f92857609f56aa2cb96b41ef1d8", outputIndex: 1 },
      authKeyHash: "21654b609a91433acdad1b53dfe38e220b99f179b59a806fff84fc07",
      applyDelay: 0,
      network: "preprod", networkId: 0,
      launchTxHash: "13b2e05fc00fc6dec3641f732f4704a1dc692408d3be92846ff682a74b173f02",
      policyId: "948671f7cbf46750c284f92772b7bf668ad759868eda4b4a24ca048e",
    },
    scriptHash: "932757e8b54472757783d56f139d693419b038a09b6946754ce479f8",
    referenceScript: { txHash: "78f039529fb5dc4ca56881fea9efc766f0cf45705745af77e2a00452c2f5fbe5", outputIndex: 0 },
    venture: {
      scriptHash: "b5a8f9374de0d14d6c7d380c6243aeab7ab416fc8f843465ac760aed",
    },
    treasury: {
      scriptHash: "c526241d07dcc6efd72daa48cc6fb5a5bb4c8514e5cac386afd69de5",
      referenceScript: { txHash: "8c03d5a1ad617f4d14ff7ed816db6114a32ba1d71a2cd598e4e54414cae0cf7a", outputIndex: 0 },
    },
    club: {
      scriptHash: "18cff79b4358dbc418af62e973e2966a781ba9eecadea7c4dcfb4805",
      referenceScript: { txHash: "88dba3f95da61f735111d57075de71b6435b88d89a8be7375fcb0ba169f43553", outputIndex: 0 },
    },
  },
  mainnet: null,
};

/** Return the recorded deployment for `network`, or `null` when undeployed. */
export function getDeployment(network: PublicNetwork): NetworkDeployment | null {
  return DEPLOYMENTS[network];
}

/**
 * Verify that the locally compiled parameterized `campaign` script hash matches
 * the recorded deployment hash. Returns a clear mismatch diagnostic instead of
 * letting callers silently query an empty script address after compiler drift.
 */
export function verifyDeploymentScriptHash(
  deployment: NetworkDeployment,
  compiledScriptHash: string,
): DeploymentVerification {
  const expected = deployment.scriptHash.toLowerCase();
  const actual = compiledScriptHash.toLowerCase();
  if (expected === actual) {
    return { ok: true, scriptHash: actual };
  }
  return {
    ok: false,
    expectedScriptHash: expected,
    compiledScriptHash: actual,
    message:
      `Compiled campaign script hash (${actual}) does not match the recorded ` +
      `deployment hash (${expected}). Rebuild on-chain with the pinned Aiken ` +
      `version or update the deployment record.`,
  };
}
