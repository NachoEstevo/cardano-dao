import {
  BuiltTx,
  core,
  customNetwork,
  type Data,
  DEFAULT_PROTOCOL_PARAMETERS,
  guard,
  type IFetcher,
  type ISubmitter,
  mConStr0,
  mConStr1,
  mConStr2,
  minCoin,
  mint,
  networkConfig,
  type NetworkInput,
  output,
  type Payer,
  type PlutusScriptInput,
  pubKeyAddress,
  referenceInput,
  type RequiredKey,
  resolveTxHash,
  scriptAddress,
  serializeAddressObj,
  signedKeyHashes,
  type Signer,
  slotAt,
  spend,
  timeAt,
  TxBuilder,
  TxBuildError,
  type TxPart,
  type UTxO,
  validity,
} from "@meshsdk/core";

import { LANGUAGE_VERSION } from "./blueprint.js";
import {
  applyContribution,
  applyPayment,
  type Campaign,
  campaignBalance,
  campaignDatum,
  campaignPrice,
  MAX_CONTRIBUTORS_CAP,
  MAX_EVIDENCE_BYTES,
  nextMilestone,
  type Position,
  refundAmounts,
  refundDueAt,
  type Terms,
  validateTerms,
} from "./campaign.js";
import type { CosignInspection } from "./cosign.js";
import { encodeAddressData, isHash28, parseAddress, utf8ToHex } from "./datum.js";
import type { ReferenceScriptLocation } from "./deployments.js";
import {
  type CampaignProtocol,
  type CampaignSeed,
  campaignTokenName,
  findReferenceScript,
  isMatchingReferenceScriptUtxo,
  type LiveCampaign,
} from "./protocol.js";
import { chainTime, decodeSettings, findSettingsUtxo, holdsSettingsNft } from "./settings.js";

// Browser-safe unsigned transaction builders, worst-case reserve sizing,
// inward slot rounding, and minimal cosigning helpers for Cardao Build.
// No Node-only APIs are imported so both CLI and browser wallets can share it.

/** Default Cardano Conway `coinsPerUtxoByte` (Preprod / Mainnet: 4,310 lovelace/byte). */
export const DEFAULT_COINS_PER_UTXO_BYTE = BigInt(
  DEFAULT_PROTOCOL_PARAMETERS.coinsPerUtxoSize,
);

/** Default safety headroom added on top of the exact worst-case min-UTxO (0.5 ada). */
export const DEFAULT_RESERVE_MARGIN_LOVELACE = 500_000n;

/** Default validity TTL on public networks for Create / Contribute / due Refund (2 h). */
export const DEFAULT_TX_TTL_MS = 2 * 60 * 60 * 1000;

/** Default validity TTL on public networks for multi-sig Pay / early Refund (6 h). */
export const DEFAULT_COSIGN_TTL_MS = 6 * 60 * 60 * 1000;

/** Default validity TTL on local devnets (short slot horizon) for Create / Contribute / Refund. */
export const DEVNET_TX_TTL_MS = 3 * 60 * 1000;

/** Default validity TTL on local devnets for multi-sig Pay / early Refund. */
export const DEVNET_COSIGN_TTL_MS = 5 * 60 * 1000;

const PUBLIC_NETWORK_NAMES = new Set(["mainnet", "preprod", "preview"]);

/** Terms shape accepted by reserve sizing (`reserve` may be omitted). */
export type ReserveTermsInput = Omit<Terms, "reserve"> & { reserve?: bigint };

/** Result of rounding POSIX millisecond bounds strictly inward onto slots. */
export type RoundedValidity = {
  invalidBefore?: number;
  invalidHereafter?: number;
  from?: number;
  until?: number;
};

/** One spec-mandated recipient output in a campaign transaction summary. */
export type TxRecipient = {
  role:
    | "referenceScript"
    | "campaign"
    | "sponsor"
    | "developer"
    | "protocolFee"
    | "contributor";
  address: string;
  lovelace: bigint;
};

/** Structured summary returned alongside every built unsigned transaction. */
export type CampaignTxSummary = {
  action: "publishScript" | "create" | "contribute" | "pay" | "refund";
  /** Campaign token asset name (32-byte hex); omitted for `publishScript`. */
  campaignId?: string;
  /** Spec-mandated outputs in body order (excluding payer change). */
  recipients: TxRecipient[];
  /** Exact transaction network fee in lovelace. */
  fee: bigint;
  /** Resulting on-chain campaign state, or `null` on close / publishScript. */
  nextCampaign: Campaign | null;
  /** True when the transaction closes the campaign by burning its token. */
  closed: boolean;
  /** Verification key hashes required to sign this transaction. */
  requiredSigners: string[];
  /** POSIX ms validity start (slot boundary, inclusive), if bounded. */
  validFrom?: number;
  /** POSIX ms validity end (slot boundary, exclusive on chain), if bounded. */
  validUntil?: number;
};

/** Return value of every campaign transaction builder. */
export type BuiltCampaignTx = {
  built: BuiltTx;
  /** Unsigned transaction CBOR hex (`built.tx`). */
  cbor: string;
  /** Transaction hash (`built.txHash`). */
  txHash: string;
  /** Structured summary of outputs, fees, resulting state, signers, and validity. */
  summary: CampaignTxSummary;
};

/** Shared chain and payer context for building campaign transactions. */
export type CampaignTxContext = {
  /** Provider used for chain queries, UTxO lookups, and protocol parameters. */
  provider: IFetcher & Partial<ISubmitter>;
  /** Public network name (`"preprod"`, `"preview"`, `"mainnet"`) or devnet `customNetwork(...)`. */
  network: NetworkInput;
  /** Parameterized campaign protocol derived from blueprint + Settings. */
  protocol: CampaignProtocol;
  /** Payer of fees and collateral (MeshWallet, CIP-30 API, address, or snapshot). */
  payer: Payer;
  /** Optional pre-created `TxBuilder` (reuses cache, custom params, or offline evaluator). */
  builder?: TxBuilder;
  /**
   * Optional pre-fetched reference script UTxO.
   * - `undefined`: auto-discover via `findReferenceScript` (falls back to inline script).
   * - `null`: skip lookup and attach the script inline.
   * - `UTxO`: verify its hash matches `protocol.scriptHash` and use it as reference script.
   */
  referenceScriptUtxo?: UTxO | null;
  /** Optional location hint when auto-discovering the reference script UTxO. */
  referenceScriptHint?: ReferenceScriptLocation;
  /** Optional chain timestamp override in POSIX ms; defaults to `chainTime(provider)`. */
  now?: number;
};

/** Terms input for `buildCreateCampaignTx` (`reserve`, `fee`, `feeTo` default automatically). */
export type CreateCampaignTermsInput = Omit<Terms, "reserve" | "fee" | "feeTo"> & {
  /** Explicit reserve lovelace; defaults to `minimumCampaignReserve(...)`. */
  reserve?: bigint;
  /** Protocol fee bps; defaults to current Settings `rules.fee`. */
  fee?: number;
  /** Protocol fee recipient; defaults to current Settings `rules.feeTo`. */
  feeTo?: string;
};

export type CreateCampaignInput = CampaignTxContext & {
  terms: CreateCampaignTermsInput;
  /** Optional pre-fetched Settings UTxO (fetched from `protocol.settings` when omitted). */
  settingsUtxo?: UTxO;
  /** Optional explicit key-locked seed UTxO from payer. */
  seedUtxo?: UTxO;
  /** Validity window in ms (defaults to 2 h on public networks, 3 m on devnet). */
  txTtlMs?: number;
};

export type ContributeInput = CampaignTxContext & {
  /** Current live campaign to fund. */
  live: LiveCampaign;
  /** Positive integer number of units to purchase. */
  units: number;
  /** Contributor key address for refunds; defaults to payer's change address. */
  refundTo?: string;
  /** Validity window in ms (defaults to 2 h on public networks, 3 m on devnet). */
  txTtlMs?: number;
};

export type PayInput = CampaignTxContext & {
  /** Current live campaign (must be 100% funded). */
  live: LiveCampaign;
  /** Delivery evidence (1..128 UTF-8 bytes, distinct from previous evidence). */
  evidence: string;
  /**
   * Exact subset of `terms.quorum` approver verification key hashes that will
   * sign this payment. Never list all N approvers when quorum < N.
   */
  approvers: readonly string[];
  /** Cosigning validity window in ms (defaults to 6 h on public networks, 5 m on devnet). */
  cosignTtlMs?: number;
};

export type RefundInput = CampaignTxContext & {
  /** Current live campaign to refund and close. */
  live: LiveCampaign;
  /**
   * Optional exact subset of `terms.quorum` approver key hashes for an early
   * refund before the deadline. Omit for a public due refund once due.
   */
  approvers?: readonly string[];
  /** Validity window in ms for due refunds (defaults to 2 h public / 3 m devnet). */
  txTtlMs?: number;
  /** Validity window in ms for early refunds (defaults to 6 h public / 5 m devnet). */
  cosignTtlMs?: number;
};

export type AddCosignatureInput = {
  /** Partially signed (or unsigned) transaction CBOR hex, or an existing `BuiltTx`. */
  tx: string | BuiltTx;
  /** Signer (CIP-30 API, MeshWallet, or Mesh `Signer`) to produce a partial witness. */
  signer?: Signer;
  /** Pre-computed witness set (or full signed tx) CBOR hex to merge. */
  witness?: string;
  /**
   * Verified 32-byte hex transaction hash from independent inspection. Required
   * (or supply `inspection`) whenever signing raw CBOR via `signer` to prevent
   * blind-signing untrusted transaction bytes.
   */
  expectedTxHash?: string;
  /**
   * Passing `inspectCosignTx` report for `tx`. When provided, `addCosignature`
   * requires `inspection.ok === true` and `inspection.txHash === rawTxHash`.
   */
  inspection?: CosignInspection;
  /** Network for `fromCbor` when `tx` is CBOR hex and `builder` is omitted. */
  network?: NetworkInput;
  /** Provider for `fromCbor` when `tx` is CBOR hex and `builder` is omitted. */
  provider?: IFetcher & Partial<ISubmitter>;
  /** Optional pre-configured `TxBuilder`. */
  builder?: TxBuilder;
  /** Optional known UTxOs for offline `fromCbor` resolution. */
  knownUtxos?: readonly UTxO[];
};

export type CosignResult = {
  built: BuiltTx;
  /** Transaction CBOR hex with all verified witnesses collected so far. */
  cbor: string;
  /** Immutable transaction hash. */
  txHash: string;
  /** Key hashes whose signatures verified against `txHash`. */
  signedKeyHashes: string[];
  /** Required keys still missing a witness. */
  missing: readonly RequiredKey[];
  /** True once every required signer has signed (`built.signedTx !== undefined`). */
  complete: boolean;
};

export type ApproverSignatureStatus = {
  /** Approver key hashes listed in the transaction's `required_signers`. */
  required: string[];
  /** Required approvers that have already provided verified signatures. */
  signed: string[];
  /** Required approvers that have not signed yet. */
  missing: string[];
};

export type SubmitSignedTxInput = {
  /** Fully signed transaction CBOR hex or `BuiltTx`. */
  tx: string | BuiltTx;
  /** Submitter (or Mesh provider). Optional when `tx` is a `BuiltTx` bound to a provider. */
  submitter?: ISubmitter;
  /** Optional builder to verify completeness before submitting raw CBOR. */
  builder?: TxBuilder;
  /** Optional provider + network to verify completeness before submitting raw CBOR. */
  provider?: IFetcher & ISubmitter;
  network?: NetworkInput;
};

// ------------------------------ Redeemers ------------------------------------

/** Mint redeemer `Mint.Create { seed }` (`Constr 0 [Constr 0 [txHash, outputIndex]]`). */
export function createMintRedeemer(seed: CampaignSeed): Data {
  return mConStr0([mConStr0([seed.txHash.toLowerCase(), seed.outputIndex])]);
}

/** Mint redeemer `Mint.Close` (`Constr 1 []`). */
export function closeMintRedeemer(): Data {
  return mConStr1([]);
}

/** Spend redeemer `Action.Contribute { refund_to, units }` (`Constr 0 [refund_to, units]`). */
export function contributeRedeemer(refundTo: string, units: number): Data {
  return mConStr0([encodeAddressData(refundTo), units]);
}

/** Spend redeemer `Action.Pay { evidence }` (`Constr 1 [evidenceBytes]`). */
export function payRedeemer(evidence: string): Data {
  return mConStr1([utf8ToHex(evidence)]);
}

/** Spend redeemer `Action.Refund` (`Constr 2 []`). */
export function refundRedeemer(): Data {
  return mConStr2([]);
}

// --------------------------- Slot & TTL helpers ------------------------------

/** Resolve the private chain's slot clock from its own genesis and latest block. */
export async function resolveCampaignNetwork(
  network: "devnet" | "mainnet" | "preprod" | "preview",
  provider: Pick<IFetcher, "get">,
): Promise<NetworkInput> {
  if (network !== "devnet") return network;
  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // No genesis endpoint (Yaci Store): keep the devnet default of 1 s slots.
  }
  const block = await provider.get("blocks/latest");
  const slot = block?.slot;
  const time = block?.time;
  const systemStart = time * 1000 - slot * slotLengthMs;
  if (!Number.isSafeInteger(slot) || slot < 0 || !Number.isSafeInteger(time) || time <= 0 ||
      !Number.isSafeInteger(time * 1000) || !Number.isSafeInteger(systemStart) || systemStart <= 0) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart,
    slotLengthMs,
    epochLength,
  });
}

function isPublicNetwork(network: NetworkInput): boolean {
  return PUBLIC_NETWORK_NAMES.has(networkConfig(network).name);
}

/** Default validity TTL for single-signer campaign transactions on `network`. */
export function defaultTxTtlMs(network: NetworkInput): number {
  return isPublicNetwork(network) ? DEFAULT_TX_TTL_MS : DEVNET_TX_TTL_MS;
}

/** Default validity TTL for multi-sig cosigning transactions on `network`. */
export function defaultCosignTtlMs(network: NetworkInput): number {
  return isPublicNetwork(network) ? DEFAULT_COSIGN_TTL_MS : DEVNET_COSIGN_TTL_MS;
}

/**
 * Round POSIX millisecond validity bounds strictly inward onto `network`'s
 * slot grid (1,000 ms slots on Cardano):
 * - `from` rounds UP to the first slot starting at or after `from`.
 * - `until` rounds DOWN to the last slot starting at or before `until`.
 *
 * Because Plutus V3 intervals include `start` and exclude `end`, the resulting
 * on-chain range `[start, end)` always lies strictly inside `[from, until]`.
 */
export function roundValidityInward(
  bounds: { from?: number; until?: number },
  network: NetworkInput = "preprod",
): RoundedValidity {
  if (bounds.from === undefined && bounds.until === undefined) {
    throw new Error("At least one of `from` or `until` must be provided.");
  }
  const cfg = networkConfig(network);
  const result: RoundedValidity = {};

  if (bounds.from !== undefined) {
    if (!Number.isFinite(bounds.from)) {
      throw new Error("Validity `from` must be a finite POSIX timestamp in ms.");
    }
    const startSlot = slotAt(cfg, bounds.from, "up");
    result.invalidBefore = startSlot;
    result.from = timeAt(cfg, startSlot);
  }
  if (bounds.until !== undefined) {
    if (!Number.isFinite(bounds.until)) {
      throw new Error("Validity `until` must be a finite POSIX timestamp in ms.");
    }
    const endSlot = slotAt(cfg, bounds.until, "down");
    result.invalidHereafter = endSlot;
    result.until = timeAt(cfg, endSlot);
  }

  if (
    result.invalidBefore !== undefined &&
    result.invalidHereafter !== undefined &&
    result.invalidBefore >= result.invalidHereafter
  ) {
    throw new Error(
      "Validity interval is empty after rounding inward to network slots.",
    );
  }
  return result;
}

// --------------------------- Reserve sizing ----------------------------------

function dummyBaseAddress(index: number, networkId: 0 | 1): string {
  const pay = index.toString(16).padStart(56, "a");
  const stake = index.toString(16).padStart(56, "b");
  return serializeAddressObj(pubKeyAddress(pay, stake), networkId);
}

function worstCasePositions(
  count: number,
  totalUnits: number,
  minimum: number,
  networkId: 0 | 1,
): Position[] {
  if (count <= 0 || totalUnits <= 0) return [];
  if (count === 1) {
    return [{ refundTo: dummyBaseAddress(1, networkId), units: totalUnits }];
  }
  const positions: Position[] = [];
  let remaining = totalUnits;
  for (let i = 0; i < count && remaining > 0; i++) {
    const isLast = i === count - 1;
    const units = isLast ? remaining : Math.min(minimum, remaining);
    positions.push({ refundTo: dummyBaseAddress(i + 1, networkId), units });
    remaining -= units;
  }
  return positions;
}

function maxEvidenceEntries(count: number): string[] {
  const entries: string[] = [];
  for (let i = 0; i < count; i++) {
    const tag = String(i + 1);
    entries.push("e".repeat(MAX_EVIDENCE_BYTES - tag.length) + tag);
  }
  return entries;
}

/**
 * Compute the exact minimum reserve lovelace needed so the campaign UTxO never
 * falls below Cardano's ledger min-UTxO at creation, during funding, after any
 * continuing milestone payment with max-length 128-byte evidence entries, or
 * when returning the reserve to the sponsor on close.
 */
export function exactMinimumCampaignReserve(
  terms: ReserveTermsInput,
  coinsPerUtxoByte: bigint = DEFAULT_COINS_PER_UTXO_BYTE,
): bigint {
  if (coinsPerUtxoByte <= 0n) {
    throw new Error("coinsPerUtxoByte must be positive.");
  }
  if (!Number.isSafeInteger(terms.goal) || terms.goal < 1) {
    throw new Error("Goal must be a positive integer to size campaign reserve.");
  }
  if (!Number.isSafeInteger(terms.minimum) || terms.minimum < 1) {
    throw new Error("Minimum must be a positive integer to size campaign reserve.");
  }
  if (terms.milestones.length < 1) {
    throw new Error("Campaign must have at least one milestone to size reserve.");
  }

  const networkId: 0 | 1 = parseAddress(terms.sponsor)?.networkId ?? 0;
  const dummyScriptHash = "00".repeat(28);
  const dummyCampaignAddr = serializeAddressObj(
    scriptAddress(dummyScriptHash),
    networkId,
  );
  const dummyUnit = dummyScriptHash + "ff".repeat(32);
  const params = { coinsPerUtxoSize: Number(coinsPerUtxoByte) };

  const sponsorMin = minCoin(
    output({ address: terms.sponsor, value: {} }),
    params,
  );

  const maxContributors = Math.min(
    MAX_CONTRIBUTORS_CAP,
    Math.ceil(terms.goal / terms.minimum),
  );

  const stageReserveDeficit = (
    reserveCandidate: bigint,
    positions: Position[],
    evidence: string[],
    lockedByContributors: bigint,
  ): bigint => {
    const campaign: Campaign = {
      terms: { ...terms, reserve: reserveCandidate },
      positions,
      evidence,
    };
    const required = minCoin(
      output({
        address: dummyCampaignAddr,
        value: { [dummyUnit]: 1n },
        datum: { type: "inline", data: campaignDatum(campaign) },
      }),
      params,
    );
    const deficit = required - lockedByContributors;
    return deficit > 0n ? deficit : 0n;
  };

  let reserve = sponsorMin;
  // Fixed point: `terms.reserve` itself lives in the inline datum, so a larger
  // reserve can occasionally widen its CBOR integer encoding by a few bytes.
  for (let iter = 0; iter < 8; iter++) {
    let required = sponsorMin;

    // 1. Creation stage (no positions, no evidence, 0 contributed lovelace).
    const atCreate = stageReserveDeficit(reserve, [], [], 0n);
    if (atCreate > required) required = atCreate;

    // 2. Funding stage (1 min-unit contributor and max-contributors worst cases).
    const fullPrice = campaignPrice({ ...terms, reserve });
    const firstUnits = Math.min(terms.minimum, terms.goal);
    const afterFirst = stageReserveDeficit(
      reserve,
      worstCasePositions(1, firstUnits, terms.minimum, networkId),
      [],
      BigInt(firstUnits) * fullPrice,
    );
    if (afterFirst > required) required = afterFirst;

    if (maxContributors > 1) {
      const afterMaxFund = stageReserveDeficit(
        reserve,
        worstCasePositions(maxContributors, terms.goal, terms.minimum, networkId),
        [],
        BigInt(terms.goal) * fullPrice,
      );
      if (afterMaxFund > required) required = afterMaxFund;
    }

    // 3. Every continuing Pay stage (`paid = 1 .. milestones.length - 1`),
    // where max-length 128-byte evidence accumulates while contributor balance
    // shrinks to the remaining unpaid milestones.
    for (let paid = 1; paid < terms.milestones.length; paid++) {
      const unpaidRate = terms.milestones
        .slice(paid)
        .reduce((sum, m) => sum + m.unitPrice, 0n);
      const locked = BigInt(terms.goal) * unpaidRate;
      const evidence = maxEvidenceEntries(paid);

      const onePos = stageReserveDeficit(
        reserve,
        worstCasePositions(1, terms.goal, terms.minimum, networkId),
        evidence,
        locked,
      );
      if (onePos > required) required = onePos;

      if (maxContributors > 1) {
        const maxPos = stageReserveDeficit(
          reserve,
          worstCasePositions(maxContributors, terms.goal, terms.minimum, networkId),
          evidence,
          locked,
        );
        if (maxPos > required) required = maxPos;
      }
    }

    if (required <= reserve) return reserve;
    reserve = required;
  }

  return reserve;
}

/**
 * Compute a safe campaign reserve covering the exact worst-case continuing
 * output min-UTxO (including up to `milestones.length - 1` 128-byte evidence
 * entries) plus a comfortable safety margin (default 0.5 ada) so `Pay` never
 * fails ledger min-UTxO checks.
 */
export function minimumCampaignReserve(
  terms: ReserveTermsInput,
  coinsPerUtxoByte: bigint = DEFAULT_COINS_PER_UTXO_BYTE,
  safetyMarginLovelace: bigint = DEFAULT_RESERVE_MARGIN_LOVELACE,
): bigint {
  if (safetyMarginLovelace < 0n) {
    throw new Error("safetyMarginLovelace cannot be negative.");
  }
  const exact = exactMinimumCampaignReserve(terms, coinsPerUtxoByte);
  const withMargin = exact + safetyMarginLovelace;
  // Re-evaluate once with the larger integer in case `withMargin` crossed a
  // CBOR integer width boundary (e.g. uint32 -> uint64).
  const rechecked = exactMinimumCampaignReserve(
    { ...terms, reserve: withMargin },
    coinsPerUtxoByte,
  );
  return rechecked > withMargin ? rechecked + safetyMarginLovelace : withMargin;
}

// ------------------------- Internal helpers ----------------------------------

function resolveBuilder(ctx: CampaignTxContext): TxBuilder {
  if (ctx.builder !== undefined) return ctx.builder;
  return new TxBuilder({
    network: ctx.network,
    provider: ctx.provider,
  });
}

async function resolveScriptInput(ctx: CampaignTxContext): Promise<PlutusScriptInput> {
  if (ctx.referenceScriptUtxo === null) {
    return { code: ctx.protocol.scriptCbor, version: LANGUAGE_VERSION };
  }
  if (ctx.referenceScriptUtxo !== undefined) {
    if (!isMatchingReferenceScriptUtxo(ctx.referenceScriptUtxo, ctx.protocol)) {
      throw new Error(
        `Provided reference script UTxO does not match campaign script hash ${ctx.protocol.scriptHash}.`,
      );
    }
    return { reference: ctx.referenceScriptUtxo, version: LANGUAGE_VERSION };
  }
  const found = await findReferenceScript(
    ctx.provider,
    ctx.protocol,
    ctx.referenceScriptHint,
  );
  if (found !== null) {
    return { reference: found, version: LANGUAGE_VERSION };
  }
  return { code: ctx.protocol.scriptCbor, version: LANGUAGE_VERSION };
}

function validateSelectedApprovers(
  selected: readonly string[],
  terms: Terms,
  actionLabel: string,
): string[] {
  const allowed = new Set(terms.approvers.map((h) => h.toLowerCase()));
  const normalized: string[] = [];
  for (const raw of selected) {
    if (!isHash28(raw)) {
      throw new Error(`Invalid approver key hash "${raw}": expected 28-byte hex.`);
    }
    const lower = raw.toLowerCase();
    if (!allowed.has(lower)) {
      throw new Error(`Key hash ${lower} is not an approver of this campaign.`);
    }
    normalized.push(lower);
  }
  if (new Set(normalized).size !== normalized.length) {
    throw new Error("Selected approvers must be distinct.");
  }
  if (normalized.length !== terms.quorum) {
    throw new Error(
      `Select exactly ${terms.quorum} approver(s) for ${actionLabel} (got ${normalized.length}); ` +
        "Cardano requires every listed required signer to provide a witness.",
    );
  }
  return normalized;
}

function requireValidTtl(ttlMs: number, label: string): number {
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
    throw new Error(`${label} must be a positive integer in milliseconds.`);
  }
  return ttlMs;
}

function assertLiveMatchesProtocol(live: LiveCampaign, protocol: CampaignProtocol): void {
  const expectedUnit = protocol.policyId + live.id.toLowerCase();
  if (live.unit.toLowerCase() !== expectedUnit) {
    throw new Error("Live campaign does not belong to the given campaign protocol.");
  }
  const expectedBalance = campaignBalance(live.campaign);
  if (live.lovelace !== expectedBalance) {
    throw new Error(
      `Live campaign UTxO balance (${live.lovelace}) does not match expected datum balance (${expectedBalance}).`,
    );
  }
}

function assertUniqueCborMapKeys(bytes: Uint8Array, label: string): void {
  const reader = new core.CborReader(core.HexBlob.fromBytes(bytes));
  const seen = new Set<bigint>();
  reader.readStartMap();
  while (reader.peekState() !== core.Serialization.CborReaderState.EndMap) {
    const key = reader.readUInt();
    if (seen.has(key)) {
      throw new Error(`${label} CBOR map contains duplicate key ${key.toString()}.`);
    }
    seen.add(key);
    reader.skipValue();
  }
  reader.readEndMap();
  if (reader.getBytesRemaining() !== 0) {
    throw new Error(`${label} CBOR contains trailing bytes.`);
  }
}

function assertTxIsValidFlag(txCbor: string): string {
  let items: core.TransactionItems;
  try {
    items = core.readTransactionItems(txCbor);
  } catch (error) {
    throw new Error("Invalid transaction CBOR hex.", { cause: error });
  }
  if (items.top.items.length !== 4) {
    throw new Error("Invalid transaction CBOR: expected a 4-item Conway transaction array.");
  }
  const flagHex = core.HexBlob.fromBytes(items.top.items[2]!).toString().toLowerCase();
  if (flagHex === "f4") {
    throw new Error(
      "Transaction has is_valid = false and cannot be signed or submitted safely.",
    );
  }
  if (flagHex !== "f5") {
    throw new Error(`Invalid transaction is_valid CBOR flag: ${flagHex}.`);
  }
  const auxHex = core.HexBlob.fromBytes(items.top.items[3]!).toString().toLowerCase();
  if (auxHex !== "f6") {
    throw new Error(
      "Transaction carries unexpected auxiliary data and cannot be signed safely.",
    );
  }
  assertUniqueCborMapKeys(items.top.items[0]!, "Transaction body");
  assertUniqueCborMapKeys(items.top.items[1]!, "Witness set");

  let rawTx: ReturnType<typeof core.Transaction.fromCbor>;
  try {
    rawTx = core.Transaction.fromCbor(core.TxCBOR(txCbor));
  } catch (error) {
    throw new Error("Invalid transaction CBOR hex.", { cause: error });
  }
  if (!rawTx.isValid()) {
    throw new Error(
      "Transaction has is_valid = false and cannot be signed or submitted safely.",
    );
  }
  return core.blake2b
    .hash(core.HexBlob.fromBytes(items.top.items[0]!), 32)
    .toString()
    .toLowerCase();
}

// ------------------------ Transaction builders -------------------------------

/**
 * Build an unsigned transaction that publishes the parameterized `campaign`
 * script as a reference script inside a tokenless output at `protocol.address`.
 * Because the output holds no campaign token, it can never be spent.
 */
export async function buildPublishScriptTx(
  ctx: CampaignTxContext,
): Promise<BuiltCampaignTx> {
  const builder = resolveBuilder(ctx);
  const built = await builder.build(
    [
      output({
        address: ctx.protocol.address,
        value: {},
        scriptRef: { code: ctx.protocol.scriptCbor, version: LANGUAGE_VERSION },
      }),
    ],
    { payer: ctx.payer },
  );
  const published = built.outputs[0]!;
  return {
    built,
    cbor: built.tx,
    txHash: built.txHash,
    summary: {
      action: "publishScript",
      recipients: [
        {
          role: "referenceScript",
          address: ctx.protocol.address,
          lovelace: published.value.lovelace,
        },
      ],
      fee: built.fee,
      nextCampaign: null,
      closed: false,
      requiredSigners: [...built.signers.keyHashes],
    },
  };
}

/**
 * Build an unsigned `Create` transaction that mints 1 campaign token and locks
 * the initial empty `Campaign` datum + reserve at Output 0. Pre-validates all
 * Settings and Rule 1-5 constraints before building.
 */
export async function buildCreateCampaignTx(
  input: CreateCampaignInput,
): Promise<BuiltCampaignTx> {
  if (input.settingsUtxo && !holdsSettingsNft(input.settingsUtxo, input.protocol.settings)) {
    throw new Error("The supplied Settings UTxO does not match this protocol's address and NFT.");
  }
  const builder = resolveBuilder(input);
  const settingsUtxo =
    input.settingsUtxo ??
    (await findSettingsUtxo(input.provider, input.protocol.settings));
  if (settingsUtxo === undefined || settingsUtxo.output.plutusData === undefined) {
    throw new Error(
      `Settings UTxO not found at ${input.protocol.settings.address}. Launch Settings first.`,
    );
  }

  const { state: settingsState } = decodeSettings(
    settingsUtxo.output.plutusData,
    input.protocol.networkId,
  );
  const rules = settingsState.rules;

  const snapshot = await builder.chain();
  const coinsPerUtxoByte = BigInt(snapshot.params.coinsPerUtxoSize);

  const fee = input.terms.fee ?? rules.fee;
  const feeTo = input.terms.feeTo ?? rules.feeTo;
  const baseTermsDraft: ReserveTermsInput = {
    ...input.terms,
    fee,
    feeTo,
  };

  let reserve: bigint;
  if (input.terms.reserve !== undefined) {
    reserve = input.terms.reserve;
  } else {
    // Only size reserve automatically when milestone/goal basics are valid;
    // otherwise let `validateTerms` report every user-facing term error cleanly.
    const canSize =
      Number.isSafeInteger(baseTermsDraft.goal) &&
      baseTermsDraft.goal >= 1 &&
      Number.isSafeInteger(baseTermsDraft.minimum) &&
      baseTermsDraft.minimum >= 1 &&
      baseTermsDraft.milestones.length >= 1 &&
      parseAddress(baseTermsDraft.sponsor) !== null;
    reserve = canSize
      ? minimumCampaignReserve(baseTermsDraft, coinsPerUtxoByte)
      : 0n;
  }

  const fullTerms: Terms = {
    ...input.terms,
    reserve,
    fee,
    feeTo,
  };

  const nowMs = input.now ?? (await chainTime(input.provider));
  const ttlMs = requireValidTtl(
    input.txTtlMs ?? defaultTxTtlMs(input.network),
    "txTtlMs",
  );
  const cfg = networkConfig(input.network);
  // Start at the current/latest slot (never ahead of tip) and round upper bound
  // strictly below fundingDeadline (Rule 5 requires `end < funding_deadline`).
  const startSlot = slotAt(cfg, nowMs, "down");
  const startMs = timeAt(cfg, startSlot);
  const cappedEnd = Math.min(fullTerms.fundingDeadline - 1, nowMs + ttlMs);
  const endSlot = slotAt(cfg, cappedEnd, "down");
  const endMs = timeAt(cfg, endSlot);

  const termErrors = validateTerms(fullTerms, rules, {
    start: startMs,
    end: endMs,
  });
  if (termErrors.length > 0) {
    throw new Error(`Invalid campaign terms: ${termErrors.join(" ")}`);
  }
  if (endSlot <= startSlot) {
    throw new Error(
      "Funding deadline is too soon to form a valid creation validity window.",
    );
  }

  const exactMinReserve = exactMinimumCampaignReserve(fullTerms, coinsPerUtxoByte);
  if (fullTerms.reserve < exactMinReserve) {
    throw new Error(
      `Reserve (${fullTerms.reserve} lovelace) is below the worst-case ledger minimum (${exactMinReserve} lovelace) needed for continuing milestone payments.`,
    );
  }

  const sponsorParsed = parseAddress(fullTerms.sponsor)!;
  const sponsorKeyHash = sponsorParsed.payment.hash;

  // Pick a key-locked seed UTxO from payer (preferring an ADA-only UTxO).
  let seedRef: CampaignSeed;
  let seedInput: UTxO | undefined = input.seedUtxo;
  if (seedInput !== undefined) {
    const seedAddr = parseAddress(seedInput.output.address);
    if (seedAddr === null || seedAddr.payment.kind !== "key") {
      throw new Error("Seed UTxO must belong to a key address.");
    }
    seedRef = seedInput.input;
  } else {
    const payerRead = await builder.readPayer(input.payer);
    const keyUtxos = payerRead.utxos.filter((u) => {
      const parsed = parseAddress(u.address);
      return parsed !== null && parsed.payment.kind === "key";
    });
    const adaOnly = keyUtxos.find((u) => Object.keys(u.value).length === 1);
    const chosen = adaOnly ?? keyUtxos[0];
    if (chosen === undefined) {
      throw new Error("No key-locked UTxOs found in payer wallet to seed the campaign.");
    }
    seedRef = { txHash: chosen.txHash, outputIndex: chosen.outputIndex };
  }

  const tokenName = campaignTokenName(seedRef);
  const unit = input.protocol.policyId + tokenName;
  const initialCampaign: Campaign = {
    terms: fullTerms,
    positions: [],
    evidence: [],
  };

  const scriptInput = await resolveScriptInput(input);
  const parts: TxPart[] = [
    spend.pubKey({ utxo: seedInput ?? seedRef }),
    referenceInput({ utxo: settingsUtxo }),
    mint.plutus({
      policyId: input.protocol.policyId,
      assets: { [tokenName]: 1n },
      script: scriptInput,
      redeemer: { data: createMintRedeemer(seedRef) },
    }),
    // Output 0 (Rule 2): Campaign output with reserve + 1 token + inline datum.
    output({
      address: input.protocol.address,
      value: { lovelace: fullTerms.reserve, [unit]: 1n },
      datum: { type: "inline", data: campaignDatum(initialCampaign) },
    }),
    // Rule 3: Sponsor payment key must sign.
    guard.pubKey({ keyHash: sponsorKeyHash }),
    validity({ invalidBefore: startSlot, invalidHereafter: endSlot }),
  ];

  const built = await builder.build(parts, { payer: input.payer });
  return {
    built,
    cbor: built.tx,
    txHash: built.txHash,
    summary: {
      action: "create",
      campaignId: tokenName,
      recipients: [
        {
          role: "campaign",
          address: input.protocol.address,
          lovelace: fullTerms.reserve,
        },
      ],
      fee: built.fee,
      nextCampaign: initialCampaign,
      closed: false,
      requiredSigners: [...built.signers.keyHashes],
      validFrom: startMs,
      validUntil: endMs,
    },
  };
}

/**
 * Build an unsigned `Contribute` transaction that adds `units` to `refundTo`'s
 * position and increases the campaign output balance by `units * price`.
 * Enforces Rules 7-13 before building.
 */
export async function buildContributeTx(
  input: ContributeInput,
): Promise<BuiltCampaignTx> {
  assertLiveMatchesProtocol(input.live, input.protocol);
  const builder = resolveBuilder(input);

  const refundTo =
    input.refundTo ?? (await builder.readPayer(input.payer)).changeAddress;
  const nextCampaign = applyContribution(input.live.campaign, refundTo, input.units);

  const refundParsed = parseAddress(refundTo)!;
  const contributorKeyHash = refundParsed.payment.hash;

  const nowMs = input.now ?? (await chainTime(input.provider));
  const ttlMs = requireValidTtl(
    input.txTtlMs ?? defaultTxTtlMs(input.network),
    "txTtlMs",
  );
  const fundingDeadline = input.live.campaign.terms.fundingDeadline;
  if (nowMs >= fundingDeadline) {
    throw new Error("Funding deadline has passed; contributions are closed.");
  }

  const cappedEnd = Math.min(fundingDeadline, nowMs + ttlMs);
  const { invalidHereafter, until } = roundValidityInward(
    { until: cappedEnd },
    input.network,
  );
  if (until === undefined || invalidHereafter === undefined || until <= nowMs) {
    throw new Error("Funding deadline is too close to submit a contribution.");
  }

  const deposit = BigInt(input.units) * campaignPrice(input.live.campaign.terms);
  const nextLovelace = input.live.lovelace + deposit;
  const scriptInput = await resolveScriptInput(input);

  const parts: TxPart[] = [
    spend.plutus({
      utxo: input.live.utxo,
      script: scriptInput,
      redeemer: { data: contributeRedeemer(refundTo, input.units) },
    }),
    // Output 0 (Rule 13): Continuing campaign with updated positions & balance.
    output({
      address: input.protocol.address,
      value: { lovelace: nextLovelace, [input.live.unit]: 1n },
      datum: { type: "inline", data: campaignDatum(nextCampaign) },
    }),
    // Rule 10: Contributor's refund_to payment key must sign.
    guard.pubKey({ keyHash: contributorKeyHash }),
    // Rule 9: Transaction ends by funding deadline (inward-rounded slot).
    validity({ invalidHereafter }),
  ];

  const built = await builder.build(parts, { payer: input.payer });
  return {
    built,
    cbor: built.tx,
    txHash: built.txHash,
    summary: {
      action: "contribute",
      campaignId: input.live.id,
      recipients: [
        {
          role: "campaign",
          address: input.protocol.address,
          lovelace: nextLovelace,
        },
      ],
      fee: built.fee,
      nextCampaign,
      closed: false,
      requiredSigners: [...built.signers.keyHashes],
      validUntil: until,
    },
  };
}

/** Fund an approval from an address whose ownership a subsequent signer can verify on chain. */
async function buildCosignedAction(builder: TxBuilder, parts: TxPart[], payer: Payer): Promise<BuiltTx> {
  const { changeAddress, utxos } = await builder.readPayer(payer);
  const balances = new Map<string, bigint>();
  for (const u of utxos) {
    if (!u.script && parseAddress(u.address)?.payment.kind === "key") {
      balances.set(u.address, (balances.get(u.address) ?? 0n) + u.value.lovelace);
    }
  }
  // Try the wallet's usual funded change address first, then its other funded
  // addresses. A fresh, unused change key cannot be authenticated from a parent.
  const addresses = [...balances.keys()].sort((a, b) => {
    if (a === b) return 0;
    if (a === changeAddress) return -1;
    if (b === changeAddress) return 1;
    const difference = balances.get(b)! - balances.get(a)!;
    return difference < 0n ? -1 : difference > 0n ? 1 : 0;
  });
  const wallet = typeof payer === "object" && "getChangeAddress" in payer ? payer : null;
  let shortfall: unknown;
  for (const address of addresses) {
    const source = wallet ? {
      // Mesh identifies CIP-30 collateral fallback by the hex address form.
      getChangeAddress: async () => core.toAddress(address).toBytes(),
      getUtxos: async () => utxos,
      ...(wallet.getNetworkId && { getNetworkId: wallet.getNetworkId.bind(wallet) }),
      ...("getCollateral" in wallet && wallet.getCollateral && { getCollateral: wallet.getCollateral.bind(wallet) }),
      ...("experimental" in wallet && { experimental: wallet.experimental }),
      ...("signTxWitnesses" in wallet && wallet.signTxWitnesses && { signTxWitnesses: wallet.signTxWitnesses.bind(wallet) }),
      ...(wallet.signTx && { signTx: wallet.signTx.bind(wallet) }),
      ...(wallet.submitTx && { submitTx: wallet.submitTx.bind(wallet) }),
    } : { changeAddress: address, utxos };
    try {
      // The SDK applies canSelect to wallet-reserved collateral as well.
      return await builder.build(parts, { payer: source, canSelect: u => u.address === address && !u.script });
    } catch (error) {
      if (!(TxBuildError.is(error, "INSUFFICIENT_FUNDS") || TxBuildError.is(error, "INSUFFICIENT_COLLATERAL")) || error.cause) throw error;
      shortfall = error;
    }
  }
  throw new Error("The fee payer needs enough funds and collateral at one wallet address for this approval.", { cause: shortfall });
}

/**
 * Build an unsigned `Pay` transaction for the next unpaid milestone using an
 * exact `terms.quorum`-sized subset of approvers. Output positions strictly
 * follow `spec/campaign.md` (Output 0 campaign/reserve, Output 1 developer,
 * Output 2 fee if non-zero, then payer change). Enforces Rules 7-8 and 14-19.
 */
export async function buildPayTx(input: PayInput): Promise<BuiltCampaignTx> {
  assertLiveMatchesProtocol(input.live, input.protocol);
  const builder = resolveBuilder(input);
  const { terms } = input.live.campaign;

  const transition = applyPayment(input.live.campaign, input.evidence);
  const selectedApprovers = validateSelectedApprovers(
    input.approvers,
    terms,
    "Pay",
  );
  const milestone = nextMilestone(input.live.campaign)!;

  const nowMs = input.now ?? (await chainTime(input.provider));
  const ttlMs = requireValidTtl(
    input.cosignTtlMs ?? defaultCosignTtlMs(input.network),
    "cosignTtlMs",
  );
  if (nowMs >= milestone.deadline) {
    throw new Error(
      "Milestone deadline has passed; this milestone can no longer be paid.",
    );
  }

  const cappedEnd = Math.min(milestone.deadline, nowMs + ttlMs);
  const { invalidHereafter, until } = roundValidityInward(
    { until: cappedEnd },
    input.network,
  );
  if (until === undefined || invalidHereafter === undefined || until <= nowMs) {
    throw new Error("Milestone deadline is too close to build a payment transaction.");
  }

  const { split, closed, campaign: updatedCampaign } = transition;
  const remainingLovelace = input.live.lovelace - split.total;
  const scriptInput = await resolveScriptInput(input);
  const recipients: TxRecipient[] = [];

  const parts: TxPart[] = [
    spend.plutus({
      utxo: input.live.utxo,
      script: scriptInput,
      redeemer: { data: payRedeemer(input.evidence) },
    }),
  ];

  if (closed) {
    parts.push(
      mint.plutus({
        policyId: input.protocol.policyId,
        assets: { [input.live.id]: -1n },
        script: scriptInput,
        redeemer: { data: closeMintRedeemer() },
      }),
      // Output 0 (Rule 19 close): Reserve payout to sponsor.
      output({ address: terms.sponsor, value: { lovelace: terms.reserve } }),
    );
    recipients.push({
      role: "sponsor",
      address: terms.sponsor,
      lovelace: terms.reserve,
    });
  } else {
    // Output 0 (Rule 19 continue): Continuing campaign output with new evidence.
    parts.push(
      output({
        address: input.protocol.address,
        value: { lovelace: remainingLovelace, [input.live.unit]: 1n },
        datum: { type: "inline", data: campaignDatum(updatedCampaign) },
      }),
    );
    recipients.push({
      role: "campaign",
      address: input.protocol.address,
      lovelace: remainingLovelace,
    });
  }

  // Output 1 (Rule 18): Net payment to developer.
  parts.push(
    output({ address: terms.developer, value: { lovelace: split.developer } }),
  );
  recipients.push({
    role: "developer",
    address: terms.developer,
    lovelace: split.developer,
  });

  // Output 2 (Rule 18, only if fee > 0): Protocol fee payout to fee_to.
  if (split.fee > 0n) {
    parts.push(output({ address: terms.feeTo, value: { lovelace: split.fee } }));
    recipients.push({
      role: "protocolFee",
      address: terms.feeTo,
      lovelace: split.fee,
    });
  }

  // Exact M required approver signers so Mesh prices the exact witness fee.
  for (const keyHash of selectedApprovers) {
    parts.push(guard.pubKey({ keyHash }));
  }
  parts.push(validity({ invalidHereafter }));

  const built = await buildCosignedAction(builder, parts, input.payer);
  return {
    built,
    cbor: built.tx,
    txHash: built.txHash,
    summary: {
      action: "pay",
      campaignId: input.live.id,
      recipients,
      fee: built.fee,
      nextCampaign: closed ? null : updatedCampaign,
      closed,
      requiredSigners: [...built.signers.keyHashes],
      validUntil: until,
    },
  };
}

/**
 * Build an unsigned `Refund` transaction that returns the reserve to the
 * sponsor (Output 0), refunds every contributor position in order (Outputs
 * 1..n), and burns the campaign token. Supports both public due refunds
 * (starting from the deadline) and early refunds signed by `quorum` approvers.
 * Enforces Rules 6-8 and 20-22 before building.
 */
export async function buildRefundTx(input: RefundInput): Promise<BuiltCampaignTx> {
  assertLiveMatchesProtocol(input.live, input.protocol);
  const builder = resolveBuilder(input);
  const { terms } = input.live.campaign;

  const dueAt = refundDueAt(input.live.campaign);
  if (dueAt === null) {
    throw new Error("All milestones have already been paid; nothing left to refund.");
  }

  const nowMs = input.now ?? (await chainTime(input.provider));
  const isEarly = input.approvers !== undefined && input.approvers.length > 0;
  let selectedApprovers: string[] = [];
  let validFrom: number | undefined;
  let validUntil: number;
  let validityPart: TxPart;

  if (isEarly) {
    selectedApprovers = validateSelectedApprovers(
      input.approvers!,
      terms,
      "early Refund",
    );
    const ttlMs = requireValidTtl(
      input.cosignTtlMs ?? input.txTtlMs ?? defaultCosignTtlMs(input.network),
      "cosignTtlMs",
    );
    if (nowMs >= dueAt) {
      throw new Error(
        "Refund deadline has already passed; use a public due refund instead of an early refund.",
      );
    }
    const cappedEnd = Math.min(dueAt, nowMs + ttlMs);
    const rounded = roundValidityInward({ until: cappedEnd }, input.network);
    if (
      rounded.until === undefined ||
      rounded.invalidHereafter === undefined ||
      rounded.until <= nowMs
    ) {
      throw new Error(
        "Refund deadline is too close to build an early refund transaction.",
      );
    }
    validUntil = rounded.until;
    validityPart = validity({ invalidHereafter: rounded.invalidHereafter });
  } else {
    const ttlMs = requireValidTtl(
      input.txTtlMs ?? defaultTxTtlMs(input.network),
      "txTtlMs",
    );
    const minStart = roundValidityInward({ from: dueAt }, input.network);
    if (nowMs < minStart.from!) {
      throw new Error(
        `Refund is not due yet (due at ${new Date(dueAt).toISOString()}). Pass approvers for an early refund.`,
      );
    }
    const rounded = roundValidityInward(
      { from: dueAt, until: nowMs + ttlMs },
      input.network,
    );
    validFrom = rounded.from!;
    validUntil = rounded.until!;
    validityPart = validity({
      invalidBefore: rounded.invalidBefore!,
      invalidHereafter: rounded.invalidHereafter!,
    });
  }

  const scriptInput = await resolveScriptInput(input);
  const payouts = refundAmounts(input.live.campaign);
  const recipients: TxRecipient[] = [
    { role: "sponsor", address: terms.sponsor, lovelace: terms.reserve },
  ];

  const parts: TxPart[] = [
    spend.plutus({
      utxo: input.live.utxo,
      script: scriptInput,
      redeemer: { data: refundRedeemer() },
    }),
    mint.plutus({
      policyId: input.protocol.policyId,
      assets: { [input.live.id]: -1n },
      script: scriptInput,
      redeemer: { data: closeMintRedeemer() },
    }),
    // Output 0 (Rule 22): Sponsor reserve payout.
    output({ address: terms.sponsor, value: { lovelace: terms.reserve } }),
  ];

  // Outputs 1..n (Rule 21): Ordered contributor refund payouts.
  for (const payout of payouts) {
    parts.push(
      output({ address: payout.refundTo, value: { lovelace: payout.lovelace } }),
    );
    recipients.push({
      role: "contributor",
      address: payout.refundTo,
      lovelace: payout.lovelace,
    });
  }

  for (const keyHash of selectedApprovers) {
    parts.push(guard.pubKey({ keyHash }));
  }
  parts.push(validityPart);

  const built = isEarly ? await buildCosignedAction(builder, parts, input.payer) : await builder.build(parts, { payer: input.payer });
  return {
    built,
    cbor: built.tx,
    txHash: built.txHash,
    summary: {
      action: "refund",
      campaignId: input.live.id,
      recipients,
      fee: built.fee,
      nextCampaign: null,
      closed: true,
      requiredSigners: [...built.signers.keyHashes],
      validFrom,
      validUntil,
    },
  };
}

// ----------------------- Minimal cosigning helpers ---------------------------

/** Verify the fee payer has signed every funding and collateral key of this newly built transaction. */
export async function acceptFeePayerWitness(built: BuiltTx, witness: string): Promise<string> {
  await built.addWitnesses(witness);
  if (built.missing.some(key => key.roles.includes("input") || key.roles.includes("collateral"))) {
    throw new Error("The fee payer must sign for all funding inputs and collateral before sharing.");
  }
  if (core.withoutKeyWitnesses(built.partialTx) !== core.withoutKeyWitnesses(built.tx)) {
    throw new Error("The wallet changed the original transaction.");
  }
  return built.partialTx;
}

/**
 * Add a partial cosignature (via a `Signer` or a pre-built witness set CBOR)
 * using Mesh's `BuiltTx.sign()` / `BuiltTx.addWitnesses()` (via `fromCbor`
 * when given raw CBOR). Verifies `is_valid === true` before signing and drops
 * any unpriced extra witnesses automatically.
 */
export async function addCosignature(
  input: AddCosignatureInput,
): Promise<CosignResult> {
  if (input.signer === undefined && input.witness === undefined) {
    throw new Error("Provide either `signer` or `witness` to addCosignature.");
  }

  const rawCbor = input.tx instanceof BuiltTx ? input.tx.partialTx : input.tx;
  const rawTxHash = assertTxIsValidFlag(rawCbor);

  if (input.expectedTxHash !== undefined) {
    if (!/^[0-9a-f]{64}$/i.test(input.expectedTxHash)) {
      throw new Error("Invalid expectedTxHash: expected 32-byte hex string.");
    }
    if (input.expectedTxHash.toLowerCase() !== rawTxHash) {
      throw new Error(
        `Transaction body hash (${rawTxHash}) does not match expectedTxHash (${input.expectedTxHash.toLowerCase()}).`,
      );
    }
  }
  if (input.inspection !== undefined) {
    if (!input.inspection.ok) {
      throw new Error(
        `Refusing to cosign failed inspection: ${input.inspection.issues.join("; ")}`,
      );
    }
    if (input.inspection.txHash?.toLowerCase() !== rawTxHash) {
      throw new Error(
        `Transaction body hash (${rawTxHash}) does not match inspection.txHash (${input.inspection.txHash ?? "null"}).`,
      );
    }
  }
  if (
    typeof input.tx === "string" &&
    input.signer !== undefined &&
    input.expectedTxHash === undefined &&
    input.inspection === undefined
  ) {
    throw new Error(
      "Refusing to blind-sign raw CBOR in addCosignature: pass a verified `inspection` or `expectedTxHash` matching the transaction body hash.",
    );
  }

  let built: BuiltTx;
  if (input.tx instanceof BuiltTx) {
    built = input.tx;
  } else {
    const builder =
      input.builder ??
      (input.network !== undefined
        ? new TxBuilder({ network: input.network, provider: input.provider })
        : undefined);
    if (builder === undefined) {
      throw new Error(
        "Provide `builder` or `network` (with `provider` or `knownUtxos`) when cosigning raw CBOR.",
      );
    }
    built = await builder.fromCbor(
      input.tx,
      input.knownUtxos !== undefined ? { knownUtxos: input.knownUtxos } : undefined,
    );
  }

  if (input.witness !== undefined) {
    await built.addWitnesses(input.witness);
  }
  if (input.signer !== undefined) {
    await built.sign({ signers: [input.signer], partial: true });
  }

  const verified = (await signedKeyHashes(built.partialTx)).map((h) =>
    h.toLowerCase(),
  );
  return {
    built,
    cbor: built.partialTx,
    txHash: built.txHash,
    signedKeyHashes: verified,
    missing: built.missing,
    complete: built.signedTx !== undefined,
  };
}

/**
 * Inspect which campaign `approvers` listed in `tx`'s `required_signers` have
 * provided verified Ed25519 signatures and which are still missing. Refuses
 * transactions with `is_valid = false`.
 */
export async function missingApprovers(options: {
  tx: string | BuiltTx;
  approvers: readonly string[];
}): Promise<ApproverSignatureStatus> {
  const cbor = options.tx instanceof BuiltTx ? options.tx.partialTx : options.tx;
  assertTxIsValidFlag(cbor);

  const rawTx = core.Transaction.fromCbor(core.TxCBOR(cbor));
  const reqSigners = (rawTx.toCore().body.requiredExtraSignatures ?? []).map((h) =>
    String(h).toLowerCase(),
  );
  const approverSet = new Set(options.approvers.map((h) => h.toLowerCase()));
  const required = Array.from(new Set(reqSigners.filter((h) => approverSet.has(h))));

  const verified = new Set(
    (await signedKeyHashes(cbor)).map((h) => h.toLowerCase()),
  );
  const signed = required.filter((h) => verified.has(h));
  const missing = required.filter((h) => !verified.has(h));

  return { required, signed, missing };
}

/**
 * Verify `is_valid === true` and completeness of a signed transaction, then
 * submit it and return its transaction hash.
 */
export async function submitSignedTx(
  input: SubmitSignedTxInput,
): Promise<string> {
  const cbor = input.tx instanceof BuiltTx ? input.tx.partialTx : input.tx;
  assertTxIsValidFlag(cbor);

  if (input.tx instanceof BuiltTx) {
    if (input.tx.missing.length > 0) {
      const missingHashes = input.tx.missing.map((m) => m.keyHash).join(", ");
      throw new Error(
        `Transaction is missing required signatures: ${missingHashes}`,
      );
    }
    await input.tx.submit(
      input.submitter !== undefined ? { submitter: input.submitter } : undefined,
    );
    return input.tx.txHash;
  }

  const builder =
    input.builder ??
    (input.network !== undefined && input.provider !== undefined
      ? new TxBuilder({ network: input.network, provider: input.provider })
      : undefined);
  if (builder !== undefined) {
    const loaded = await builder.fromCbor(input.tx);
    if (loaded.missing.length > 0) {
      const missingHashes = loaded.missing.map((m) => m.keyHash).join(", ");
      throw new Error(
        `Transaction is missing required signatures: ${missingHashes}`,
      );
    }
    const submitter = input.submitter ?? input.provider;
    await loaded.submit(submitter !== undefined ? { submitter } : undefined);
    return loaded.txHash;
  }

  const submitter = input.submitter ?? input.provider;
  if (submitter === undefined) {
    throw new Error("Provide `submitter` or `provider` to submit raw transaction CBOR.");
  }
  const rawTx = core.Transaction.fromCbor(core.TxCBOR(input.tx));
  const required = (rawTx.toCore().body.requiredExtraSignatures ?? []).map((h) =>
    String(h).toLowerCase(),
  );
  const verified = new Set(
    (await signedKeyHashes(input.tx)).map((h) => h.toLowerCase()),
  );
  const missing = required.filter((h) => !verified.has(h));
  if (missing.length > 0) {
    throw new Error(
      `Transaction is missing required signatures: ${missing.join(", ")}`,
    );
  }
  await submitter.submitTx(input.tx);
  return resolveTxHash(input.tx);
}
