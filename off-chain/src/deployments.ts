import type { SettingsDeployment } from "./settings.js";

// Versioned registry of public network deployments. Each entry binds a
// Settings deployment to the expected parameterized `campaign` script hash so
// the app detects Aiken or blueprint drift instead of silently showing zero
// campaigns. No Node-only APIs are used.

/** Public Cardano networks tracked in the deployment registry. */
export type PublicNetwork = "preview" | "preprod" | "mainnet";

/** On-chain location of a published campaign reference script UTxO. */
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
  preprod: null,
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
