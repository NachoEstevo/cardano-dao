import { applyCborEncoding, resolveScriptHash } from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";

// Adapted from cardano-init v0.6.1 (Apache-2.0, src/contract.ts); modified for Cardao Build.
// Loader for the CIP-57 Plutus blueprint inlined at build time from
// ../blueprint/plutus.json by scripts/bundle-blueprint.mjs. No Node-only
// imports are used so frontends can import this module directly.

/** Plutus language version the on-chain validators target. */
export const LANGUAGE_VERSION = "V3" as const;

const COMPILED_HEX_RE = /^(?:[0-9a-f]{2})+$/i;
const HASH28_RE = /^[0-9a-f]{56}$/i;

/**
 * Shape of the CIP-57 blueprint produced by `aiken build`. Only the fields
 * off-chain code reads are typed; index signatures tolerate other metadata.
 */
export type Blueprint = {
  preamble?: { plutusVersion?: string; [key: string]: unknown };
  validators: {
    title: string;
    compiledCode: string;
    hash?: string;
    [key: string]: unknown;
  }[];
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
 * `"campaign.spend"`), independent of the Aiken module prefix. Enforces Plutus
 * V3 preamble (when present), unique suffix match, valid hex compiledCode, and
 * script hash integrity (when `hash` is declared in the blueprint).
 */
export function findValidator(blueprint: Blueprint, suffix: string): string {
  if (typeof suffix !== "string" || suffix.trim().length === 0) {
    throw new Error("Validator suffix must be a non-empty string.");
  }
  if (
    blueprint.preamble?.plutusVersion !== undefined &&
    String(blueprint.preamble.plutusVersion).toLowerCase() !== "v3"
  ) {
    throw new Error(
      `Unsupported blueprint Plutus version "${String(blueprint.preamble.plutusVersion)}": expected "v3".`,
    );
  }
  if (!Array.isArray(blueprint.validators)) {
    throw new Error("Invalid blueprint: missing validators array.");
  }
  const matches = blueprint.validators.filter(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (matches.length === 0) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(
      `Validator "${suffix}" not found in blueprint. Available: ${known}`,
    );
  }
  if (matches.length > 1) {
    const matched = matches.map((v) => v.title).join(", ");
    throw new Error(
      `Ambiguous validator suffix "${suffix}" in blueprint. Matched: ${matched}`,
    );
  }
  const validator = matches[0]!;
  if (
    typeof validator.compiledCode !== "string" ||
    !COMPILED_HEX_RE.test(validator.compiledCode)
  ) {
    throw new Error(`Invalid compiledCode hex for validator "${validator.title}".`);
  }
  if (validator.hash !== undefined) {
    if (typeof validator.hash !== "string" || !HASH28_RE.test(validator.hash)) {
      throw new Error(`Invalid hash for validator "${validator.title}": expected 28-byte hex.`);
    }
    const computed = resolveScriptHash(
      applyCborEncoding(validator.compiledCode),
      LANGUAGE_VERSION,
    ).toLowerCase();
    if (computed !== validator.hash.toLowerCase()) {
      throw new Error(
        `Validator "${validator.title}" hash mismatch: blueprint declares ${validator.hash}, compiledCode hashes to ${computed}.`,
      );
    }
  }
  return validator.compiledCode;
}
