import {
  type BuiltTx,
  type Data,
  deserializeAddress,
  type IFetcher,
  type ISubmitter,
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
  nonNegativeInt,
  option,
  parseAddress,
  parseDatum,
  type PlutusJson,
  positiveInt,
  sameAddress,
} from "./datum.js";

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

/** The UTxO holding the settings NFT, or undefined if it is not on chain. */
export async function findSettingsUtxo(
  fetcher: IFetcher,
  settings: SettingsRef,
): Promise<UTxO | undefined> {
  const utxos = await fetcher.fetchAddressUTxOs(
    settings.address,
    settings.policyId + settings.tokenName,
  );
  return utxos.find((u) => u.output.plutusData !== undefined);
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
export async function chainTime(fetcher: IFetcher): Promise<number> {
  const block = await fetcher.get("blocks/latest");
  return Number(block.time) * 1000;
}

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
};

/** The current protocol rules and any pending proposal. */
export type SettingsState = {
  rules: Rules;
  pending: { rules: Rules; applyAfter: number } | null;
};

/** The contracts-library parameters of a deployment. */
export function settingsParams(deployment: SettingsDeployment): SettingsParams {
  const auth = { kind: "key", hash: deployment.authKeyHash } as const;
  return {
    seedUtxo: deployment.seedUtxo,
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

  const rules = input.rules ?? defaultRules(changeAddress);
  const authKeyHash = paymentKeyHash(changeAddress);
  const deployment: SettingsDeployment = {
    seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
    authKeyHash,
    applyDelay: input.applyDelay ?? 0,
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
    const newValue = protocolSettingsData(rules);
    const validFrom = await chainTime(this.input.provider);
    const { utxo, datum } = await this.fetch();
    const timing = { validFrom, applyDelay: this.deployment.applyDelay, ttlMs };
    const parts = proposeParts({
      ...timing,
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      newValue,
      proposeAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, applyAfter: proposalTiming(timing).nextApply };
  }

  /**
   * Build the transaction that makes the pending proposal current, valid from
   * `now` (default: the chain's). Fails if there is none, or if that time has
   * not reached its `applyAfter`. Returns the built, UNSIGNED transaction.
   */
  async apply(now?: number): Promise<BuiltTx> {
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
