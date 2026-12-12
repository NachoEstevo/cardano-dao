import {
  BlockfrostProvider,
  type BuiltTx,
  type Data,
  deserializeAddress,
  type IFetcher,
  type ISubmitter,
  KoiosProvider,
  YaciProvider,
  mConStr0,
  networkConfig,
  type NetworkInput,
  resolveScriptHash,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  applyParts,
  launchParts,
  proposalTiming,
  proposeParts,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  type SettingsParams,
  settingsScriptAddress,
  settingsTypedScript,
} from "@contracts-library/meshjs";

import {
  MAX_APPROVERS,
  MAX_CONTRIBUTORS_CAP,
  MAX_FEE_BPS,
  MIN_APPROVERS,
  type Rules,
} from "./campaign.js";
import {
  bool,
  decodeAddress,
  encodeAddressData,
  encodeBool,
  fields,
  integer,
  isHash28,
  nonNegativeInt,
  option,
  parseAddress,
  parseDatum,
  type PlutusJson,
  positiveInt,
  requireHash28,
  sameAddress,
} from "./datum.js";

// Adapted from cardano-init v0.6.1 (Apache-2.0); modified for Cardao Build.
// Version note: @contracts-library/meshjs (package.json) ships the Settings
// validator that the on-chain code reads through contracts-library-aiken
// (../on-chain/aiken.toml). Bump the two together.
//
// The protocol's Settings instance, driven through @contracts-library/meshjs
// (beta). It stores `ProtocolSettings { rules: Rules }` (open, min_quorum,
// max_contributors, fee, fee_to). Changing it takes two transactions: `propose`
// writes the new Rules as pending, and `apply` makes them current once
// `applyDelay` ms have passed since the proposal's validity window closed.
// This module has no Node-only imports.

/** Provider interface needed to read Settings state and submit transactions. */
export type SettingsProvider = IFetcher & ISubmitter;

/** Identifier and address of a deployed Settings NFT instance. */
export type SettingsRef = {
  policyId: string;
  tokenName: string;
  address: string;
};

const TX_HASH_RE = /^[0-9a-f]{64}$/i;
const VALID_DEPLOYMENT_NETWORKS = new Set(["preview", "preprod", "mainnet", "devnet"] as const);

// Pinned Blake2b-224 hash of @contracts-library/meshjs@0.2.0 settingsTypedScript
// applied to canonical zero-probe params.
const EXPECTED_SETTINGS_TYPED_PROBE_HASH =
  "9d673c965314c61e962d845c9272266d5d8f338c88d8c745bce9dc38";

let settingsTypedVerified = false;

/**
 * Verify that the bundled `@contracts-library/meshjs` precompiled
 * `settingsTypedScript` matches the expected Plutus V3 validator bytecode.
 */
export function verifySettingsTypedScript(): void {
  if (settingsTypedVerified) return;
  const probe = settingsTypedScript({
    seedUtxo: { txHash: "0".repeat(64), outputIndex: 0 },
    proposeAuth: { kind: "key", hash: "0".repeat(56) },
    applyAuth: { kind: "key", hash: "0".repeat(56) },
    applyDelay: 0,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  });
  if (probe.version !== "V3") {
    throw new Error(`Unexpected Settings script Plutus version "${probe.version}": expected "V3".`);
  }
  const actualHash = resolveScriptHash(probe.code, probe.version).toLowerCase();
  if (actualHash !== EXPECTED_SETTINGS_TYPED_PROBE_HASH) {
    throw new Error(
      `Settings validator integrity check failed: expected probe hash ${EXPECTED_SETTINGS_TYPED_PROBE_HASH}, got ${actualHash}.`,
    );
  }
  settingsTypedVerified = true;
}

/** Whether `feeTo` parses as a script payment address (paid with NoDatum ADA-only outputs). */
export function isScriptFeeRecipient(feeTo: string): boolean {
  return parseAddress(feeTo)?.payment.kind === "script";
}

/**
 * BlockfrostProvider, YaciProvider, and KoiosProvider catch HTTP/network
 * failures inside fetchAddressUTxOs and return `[]`. Check an empty result
 * against the address index itself before reporting missing outputs.
 */
export async function fetchAddressUtxosChecked(
  fetcher: IFetcher,
  address: string,
  asset?: string,
): Promise<UTxO[]> {
  // Koios always reads the whole address and filters assets locally. The
  // unfiltered read distinguishes a missing NFT from a failed address query.
  const filter = fetcher instanceof KoiosProvider ? undefined : asset;
  const utxos =
    filter === undefined
      ? await fetcher.fetchAddressUTxOs(address)
      : await fetcher.fetchAddressUTxOs(address, filter);
  if (utxos.length > 0) {
    if (fetcher instanceof KoiosProvider && asset !== undefined) {
      return utxos.filter((utxo) => utxo.output.amount.some((item) => item.unit === asset));
    }
    return utxos;
  }

  let empty = true;
  try {
    if (fetcher instanceof KoiosProvider) {
      const rows = await fetcher.post("address_info", { _addresses: [address] });
      empty = Array.isArray(rows) && rows.every((row) =>
        row?.address === address && Array.isArray(row.utxo_set) && row.utxo_set.length === 0
      );
    } else if (fetcher instanceof BlockfrostProvider || fetcher instanceof YaciProvider) {
      const path = `addresses/${address}/utxos${filter ? "/" + filter : ""}?page=1`;
      const rows = await fetcher.get(path);
      empty = Array.isArray(rows) && rows.length === 0;
    }
  } catch (error) {
    // Mesh 1.9.2 serializes HTTP errors with status and data. A Blockfrost
    // component-not-found response is valid for an unused address or token.
    let status: number | undefined;
    let missingComponent = false;
    if (typeof error === "string") {
      try {
        const response = JSON.parse(error);
        if (Number.isInteger(response?.status)) status = response.status;
        missingComponent = status === 404 && response?.data?.status_code === 404 &&
          response.data.error === "Not Found";
      } catch { /* A transport failure may have no HTTP response. */ }
    }
    if (!(fetcher instanceof BlockfrostProvider && missingComponent)) {
      const detail = status === undefined ? "" : ` (HTTP ${status})`;
      throw new Error(`Provider unreachable while reading address outputs${detail}.`);
    }
  }
  if (!empty) {
    throw new Error("Provider returned inconsistent address outputs. Refresh the chain data.");
  }
  if (typeof fetcher.fetchLatestBlock === "function") {
    await chainTime(fetcher);
  }
  return utxos;
}

/** Check the address and NFT identity of a Settings reference input. */
export function holdsSettingsNft(utxo: UTxO, settings: SettingsRef): boolean {
  const unit = (settings.policyId + settings.tokenName).toLowerCase();
  if (!sameAddress(utxo.output.address, settings.address) || !Array.isArray(utxo.output.amount)) {
    return false;
  }
  const amount = utxo.output.amount;
  // ContractsLibrary uses has_nft_strict: the Settings NFT is the only native asset.
  return amount.length === 2 &&
    amount.some((asset) => asset.unit === "lovelace" && /^[1-9]\d*$/.test(asset.quantity)) &&
    amount.some((asset) => asset.unit.toLowerCase() === unit && asset.quantity === "1");
}

/** The UTxO holding the settings NFT, or undefined if it is not on chain. */
export async function findSettingsUtxo(
  fetcher: IFetcher,
  settings: SettingsRef,
): Promise<UTxO | undefined> {
  const assetUnit = (settings.policyId + settings.tokenName).toLowerCase();
  const utxos = await fetchAddressUtxosChecked(fetcher, settings.address, assetUnit);
  const matches = utxos.filter(
    (utxo) => Boolean(utxo.output.plutusData) && holdsSettingsNft(utxo, settings),
  );
  if (matches.length > 1) {
    throw new Error(`Multiple UTxOs at ${settings.address} claim to hold Settings NFT ${assetUnit}.`);
  }
  return matches[0];
}

/**
 * How long a propose transaction stays valid unless told otherwise. It must
 * outlast block production (about 20 s on public networks) plus submission;
 * apply waits for it to end.
 */
export const PROPOSE_TTL_MS = 180_000;

/**
 * Lovelace locked in the Settings UTxO at launch. Larger than the library's
 * 1.5 ada default because `propose` stores both current and pending `Rules`
 * (including full Shelley base addresses) in the same inline datum.
 */
export const SETTINGS_MIN_LOVELACE = 3_000_000n;

/** Default launch rules: open, quorum >= 1, up to 50 contributors, 2% fee. */
export function defaultRules(feeTo: string): Rules {
  return {
    open: true,
    minQuorum: MIN_APPROVERS,
    maxContributors: MAX_CONTRIBUTORS_CAP,
    fee: 200,
    feeTo,
  };
}

/** Whether two `Rules` values carry identical protocol parameters and fee address. */
export function rulesEqual(a: Rules, b: Rules): boolean {
  return (
    a.open === b.open &&
    a.minQuorum === b.minQuorum &&
    a.maxContributors === b.maxContributors &&
    a.fee === b.fee &&
    sameAddress(a.feeTo, b.feeTo)
  );
}

/** Validate protocol `Rules` before encoding or proposing them. */
export function validateRules(rules: Rules): string[] {
  const errors: string[] = [];
  if (typeof rules.open !== "boolean") {
    errors.push("open must be a boolean.");
  }
  if (
    !Number.isSafeInteger(rules.minQuorum) ||
    rules.minQuorum < MIN_APPROVERS ||
    rules.minQuorum > MAX_APPROVERS
  ) {
    errors.push(`minQuorum must be an integer between ${MIN_APPROVERS} and ${MAX_APPROVERS}.`);
  }
  if (!Number.isSafeInteger(rules.maxContributors) || rules.maxContributors < 1) {
    errors.push("maxContributors must be a positive integer.");
  }
  if (!Number.isSafeInteger(rules.fee) || rules.fee < 0 || rules.fee > MAX_FEE_BPS) {
    errors.push(`fee must be an integer between 0 and ${MAX_FEE_BPS} basis points.`);
  }
  if (parseAddress(rules.feeTo) === null) {
    errors.push("feeTo must be a valid Shelley key or script address.");
  }
  return errors;
}

/**
 * The chain's "now": the latest block's time (POSIX ms). Validity ranges built
 * from it never start ahead of the slot the node checks them against, as the
 * local clock can while the next block is pending.
 */
export function parseBlockTimeMs(raw: unknown): number {
  const entry = Array.isArray(raw) ? raw[0] : raw;
  const candidate =
    entry !== null && typeof entry === "object"
      ? ((entry as Record<string, unknown>).time ??
          (entry as Record<string, unknown>).block_time)
      : undefined;
  if (
    candidate === undefined ||
    candidate === null ||
    candidate === "" ||
    typeof candidate === "boolean"
  ) {
    throw new Error("Invalid block.time timestamp returned by chain provider.");
  }
  const seconds = Number(candidate);
  if (
    !Number.isSafeInteger(seconds) ||
    seconds <= 0 ||
    !Number.isSafeInteger(seconds * 1000)
  ) {
    throw new Error("Invalid block.time timestamp returned by chain provider.");
  }
  return seconds * 1000;
}

function isNotFoundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b404\b|not found/i.test(msg);
}

export async function chainTime(fetcher: IFetcher): Promise<number> {
  if (fetcher instanceof BlockfrostProvider) {
    const block = await fetcher.get("blocks/latest");
    return parseBlockTimeMs(block);
  }
  if (typeof fetcher.fetchLatestBlock === "function") {
    try {
      const block = await fetcher.fetchLatestBlock();
      return parseBlockTimeMs(block);
    } catch (primaryErr) {
      // Koios endpoints (or restricted Koios proxies) expose `tip` with
      // `block_time` even when `block_info` is unavailable.
      if (fetcher instanceof KoiosProvider && typeof fetcher.get === "function") {
        try {
          const tip = await fetcher.get("tip");
          return parseBlockTimeMs(tip);
        } catch {
          throw primaryErr;
        }
      }
      throw primaryErr;
    }
  }

  try {
    const block = await fetcher.get("blocks/latest");
    return parseBlockTimeMs(block);
  } catch (err) {
    if (isNotFoundError(err)) {
      const tip = await fetcher.get("tip");
      return parseBlockTimeMs(tip);
    }
    throw err;
  }
}

export type DeploymentNetwork = "preview" | "preprod" | "mainnet" | "devnet";

/**
 * Everything needed to re-derive a Settings instance: its one-shot seed UTxO,
 * the key that may propose and apply changes, and the apply delay. Persist it
 * (see `saveDeployment` in ./node.ts); validators are bound to it.
 */
export type SettingsDeployment = {
  seedUtxo: { txHash: string; outputIndex: number };
  /** Payment key hash allowed to propose and apply changes. */
  authKeyHash: string;
  /** Minimum ms between a proposal's validity window and its apply. */
  applyDelay: number;
  /** Confirmed transaction that minted the Settings token, when recorded. */
  launchTxHash?: string;
  /** Local launch or publication awaiting confirmation of the exact signed transaction. */
  pendingDeployment?: { kind: "settings" | "referenceScript"; txHash: string };
  /** Confirmed local campaign reference, before it is recorded in the registry. */
  referenceScript?: UTxO["input"];
  /** Network the Settings instance was deployed on (optional for legacy files). */
  network?: DeploymentNetwork;
  /** Network id (0 for testnets/devnet, 1 for mainnet). */
  networkId?: 0 | 1;
  /** Derived Settings policy id (28-byte hex hash) for integrity verification. */
  policyId?: string;
};

/** Validate a `SettingsDeployment` object and optional network/policy binding. */
export function validateSettingsDeployment(
  value: unknown,
  expected?: { network?: DeploymentNetwork; networkId?: 0 | 1 },
): SettingsDeployment {
  if (value === null || typeof value !== "object") {
    throw new Error("Invalid settings deployment: expected an object.");
  }
  const obj = value as Record<string, unknown>;
  const seed = obj.seedUtxo;
  if (seed === null || typeof seed !== "object") {
    throw new Error("Invalid settings deployment: missing seedUtxo.");
  }
  const seedObj = seed as Record<string, unknown>;
  if (typeof seedObj.txHash !== "string" || !TX_HASH_RE.test(seedObj.txHash)) {
    throw new Error("Invalid settings deployment: seedUtxo.txHash must be a 32-byte hex hash.");
  }
  if (
    typeof seedObj.outputIndex !== "number" ||
    !Number.isSafeInteger(seedObj.outputIndex) ||
    seedObj.outputIndex < 0
  ) {
    throw new Error(
      "Invalid settings deployment: seedUtxo.outputIndex must be a non-negative integer.",
    );
  }
  if (typeof obj.authKeyHash !== "string" || !isHash28(obj.authKeyHash)) {
    throw new Error("Invalid settings deployment: authKeyHash must be a 28-byte hex hash.");
  }
  if (
    typeof obj.applyDelay !== "number" ||
    !Number.isSafeInteger(obj.applyDelay) ||
    obj.applyDelay < 0
  ) {
    throw new Error("Invalid settings deployment: applyDelay must be a non-negative integer.");
  }

  const normalized: SettingsDeployment = {
    seedUtxo: {
      txHash: seedObj.txHash.toLowerCase(),
      outputIndex: seedObj.outputIndex,
    },
    authKeyHash: obj.authKeyHash.toLowerCase(),
    applyDelay: obj.applyDelay,
  };

  if (obj.launchTxHash !== undefined) {
    if (typeof obj.launchTxHash !== "string" || !TX_HASH_RE.test(obj.launchTxHash)) {
      throw new Error("Invalid settings deployment: launchTxHash must be a 32-byte hex hash.");
    }
    normalized.launchTxHash = obj.launchTxHash.toLowerCase();
  }

  if (obj.referenceScript !== undefined) {
    const reference = obj.referenceScript;
    if (
      reference === null || typeof reference !== "object" ||
      !("txHash" in reference) || typeof reference.txHash !== "string" ||
      !TX_HASH_RE.test(reference.txHash) ||
      !("outputIndex" in reference) || typeof reference.outputIndex !== "number" ||
      !Number.isSafeInteger(reference.outputIndex) || reference.outputIndex < 0
    ) {
      throw new Error("Invalid settings deployment: invalid referenceScript outpoint.");
    }
    normalized.referenceScript = {
      txHash: reference.txHash.toLowerCase(),
      outputIndex: reference.outputIndex,
    };
  }

  if (obj.pendingDeployment !== undefined) {
    const pending = obj.pendingDeployment;
    if (
      pending === null || typeof pending !== "object" ||
      !("kind" in pending) || (pending.kind !== "settings" && pending.kind !== "referenceScript") ||
      !("txHash" in pending) || typeof pending.txHash !== "string" || !TX_HASH_RE.test(pending.txHash)
    ) {
      throw new Error("Invalid settings deployment: invalid pendingDeployment transaction.");
    }
    if (
      normalized.referenceScript !== undefined ||
      (pending.kind === "settings" && normalized.launchTxHash !== undefined)
    ) {
      throw new Error("Invalid settings deployment: pending transaction already has a confirmed record.");
    }
    normalized.pendingDeployment = { kind: pending.kind, txHash: pending.txHash.toLowerCase() };
  }

  if (obj.network !== undefined) {
    if (
      typeof obj.network !== "string" ||
      !VALID_DEPLOYMENT_NETWORKS.has(obj.network as DeploymentNetwork)
    ) {
      throw new Error("Invalid settings deployment: unrecognized network.");
    }
    normalized.network = obj.network as DeploymentNetwork;
  }

  if (obj.networkId !== undefined) {
    if (obj.networkId !== 0 && obj.networkId !== 1) {
      throw new Error("Invalid settings deployment: networkId must be 0 or 1.");
    }
    normalized.networkId = obj.networkId;
  }

  if (normalized.network !== undefined && normalized.networkId !== undefined) {
    const impliedId = normalized.network === "mainnet" ? 1 : 0;
    if (normalized.networkId !== impliedId) {
      throw new Error(
        `Invalid settings deployment: network "${normalized.network}" disagrees with networkId ${normalized.networkId}.`,
      );
    }
  }

  if (obj.policyId !== undefined) {
    if (typeof obj.policyId !== "string" || !isHash28(obj.policyId)) {
      throw new Error("Invalid settings deployment: policyId must be a 28-byte hex hash.");
    }
    const derived = settingsRefFor(normalized, normalized.networkId ?? 0).policyId.toLowerCase();
    if (obj.policyId.toLowerCase() !== derived) {
      throw new Error(
        `Invalid settings deployment: policyId ${obj.policyId} does not match derived policyId ${derived}.`,
      );
    }
    normalized.policyId = derived;
  }

  if (expected?.networkId !== undefined && normalized.networkId !== undefined) {
    if (normalized.networkId !== expected.networkId) {
      throw new Error(
        `Settings deployment belongs to networkId ${normalized.networkId}, but current environment uses networkId ${expected.networkId}.`,
      );
    }
  }
  if (expected?.network !== undefined && normalized.network !== undefined) {
    if (normalized.network !== expected.network) {
      throw new Error(
        `Settings deployment belongs to network "${normalized.network}", but current environment uses "${expected.network}".`,
      );
    }
  }

  return normalized;
}

/** The current protocol rules and any pending proposal. */
export type SettingsState = {
  rules: Rules;
  pending: { rules: Rules; applyAfter: number } | null;
};

/** The contracts-library parameters of a deployment. */
export function settingsParams(deployment: SettingsDeployment): SettingsParams {
  if (
    typeof deployment.seedUtxo?.txHash !== "string" ||
    !TX_HASH_RE.test(deployment.seedUtxo.txHash)
  ) {
    throw new Error("Invalid deployment.seedUtxo.txHash: expected a 32-byte hex hash.");
  }
  if (
    !Number.isSafeInteger(deployment.seedUtxo.outputIndex) ||
    deployment.seedUtxo.outputIndex < 0
  ) {
    throw new Error("Invalid deployment.seedUtxo.outputIndex: expected a non-negative integer.");
  }
  const authKeyHash = requireHash28(deployment.authKeyHash, "deployment.authKeyHash");
  if (!Number.isSafeInteger(deployment.applyDelay) || deployment.applyDelay < 0) {
    throw new Error("Invalid deployment.applyDelay: expected a non-negative safe integer.");
  }
  const auth = { kind: "key", hash: authKeyHash } as const;
  return {
    seedUtxo: {
      txHash: deployment.seedUtxo.txHash.toLowerCase(),
      outputIndex: deployment.seedUtxo.outputIndex,
    },
    proposeAuth: auth,
    applyAuth: auth,
    applyDelay: deployment.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

/**
 * The parameterised settings script. The typed variant only accepts values
 * shaped `Constr(0, [_])`, which `ProtocolSettings { rules }` is.
 */
export function settingsScriptFor(deployment: SettingsDeployment) {
  verifySettingsTypedScript();
  return settingsTypedScript(settingsParams(deployment));
}

/** The settings NFT and address on-chain validators read as a reference input. */
export function settingsRefFor(
  deployment: SettingsDeployment,
  networkId: number,
): SettingsRef {
  const script = settingsScriptFor(deployment);
  return {
    policyId: resolveScriptHash(script.code, script.version),
    tokenName: SETTINGS_TOKEN_NAME,
    address: settingsScriptAddress(script, networkId),
  };
}

/**
 * `ProtocolSettings { rules: Rules }` as Plutus data:
 * `Constr 0 [Constr 0 [open, min_quorum, max_contributors, fee, fee_to]]`.
 */
export function protocolSettingsData(rules: Rules): Data {
  const errors = validateRules(rules);
  if (errors.length > 0) {
    throw new Error(`Invalid protocol rules: ${errors.join(" ")}`);
  }
  return mConStr0([
    mConStr0([
      encodeBool(rules.open),
      rules.minQuorum,
      rules.maxContributors,
      rules.fee,
      encodeAddressData(rules.feeTo),
    ]),
  ]);
}

function decodeProtocolRules(value: PlutusJson, networkId: 0 | 1): Rules {
  const [inner] = fields(value, 1, 0n);
  const [openRaw, minQuorumRaw, maxContributorsRaw, feeRaw, feeToRaw] = fields(
    inner!,
    5,
    0n,
  );
  const open = bool(openRaw!);
  const minQuorum = positiveInt(minQuorumRaw!);
  if (minQuorum > MAX_APPROVERS) {
    throw new Error(`Malformed datum: minQuorum ${minQuorum} exceeds ${MAX_APPROVERS}`);
  }
  const maxContributors = positiveInt(maxContributorsRaw!);
  const fee = nonNegativeInt(feeRaw!);
  if (fee > MAX_FEE_BPS) {
    throw new Error(`Malformed datum: fee ${fee} exceeds ${MAX_FEE_BPS}`);
  }
  const feeTo = decodeAddress(feeToRaw!, networkId);
  return { open, minQuorum, maxContributors, fee, feeTo };
}

/** Strictly decode the Settings UTxO's inline datum for `networkId`. */
export function decodeSettings(
  datumCbor: string,
  networkId: 0 | 1,
): {
  state: SettingsState;
  datum: SettingsDatum;
} {
  const [currentRaw, nextRaw, nextApplyRaw] = fields(parseDatum(datumCbor), 3, 0n);
  const rules = decodeProtocolRules(currentRaw!, networkId);
  const nextValue = option(nextRaw!);
  const nextApplyValue = option(nextApplyRaw!);
  if ((nextValue === null) !== (nextApplyValue === null)) {
    throw new Error("Malformed datum: Settings next and next_apply must match");
  }
  const pending =
    nextValue !== null && nextApplyValue !== null
      ? {
          rules: decodeProtocolRules(nextValue, networkId),
          applyAfter: integer(nextApplyValue),
        }
      : null;
  return {
    state: { rules, pending },
    datum: {
      current: protocolSettingsData(rules),
      next: pending ? protocolSettingsData(pending.rules) : null,
      nextApply: pending ? pending.applyAfter : null,
    },
  };
}

/** The payment key hash behind a change address. */
function paymentKeyHash(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error("The wallet's change address has no payment key hash");
  return pubKeyHash;
}

export type SettingsInput = {
  /**
   * Reads chain state and submits. Every Mesh provider is both.
   * Give the wallet the same provider object (see `SettingsProvider`).
   */
  provider: SettingsProvider;
  /** The wallet that pays, gets the change, and signs (owner of the Settings). */
  wallet: TxWallet;
  /** "preview", "preprod", "mainnet", or a devnet's `customNetwork(...)`. */
  network: NetworkInput;
};

/**
 * Build the transaction that launches a new Settings instance owned by the
 * wallet's key, with initial `rules` (default: `defaultRules(changeAddress)`).
 * Returns the built, UNSIGNED transaction, the deployment to persist, and the
 * initial rules written on chain.
 */
export async function launchSettings(
  input: SettingsInput & { rules?: Rules; applyDelay?: number },
): Promise<{ built: BuiltTx; deployment: SettingsDeployment; rules: Rules }> {
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { changeAddress, utxos } = await builder.readPayer(input.wallet);
  const seed = utxos[0];
  if (seed === undefined) throw new Error("No UTxOs found in wallet");

  const applyDelay = input.applyDelay ?? 0;
  if (!Number.isSafeInteger(applyDelay) || applyDelay < 0) {
    throw new Error("Invalid applyDelay: expected a non-negative safe integer.");
  }
  const rules = input.rules ?? defaultRules(changeAddress);
  const authKeyHash = paymentKeyHash(changeAddress);
  const deployment: SettingsDeployment = {
    seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
    authKeyHash,
    applyDelay,
  };

  const parts = launchParts({
    script: settingsScriptFor(deployment),
    seedUtxo: toMeshUtxo(seed),
    datum: {
      current: protocolSettingsData(rules),
      next: null,
      nextApply: null,
    },
    applyAuth: { kind: "key", hash: authKeyHash },
    networkId: networkConfig(input.network).networkId === 1 ? 1 : 0,
    minUtxoLovelace: SETTINGS_MIN_LOVELACE,
  });
  const built = await builder.build(parts, { payer: input.wallet });
  return { built, deployment, rules };
}

/** A launched Settings instance: read it, propose new rules, and apply them. */
export class ProtocolSettings {
  readonly ref: SettingsRef;
  private readonly input: SettingsInput;
  private readonly deployment: SettingsDeployment;
  private readonly networkId: 0 | 1;
  private readonly builder: TxBuilder;

  constructor(input: SettingsInput & { deployment: SettingsDeployment }) {
    this.input = input;
    this.deployment = input.deployment;
    this.networkId = networkConfig(input.network).networkId === 1 ? 1 : 0;
    this.ref = settingsRefFor(input.deployment, this.networkId);
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  /** The Settings UTxO and its decoded datum. */
  async fetch(): Promise<{ utxo: UTxO; state: SettingsState; datum: SettingsDatum }> {
    const utxo = await findSettingsUtxo(this.input.provider, this.ref);
    if (utxo === undefined) {
      throw new Error(
        `Settings UTxO not found at ${this.ref.address}. ` +
          "Launch it first (`just -f off-chain/Justfile settings-init`).",
      );
    }
    return { utxo, ...decodeSettings(utxo.output.plutusData!, this.networkId) };
  }

  /** The current protocol rules and any pending proposal. */
  async read(): Promise<SettingsState> {
    return (await this.fetch()).state;
  }

  /**
   * Build the transaction that proposes new `rules`, valid for `ttlMs` from
   * now. Returns the built, UNSIGNED transaction and the earliest time
   * (POSIX ms) it can be applied.
   */
  async propose(
    rules: Rules,
    ttlMs = PROPOSE_TTL_MS,
  ): Promise<{ built: BuiltTx; applyAfter: number }> {
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
      throw new Error("Invalid ttlMs: expected a positive safe integer.");
    }
    const newValue = protocolSettingsData(rules);
    const validFrom = await chainTime(this.input.provider);
    const { utxo, datum } = await this.fetch();
    const timing = { validFrom, applyDelay: this.deployment.applyDelay, ttlMs };
    const computedTiming = proposalTiming(timing);
    if (
      !Number.isSafeInteger(computedTiming.untilMs) ||
      !Number.isSafeInteger(computedTiming.nextApply)
    ) {
      throw new Error("Proposal timing overflows safe integer bounds.");
    }
    const parts = proposeParts({
      ...timing,
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      newValue,
      proposeAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, applyAfter: computedTiming.nextApply };
  }

  /**
   * Build the transaction that makes the pending proposal current, valid from
   * `now` (default: the chain's). Fails if there is none, or if that time has
   * not reached its `applyAfter`. Returns the built, UNSIGNED transaction.
   */
  async apply(now?: number): Promise<BuiltTx> {
    if (now !== undefined && (!Number.isSafeInteger(now) || now <= 0)) {
      throw new Error("Invalid now timestamp: expected a positive safe integer.");
    }
    const validFrom = now ?? (await chainTime(this.input.provider));
    const { utxo, datum } = await this.fetch();
    const parts = applyParts({
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      validFrom,
      applyAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }
}
