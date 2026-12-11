import { bundledBlueprint } from "./blueprint.generated.js";

// Loader for the CIP-57 Plutus blueprint inlined at build time from
// ../blueprint/plutus.json by scripts/bundle-blueprint.mjs. No Node-only
// imports are used so frontends can import this module directly.

/** Plutus language version the on-chain validators target. */
export const LANGUAGE_VERSION = "V3" as const;

/**
 * Shape of the CIP-57 blueprint produced by `aiken build`. Only the fields
 * off-chain code reads are typed; index signatures tolerate other metadata.
 */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/** The blueprint inlined at build time, or null when on-chain has not been built. */
export { bundledBlueprint };

/** Whether a blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/**
 * Find a validator's compiled code by `<validator>.<purpose>` suffix (e.g.
 * `"campaign.spend"`), independent of the Aiken module prefix.
 */
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(
      `Validator "${suffix}" not found in blueprint. Available: ${known}`,
    );
  }
  return validator.compiledCode;
}
