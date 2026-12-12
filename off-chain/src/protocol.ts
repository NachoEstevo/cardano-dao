import {
  applyParamsToScript,
  core,
  type IFetcher,
  mConStr0,
  resolveDataHash,
  resolveScriptHash,
  scriptAddress,
  serializeAddressObj,
  serializePlutusScript,
  type UTxO,
} from "@meshsdk/core";

import {
  type Blueprint,
  bundledBlueprint,
  findValidator,
  LANGUAGE_VERSION,
} from "./blueprint.js";
import { type Campaign, campaignBalance, decodeCampaignDatum } from "./campaign.js";
import { requireHash28, sameAddress } from "./datum.js";
import type { ReferenceScriptLocation } from "./deployments.js";
import { fetchAddressUtxosChecked, type SettingsRef } from "./settings.js";

// Browser-safe parameterization of the `campaign` multivalidator and chain
// readers for live campaigns and published reference scripts. No Node-only
// imports are used.

/** Validator `<validator>.<purpose>` suffix inside the CIP-57 blueprint. */
export const CAMPAIGN_VALIDATOR_SUFFIX = "campaign.spend";

const HEX_RE = /^[0-9a-f]*$/i;
const HASH32_RE = /^[0-9a-f]{64}$/i;

/** A Plutus V3 script that mints and guards its own state tokens. */
export type StateScript = {
  networkId: 0 | 1;
  /** Double-CBOR-encoded parameterized Plutus V3 script bytes (hex). */
  scriptCbor: string;
  /** 28-byte hex hash of the parameterized script (equals `policyId`). */
  scriptHash: string;
  /** State token minting policy id (equals `scriptHash`). */
  policyId: string;
  /** Stake-less enterprise bech32 address of the validator. */
  address: string;
};

/** Parameterized `campaign` validator bound to one Settings instance. */
export type CampaignProtocol = StateScript & { settings: SettingsRef };

/** A live campaign read from an unspent output at the campaign address. */
export type LiveCampaign = {
  /** Campaign token asset name (32-byte lowercase hex). */
  id: string;
  /** Full asset unit (`policyId + id`). */
  unit: string;
  /** Current live UTxO at the campaign address. */
  utxo: UTxO;
  /** Total lovelace locked in the campaign UTxO. */
  lovelace: bigint;
  /** Decoded inline `Campaign` datum. */
  campaign: Campaign;
};

/** Seed output reference that uniquely names a created campaign token. */
export type CampaignSeed = {
  txHash: string;
  outputIndex: number;
};

/**
 * Whether `blueprint` (default: the build-time bundled blueprint) contains the
 * `campaign` validator. Returns `false` when the blueprint is absent or only
 * holds another starter validator.
 */
export function hasCampaignValidator(
  blueprint: Blueprint | null = bundledBlueprint,
): boolean {
  if (blueprint === null) return false;
  return blueprint.validators.some(
    (v) =>
      v.title === CAMPAIGN_VALIDATOR_SUFFIX ||
      v.title.endsWith(`.${CAMPAIGN_VALIDATOR_SUFFIX}`),
  );
}

/** Derive the stake-less enterprise campaign script address for `scriptHash`. */
export function campaignAddress(scriptHash: string, networkId: 0 | 1): string {
  const hash = requireHash28(scriptHash, "campaign script hash");
  return serializeAddressObj(scriptAddress(hash), networkId);
}

/**
 * Derive a campaign's token asset name: `blake2b_256` of the Plutus-data CBOR
 * of `OutputReference { transaction_id, output_index }`.
 */
export function campaignTokenName(seed: CampaignSeed): string {
  if (!HASH32_RE.test(seed.txHash)) {
    throw new Error("Invalid seed txHash: expected a 32-byte hex hash.");
  }
  if (!Number.isSafeInteger(seed.outputIndex) || seed.outputIndex < 0) {
    throw new Error("Invalid seed outputIndex: expected a non-negative integer.");
  }
  return resolveDataHash(
    mConStr0([seed.txHash.toLowerCase(), seed.outputIndex]),
    "Mesh",
  ).toLowerCase();
}

/**
 * Parameterize the `campaign` multivalidator with `(settings.policyId,
 * settings.tokenName)` and derive its script CBOR, hash (= policy id), and
 * stake-less enterprise address.
 */
export function resolveCampaignProtocol(options: {
  settings: SettingsRef;
  networkId: 0 | 1;
  blueprint?: Blueprint | null;
}): CampaignProtocol {
  const bp = options.blueprint === undefined ? bundledBlueprint : options.blueprint;
  if (bp === null) {
    throw new Error(
      "Campaign blueprint is not built yet. Run `just build` to compile the on-chain validators.",
    );
  }
  const compiledCode = findValidator(bp, CAMPAIGN_VALIDATOR_SUFFIX);
  const settingsPolicy = requireHash28(options.settings.policyId, "settings policyId");
  const settingsToken = options.settings.tokenName.toLowerCase();
  if (settingsToken.length % 2 !== 0 || !HEX_RE.test(settingsToken)) {
    throw new Error("Invalid settings tokenName: expected hex bytes.");
  }

  const scriptCbor = applyParamsToScript(
    compiledCode,
    [settingsPolicy, settingsToken],
    "Mesh",
  );
  const scriptHash = resolveScriptHash(scriptCbor, LANGUAGE_VERSION).toLowerCase();
  const { address } = serializePlutusScript(
    { code: scriptCbor, version: LANGUAGE_VERSION },
    undefined,
    options.networkId,
  );

  return {
    settings: options.settings,
    networkId: options.networkId,
    scriptCbor,
    scriptHash,
    policyId: scriptHash,
    address,
  };
}

/**
 * Campaigns and clubs each have one state token with a 32-byte name, ADA and
 * an inline datum. The caller validates its own datum and required balance.
 */
export function readStateOutput(
  utxo: UTxO,
  protocol: StateScript,
) {
  if (!sameAddress(utxo.output.address, protocol.address)) return null;
  // BlockfrostProvider and YaciProvider pass JSON null through into scriptHash
  // when an output carries no reference script, so check truthiness rather than
  // strict undefined.
  if (utxo.output.scriptRef || utxo.output.scriptHash) {
    return null;
  }
  if (!utxo.output.plutusData) return null;

  let lovelace = 0n;
  let seenLovelace = false;
  let token: { id: string; unit: string } | null = null;

  for (const item of utxo.output.amount) {
    if (typeof item.quantity !== "string" || !/^\d+$/.test(item.quantity)) {
      return null;
    }
    const qty = BigInt(item.quantity);
    if (item.unit === "lovelace") {
      if (seenLovelace) return null;
      seenLovelace = true;
      lovelace = qty;
      continue;
    }
    if (token !== null) return null;
    if (qty !== 1n) return null;
    const unitLower = item.unit.toLowerCase();
    if (!unitLower.startsWith(protocol.policyId)) return null;
    const id = unitLower.slice(protocol.policyId.length);
    if (!HASH32_RE.test(id)) return null;
    token = { id, unit: unitLower };
  }

  if (token === null || !seenLovelace) return null;
  return { ...token, lovelace, datum: utxo.output.plutusData };
}

export function parseLiveCampaign(
  utxo: UTxO,
  protocol: CampaignProtocol,
): LiveCampaign | null {
  const state = readStateOutput(utxo, protocol);
  if (!state) return null;
  try {
    const campaign = decodeCampaignDatum(state.datum, protocol.networkId);
    const { id, unit, lovelace } = state;
    if (lovelace !== campaignBalance(campaign)) return null;
    return { id, unit, utxo, lovelace, campaign };
  } catch {
    return null;
  }
}

function outpointKey(utxo: UTxO): string {
  return `${utxo.input.txHash.toLowerCase()}#${utxo.input.outputIndex}`;
}

/**
 * List all live campaigns at `protocol.address`. Silently skips reference
 * script outputs and arbitrary junk UTxOs sent to the script address.
 * Rejects duplicate outpoints, duplicate live campaign NFTs, and provider errors.
 */
export async function listCampaigns(
  fetcher: IFetcher,
  protocol: CampaignProtocol,
): Promise<LiveCampaign[]> {
  const utxos = await fetchAddressUtxosChecked(fetcher, protocol.address);
  const campaigns: LiveCampaign[] = [];
  const seenOutpoints = new Set<string>();
  const seenIds = new Set<string>();
  for (const utxo of utxos) {
    const outKey = outpointKey(utxo);
    if (seenOutpoints.has(outKey)) {
      throw new Error(
        `Provider returned duplicate outpoint ${outKey} at ${protocol.address}.`,
      );
    }
    seenOutpoints.add(outKey);
    const parsed = parseLiveCampaign(utxo, protocol);
    if (parsed !== null) {
      if (seenIds.has(parsed.id)) {
        throw new Error(
          `Multiple live UTxOs claim campaign token ${parsed.id} at ${protocol.address}.`,
        );
      }
      seenIds.add(parsed.id);
      campaigns.push(parsed);
    }
  }
  return campaigns;
}

/**
 * Look up a single live campaign by its 32-byte hex token name (`id`).
 * Returns `null` when the campaign does not exist or has already closed.
 * Rejects duplicate live campaign NFTs, duplicate outpoints, and provider errors.
 */
export async function getCampaign(
  fetcher: IFetcher,
  protocol: CampaignProtocol,
  id: string,
): Promise<LiveCampaign | null> {
  const normalized = id.toLowerCase();
  if (!HASH32_RE.test(normalized)) return null;
  const unit = protocol.policyId + normalized;
  const utxos = await fetchAddressUtxosChecked(fetcher, protocol.address, unit);
  const seenOutpoints = new Set<string>();
  const matches: LiveCampaign[] = [];
  for (const utxo of utxos) {
    const outKey = outpointKey(utxo);
    if (seenOutpoints.has(outKey)) {
      throw new Error(
        `Provider returned duplicate outpoint ${outKey} at ${protocol.address}.`,
      );
    }
    seenOutpoints.add(outKey);
    const parsed = parseLiveCampaign(utxo, protocol);
    if (parsed !== null && parsed.id === normalized) {
      matches.push(parsed);
    }
  }
  if (matches.length > 1) {
    throw new Error(
      `Multiple live UTxOs claim campaign token ${normalized} at ${protocol.address}.`,
    );
  }
  return matches[0] ?? null;
}

/**
 * Extract the Plutus V3 script hash from a UTxO's `scriptRef` CBOR, or `null`
 * if absent or not a Plutus V3 script.
 */
function scriptRefHash(scriptRefCbor: string): string | null {
  try {
    const parsed = core.fromScriptRef(scriptRefCbor);
    if (
      parsed &&
      "code" in parsed &&
      "version" in parsed &&
      parsed.version === LANGUAGE_VERSION
    ) {
      return resolveScriptHash(parsed.code, parsed.version).toLowerCase();
    }
    return null;
  } catch {
    return null;
  }
}

function referenceScriptStatus(
  utxo: UTxO,
  protocol: StateScript,
): "verified" | "unverified" | "unrelated" {
  if (!sameAddress(utxo.output.address, protocol.address)) return "unrelated";
  // Must be tokenless so the spending validator can never spend it.
  if (utxo.output.amount.some((a) => a.unit !== "lovelace")) return "unrelated";
  const declaredHash = utxo.output.scriptHash?.toLowerCase();
  if (utxo.output.scriptRef && scriptRefHash(utxo.output.scriptRef) === protocol.scriptHash) {
    return declaredHash && declaredHash !== protocol.scriptHash ? "unverified" : "verified";
  }
  return declaredHash === protocol.scriptHash ? "unverified" : "unrelated";
}

/** Verify the address, assets and actual Plutus V3 bytes before using a reference. */
export function isMatchingReferenceScriptUtxo(utxo: UTxO, protocol: StateScript): boolean {
  return referenceScriptStatus(utxo, protocol) === "verified";
}

/**
 * Find a published, tokenless reference script UTxO at `protocol.address` whose
 * script hash matches `protocol.scriptHash`. Returns `null` when none is
 * published. Rethrows provider/network errors.
 */
export async function findReferenceScript(
  fetcher: IFetcher,
  protocol: StateScript,
  hint?: ReferenceScriptLocation,
): Promise<UTxO | null> {
  const utxos = await fetchAddressUtxosChecked(fetcher, protocol.address);
  let first: UTxO | null = null;
  let unverified = false;
  for (const utxo of utxos) {
    const status = referenceScriptStatus(utxo, protocol);
    if (status === "unverified") unverified = true;
    if (status !== "verified") continue;
    if (!hint || (
      utxo.input.txHash.toLowerCase() === hint.txHash.toLowerCase() &&
      utxo.input.outputIndex === hint.outputIndex
    )) return utxo;
    first ??= utxo;
  }
  if (first === null && unverified) {
    throw new Error("Cannot verify the reference script bytes reported by the provider.");
  }
  return first;
}
