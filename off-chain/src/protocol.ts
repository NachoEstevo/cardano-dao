import {
  applyParamsToScript,
  BlockfrostProvider,
  core,
  type IFetcher,
  mConStr0,
  resolveDataHash,
  resolveScriptHash,
  scriptAddress,
  serializeAddressObj,
  serializePlutusScript,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";

import {
  type Blueprint,
  bundledBlueprint,
  findValidator,
  LANGUAGE_VERSION,
} from "./blueprint.js";
import { type Campaign, decodeCampaignDatum } from "./campaign.js";
import { requireHash28, sameAddress } from "./datum.js";
import type { ReferenceScriptLocation } from "./deployments.js";
import type { SettingsRef } from "./settings.js";

// Browser-safe parameterization of the `campaign` multivalidator and chain
// readers for live campaigns and published reference scripts. No Node-only
// imports are used.

/** Validator `<validator>.<purpose>` suffix inside the CIP-57 blueprint. */
export const CAMPAIGN_VALIDATOR_SUFFIX = "campaign.spend";

const HEX_RE = /^[0-9a-f]*$/i;
const HASH32_RE = /^[0-9a-f]{64}$/i;

/** Parameterized `campaign` validator bound to one Settings instance. */
export type CampaignProtocol = {
  settings: SettingsRef;
  networkId: 0 | 1;
  /** Double-CBOR-encoded parameterized Plutus V3 script bytes (hex). */
  scriptCbor: string;
  /** 28-byte hex hash of the parameterized script (equals `policyId`). */
  scriptHash: string;
  /** Campaign token minting policy id (equals `scriptHash`). */
  policyId: string;
  /** Stake-less enterprise bech32 address of the campaign validator. */
  address: string;
};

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
 * Parse a single UTxO as a live campaign under `protocol`, or return `null` if
 * it is not a valid campaign output (e.g., reference script, junk ADA, foreign
 * tokens, missing/malformed datum).
 */
export function parseLiveCampaign(
  utxo: UTxO,
  protocol: CampaignProtocol,
): LiveCampaign | null {
  if (!sameAddress(utxo.output.address, protocol.address)) return null;
  // BlockfrostProvider and YaciProvider pass JSON null through into scriptHash
  // when an output carries no reference script, so check truthiness rather than
  // strict undefined.
  if (utxo.output.scriptRef || utxo.output.scriptHash) {
    return null;
  }
  if (!utxo.output.plutusData) return null;

  let lovelace = 0n;
  let campaignAsset: { id: string; unit: string } | null = null;

  for (const item of utxo.output.amount) {
    if (item.unit === "lovelace") {
      lovelace += BigInt(item.quantity);
      continue;
    }
    // Spec Rules 2 & 7: a campaign output holds only lovelace and exact qty 1
    // of a single token under the campaign policy.
    if (campaignAsset !== null) return null;
    if (item.quantity !== "1") return null;
    const unitLower = item.unit.toLowerCase();
    if (!unitLower.startsWith(protocol.policyId)) return null;
    const id = unitLower.slice(protocol.policyId.length);
    if (!HASH32_RE.test(id)) return null;
    campaignAsset = { id, unit: unitLower };
  }

  if (campaignAsset === null) return null;

  try {
    const campaign = decodeCampaignDatum(utxo.output.plutusData, protocol.networkId);
    return {
      id: campaignAsset.id,
      unit: campaignAsset.unit,
      utxo,
      lovelace,
      campaign,
    };
  } catch {
    return null;
  }
}

/**
 * Both BlockfrostProvider and YaciProvider catch every HTTP/network failure in
 * fetchAddressUTxOs and return `[]` so unused addresses do not throw on 404.
 * Probe the latest block when an empty result comes back so provider failures
 * propagate instead of looking like zero campaigns.
 */
async function fetchAddressUtxosChecked(
  fetcher: IFetcher,
  address: string,
  asset?: string,
): Promise<UTxO[]> {
  const utxos =
    asset === undefined
      ? await fetcher.fetchAddressUTxOs(address)
      : await fetcher.fetchAddressUTxOs(address, asset);
  if (utxos.length === 0) {
    if (fetcher instanceof BlockfrostProvider) {
      await fetcher.get("blocks/latest");
    } else if (fetcher instanceof YaciProvider) {
      await fetcher.fetchLatestBlock();
    }
  }
  return utxos;
}

/**
 * List all live campaigns at `protocol.address`. Silently skips reference
 * script outputs and arbitrary junk UTxOs sent to the script address.
 * Rethrows provider/network errors.
 */
export async function listCampaigns(
  fetcher: IFetcher,
  protocol: CampaignProtocol,
): Promise<LiveCampaign[]> {
  const utxos = await fetchAddressUtxosChecked(fetcher, protocol.address);
  const campaigns: LiveCampaign[] = [];
  for (const utxo of utxos) {
    const parsed = parseLiveCampaign(utxo, protocol);
    if (parsed !== null) campaigns.push(parsed);
  }
  return campaigns;
}

/**
 * Look up a single live campaign by its 32-byte hex token name (`id`).
 * Returns `null` when the campaign does not exist or has already closed.
 * Rethrows provider/network errors.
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
  for (const utxo of utxos) {
    const parsed = parseLiveCampaign(utxo, protocol);
    if (parsed !== null && parsed.id === normalized) return parsed;
  }
  return null;
}

/**
 * Extract the Plutus script hash from a UTxO's `scriptRef` CBOR, or `null` if
 * absent or not a Plutus script.
 */
function scriptRefHash(scriptRefCbor: string): string | null {
  try {
    const parsed = core.fromScriptRef(scriptRefCbor);
    if (parsed && "code" in parsed && "version" in parsed) {
      return resolveScriptHash(parsed.code, parsed.version).toLowerCase();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Check whether `utxo` is a tokenless output at `protocol.address` carrying a
 * reference script whose hash explicitly matches `protocol.scriptHash`.
 */
export function isMatchingReferenceScriptUtxo(
  utxo: UTxO,
  protocol: CampaignProtocol,
): boolean {
  if (!sameAddress(utxo.output.address, protocol.address)) return false;
  // Must be tokenless so the campaign spending validator can never spend it.
  if (utxo.output.amount.some((a) => a.unit !== "lovelace")) return false;

  const declaredHash = utxo.output.scriptHash
    ? utxo.output.scriptHash.toLowerCase()
    : undefined;
  const refCbor = utxo.output.scriptRef || undefined;
  if (declaredHash === undefined && refCbor === undefined) return false;
  if (declaredHash !== undefined && declaredHash !== protocol.scriptHash) {
    return false;
  }
  if (refCbor !== undefined && scriptRefHash(refCbor) !== protocol.scriptHash) {
    return false;
  }
  return true;
}

/**
 * Find a published, tokenless reference script UTxO at `protocol.address` whose
 * script hash matches `protocol.scriptHash`. Returns `null` when none is
 * published. Rethrows provider/network errors.
 */
export async function findReferenceScript(
  fetcher: IFetcher,
  protocol: CampaignProtocol,
  hint?: ReferenceScriptLocation,
): Promise<UTxO | null> {
  const utxos = await fetchAddressUtxosChecked(fetcher, protocol.address);
  if (hint !== undefined) {
    const hintedHash = hint.txHash.toLowerCase();
    const hinted = utxos.find(
      (u) =>
        u.input.txHash.toLowerCase() === hintedHash &&
        u.input.outputIndex === hint.outputIndex &&
        isMatchingReferenceScriptUtxo(u, protocol),
    );
    if (hinted !== undefined) return hinted;
  }
  return utxos.find((u) => isMatchingReferenceScriptUtxo(u, protocol)) ?? null;
}
