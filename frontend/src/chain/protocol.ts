import type { UTxO } from "@meshsdk/core";
import type {
  Blueprint,
  BuiltCampaignTx,
  BuiltClubTx,
  BuiltTreasuryTx,
  BuiltVentureTx,
  CampaignProtocol,
  DeploymentVerification,
  LiveCampaign,
  ReferenceScriptLocation,
  SettingsDeployment,
  SettingsRef,
  SettingsState,
} from "cardao-build-off-chain";

import { loadOffChainLibrary } from "../lib/offchain";
import type { TxLifecycleState, TxReceipt, TxSummary } from "../ui/TxStatus";
import { waitForWalletSpend, type ConnectedWalletSession } from "../wallet/cip30";
import type { CardanoNetwork, ProviderPlan } from "./config";
import { createMeshProvider, type MeshChainProvider } from "./provider";

const HASH28_RE = /^[0-9a-f]{56}$/i;
const HASH32_RE = /^[0-9a-f]{64}$/i;
const EVEN_HEX_RE = /^[0-9a-f]*$/i;

export const PROTOCOL_OVERRIDE_STORAGE_KEY = "cardao.build.protocolOverride";

export type SessionProtocolOverride =
  | {
      readonly kind: "deployment";
      readonly settings: SettingsDeployment;
      readonly expectedScriptHash?: string;
      readonly referenceScript?: ReferenceScriptLocation;
    }
  | {
      readonly kind: "settings-ref";
      readonly settings: SettingsRef;
      readonly expectedScriptHash?: string;
    };

export type ResolvedProtocolState =
  | {
      readonly status: "loading";
      readonly network: CardanoNetwork;
    }
  | {
      readonly status: "undeployed";
      readonly network: CardanoNetwork;
      readonly hasBlueprint: boolean;
      readonly message: string;
    }
  | {
      readonly status: "missing-blueprint";
      readonly network: CardanoNetwork;
      readonly source: "registry" | "session";
      readonly expectedScriptHash: string | null;
      readonly message: string;
    }
  | {
      readonly status: "ready";
      readonly network: CardanoNetwork;
      readonly source: "registry" | "session";
      readonly protocol: CampaignProtocol;
      readonly settingsDeployment: SettingsDeployment | null;
      readonly matchesPublicDeployment?: boolean;
      readonly referenceScriptHint?: ReferenceScriptLocation;
      readonly hashVerification: Extract<DeploymentVerification, { ok: true }> | null;
    }
  | {
      readonly status: "error";
      readonly network: CardanoNetwork;
      readonly message: string;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseSettingsDeploymentRecord(
  obj: Record<string, unknown>,
): { ok: true; value: SettingsDeployment } | { ok: false; error: string } {
  const seedRaw = obj.seedUtxo;
  if (!isRecord(seedRaw)) {
    return { ok: false, error: "Deployment JSON must include seedUtxo: { txHash, outputIndex }." };
  }
  const txHash = typeof seedRaw.txHash === "string" ? seedRaw.txHash.trim().toLowerCase() : "";
  const outputIndex = seedRaw.outputIndex;
  if (!HASH32_RE.test(txHash)) {
    return { ok: false, error: "seedUtxo.txHash must be a 64-character hex transaction hash." };
  }
  if (typeof outputIndex !== "number" || !Number.isSafeInteger(outputIndex) || outputIndex < 0) {
    return { ok: false, error: "seedUtxo.outputIndex must be a non-negative integer." };
  }
  const authKeyHash =
    typeof obj.authKeyHash === "string" ? obj.authKeyHash.trim().toLowerCase() : "";
  if (!HASH28_RE.test(authKeyHash)) {
    return { ok: false, error: "authKeyHash must be a 56-character (28-byte) hex key hash." };
  }
  const applyDelay = obj.applyDelay ?? 0;
  if (typeof applyDelay !== "number" || !Number.isSafeInteger(applyDelay) || applyDelay < 0) {
    return { ok: false, error: "applyDelay must be a non-negative integer in milliseconds." };
  }
  return {
    ok: true,
    value: {
      seedUtxo: { txHash, outputIndex },
      authKeyHash,
      applyDelay,
    },
  };
}

function parseReferenceScriptRecord(
  raw: unknown,
): { ok: true; value: ReferenceScriptLocation | undefined } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (!isRecord(raw)) {
    return { ok: false, error: "referenceScript must be an object with txHash and outputIndex." };
  }
  const txHash = typeof raw.txHash === "string" ? raw.txHash.trim().toLowerCase() : "";
  const outputIndex = raw.outputIndex;
  if (!HASH32_RE.test(txHash)) {
    return { ok: false, error: "referenceScript.txHash must be a 64-character hex hash." };
  }
  if (typeof outputIndex !== "number" || !Number.isSafeInteger(outputIndex) || outputIndex < 0) {
    return { ok: false, error: "referenceScript.outputIndex must be a non-negative integer." };
  }
  return { ok: true, value: { txHash, outputIndex } };
}

/**
 * Parse a user-supplied JSON string representing either:
 * 1. A NetworkDeployment (`{ settings, scriptHash, referenceScript? }`)
 * 2. A SettingsDeployment (`{ seedUtxo, authKeyHash, applyDelay }`)
 * 3. A SettingsRef (`{ policyId, tokenName, address?, scriptHash? }`)
 */
export function parseSessionProtocolJson(
  raw: string,
): { readonly ok: true; readonly override: SessionProtocolOverride } | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Paste a Settings deployment JSON object." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "Invalid JSON syntax. Check quotes, commas, and braces." };
  }

  if (!isRecord(parsed)) {
    return { ok: false, error: "Protocol configuration must be a JSON object." };
  }
  let expectedScriptHash: string | undefined;
  if (parsed.scriptHash !== undefined && parsed.scriptHash !== null && parsed.scriptHash !== "") {
    if (typeof parsed.scriptHash !== "string" || !HASH28_RE.test(parsed.scriptHash.trim())) {
      return { ok: false, error: "scriptHash must be a 56-character (28-byte) hex hash." };
    }
    expectedScriptHash = parsed.scriptHash.trim().toLowerCase();
  }

  // Case 1: NetworkDeployment ({ settings: SettingsDeployment, scriptHash?, referenceScript? })
  if (isRecord(parsed.settings)) {
    const dep = parseSettingsDeploymentRecord(parsed.settings);
    if (!dep.ok) return dep;

    const refScript = parseReferenceScriptRecord(parsed.referenceScript);
    if (!refScript.ok) return refScript;

    return {
      ok: true,
      override: {
        kind: "deployment",
        settings: dep.value,
        expectedScriptHash,
        referenceScript: refScript.value,
      },
    };
  }

  // Case 2: Bare SettingsDeployment ({ seedUtxo, authKeyHash, applyDelay })
  if ("seedUtxo" in parsed || "authKeyHash" in parsed) {
    const dep = parseSettingsDeploymentRecord(parsed);
    if (!dep.ok) return dep;
    return {
      ok: true,
      override: {
        kind: "deployment",
        settings: dep.value,
        expectedScriptHash,
      },
    };
  }

  // Case 3: Direct SettingsRef ({ policyId, tokenName, address? })
  if ("policyId" in parsed) {
    return parseManualSettingsRef({
      policyId: typeof parsed.policyId === "string" ? parsed.policyId : "",
      tokenName: typeof parsed.tokenName === "string" ? parsed.tokenName : "",
      address: typeof parsed.address === "string" ? parsed.address : "",
      expectedScriptHash,
    });
  }

  return {
    ok: false,
    error:
      "Unrecognized deployment JSON. Provide { seedUtxo, authKeyHash, applyDelay }, { settings, scriptHash }, or { policyId, tokenName, address }.",
  };
}

/** Validate manually typed Settings policyId, tokenName, optional address, and optional scriptHash. */
export function parseManualSettingsRef(input: {
  readonly policyId: string;
  readonly tokenName: string;
  readonly address?: string;
  readonly expectedScriptHash?: string;
}): { readonly ok: true; readonly override: SessionProtocolOverride } | { readonly ok: false; readonly error: string } {
  const policyId = input.policyId.trim().toLowerCase();
  if (!HASH28_RE.test(policyId)) {
    return { ok: false, error: "Settings policyId must be a 56-character (28-byte) hex hash." };
  }
  const tokenName = input.tokenName.trim().toLowerCase();
  if (tokenName.length % 2 !== 0 || !EVEN_HEX_RE.test(tokenName)) {
    return { ok: false, error: "Settings tokenName must be even-length hex bytes." };
  }
  const address = (input.address ?? "").trim();
  const expectedRaw = (input.expectedScriptHash ?? "").trim().toLowerCase();
  if (expectedRaw && !HASH28_RE.test(expectedRaw)) {
    return { ok: false, error: "Expected script hash must be a 56-character (28-byte) hex hash." };
  }

  return {
    ok: true,
    override: {
      kind: "settings-ref",
      settings: { policyId, tokenName, address },
      expectedScriptHash: expectedRaw || undefined,
    },
  };
}

export function loadSessionProtocolOverride(
  storage?: Pick<Storage, "getItem">,
): SessionProtocolOverride | null {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.sessionStorage : undefined);
    const raw = store?.getItem(PROTOCOL_OVERRIDE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = parseSessionProtocolJson(raw);
    return parsed.ok ? parsed.override : null;
  } catch {
    return null;
  }
}

export function saveSessionProtocolOverride(
  override: SessionProtocolOverride | null,
  storage?: Pick<Storage, "setItem" | "removeItem">,
): void {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.sessionStorage : undefined);
    if (!store) return;
    if (override === null) {
      store.removeItem(PROTOCOL_OVERRIDE_STORAGE_KEY);
      return;
    }
    const payload =
      override.kind === "deployment"
        ? {
            settings: override.settings,
            scriptHash: override.expectedScriptHash,
            referenceScript: override.referenceScript,
          }
        : {
            policyId: override.settings.policyId,
            tokenName: override.settings.tokenName,
            address: override.settings.address,
            scriptHash: override.expectedScriptHash,
          };
    store.setItem(PROTOCOL_OVERRIDE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage restrictions.
  }
}

/**
 * Resolve the active CampaignProtocol from either the versioned deployment
 * registry (`deployments.ts`) or an in-session override. Verifies compiled
 * blueprint script hash against any recorded hash so drift is never hidden.
 */
export async function resolveProtocolState(params: {
  readonly network: CardanoNetwork;
  readonly devnet?: boolean;
  readonly override: SessionProtocolOverride | null;
  readonly blueprint?: Blueprint | null;
}): Promise<ResolvedProtocolState> {
  const { network, override } = params;
  const networkId: 0 | 1 = network === "mainnet" ? 1 : 0;

  try {
    const offchain = await loadOffChainLibrary();
    const bp = params.blueprint === undefined ? offchain.bundledBlueprint : params.blueprint;
    const hasBlueprint = offchain.hasCampaignValidator(bp);

    const registryDeployment = override === null && !params.devnet ? offchain.getDeployment(network) : null;
    const source: "registry" | "session" | null =
      override !== null ? "session" : registryDeployment !== null ? "registry" : null;

    if (source === null) {
      return {
        status: "undeployed",
        network,
        hasBlueprint,
        message:
          `Cardao Build has no recorded deployment on Cardano ${network} yet. ` +
          "Supply a Settings deployment JSON or Settings policy and token below to connect to a local devnet or test instance.",
      };
    }

    const expectedScriptHash =
      override !== null
        ? (override.expectedScriptHash ?? null)
        : (registryDeployment?.scriptHash ?? null);

    if (!hasBlueprint) {
      return {
        status: "missing-blueprint",
        network,
        source,
        expectedScriptHash,
        message:
          "The compiled blueprint does not contain the campaign validator yet. " +
          "Run `just build` once the on-chain campaign validator is built to compile blueprint/plutus.json.",
      };
    }

    let settingsRef: SettingsRef;
    let settingsDeployment: SettingsDeployment | null = null;
    let referenceScriptHint: ReferenceScriptLocation | undefined;

    if (override !== null) {
      if (override.kind === "deployment") {
        settingsDeployment = override.settings;
        settingsRef = offchain.settingsRefFor(override.settings, networkId);
        referenceScriptHint = override.referenceScript;
      } else {
        settingsRef = override.settings;
      }
    } else {
      settingsDeployment = registryDeployment!.settings;
      settingsRef = offchain.settingsRefFor(registryDeployment!.settings, networkId);
      referenceScriptHint = registryDeployment!.referenceScript;
    }

    const protocol = offchain.resolveCampaignProtocol({
      settings: settingsRef,
      networkId,
      blueprint: bp,
    });

    let hashVerification: DeploymentVerification | null = null;
    if (expectedScriptHash !== null) {
      const dummyDeployment: SettingsDeployment = settingsDeployment ?? {
        seedUtxo: { txHash: "00".repeat(32), outputIndex: 0 },
        authKeyHash: "00".repeat(28),
        applyDelay: 0,
      };
      hashVerification = offchain.verifyDeploymentScriptHash(
        {
          settings: dummyDeployment,
          scriptHash: expectedScriptHash,
          referenceScript: referenceScriptHint,
        },
        protocol.scriptHash,
      );
      if (!hashVerification.ok) {
        return { status: "error", network, message: hashVerification.message };
      }
    }

    return {
      status: "ready",
      network,
      source,
      protocol,
      settingsDeployment,
      referenceScriptHint,
      hashVerification,
      matchesPublicDeployment: !params.devnet && offchain.getDeployment(network)?.scriptHash === protocol.scriptHash,
    };
  } catch (err) {
    return {
      status: "error",
      network,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function fetchLiveCampaigns(
  plan: ProviderPlan,
  protocol: CampaignProtocol,
): Promise<readonly LiveCampaign[]> {
  const [provider, offchain] = await Promise.all([
    createMeshProvider(plan),
    loadOffChainLibrary(),
  ]);
  return offchain.listCampaigns(provider, protocol);
}

export async function loadCampaignChain(plan: ProviderPlan, wallet: ConnectedWalletSession) {
  if (!await waitForWalletSpend(wallet)) {
    throw Object.assign(new Error("Wallet view has not caught up with the last spend."), {
      code: "WALLET_SYNC_PENDING",
    });
  }
  const [provider, offchain] = await Promise.all([createMeshProvider(plan), loadOffChainLibrary()]);
  const network = await offchain.resolveCampaignNetwork(
    plan.kind === "devnet" ? "devnet" : plan.network,
    provider,
  );
  return { provider, offchain, network };
}

export async function submitCampaignTx(params: {
  readonly tx: BuiltCampaignTx | BuiltClubTx | BuiltTreasuryTx | BuiltVentureTx;
  readonly provider: MeshChainProvider;
  readonly wallet: ConnectedWalletSession;
  readonly summary: TxSummary;
  readonly onProgress: (state: Extract<TxLifecycleState, { phase: "submitting" | "confirming" }>) => void;
}): Promise<TxReceipt> {
  const { tx, provider, wallet, summary, onProgress } = params;
  const identity = { txHash: tx.txHash, summary };
  const receipt = { ...identity, feeLovelace: tx.summary.fee };
  const { confirmCampaignTransaction, submitSignedTx } = await loadOffChainLibrary();
  let acknowledged = false;
  onProgress({ ...identity, phase: "submitting" });
  try {
    await submitSignedTx({ tx: tx.built, submitter: provider });
    acknowledged = true;
  } catch (error) {
    if (!isRecord(error) || error.code !== "SUBMIT_FAILED") throw error;
  }

  onProgress({ ...identity, phase: "confirming", acknowledged });
  try {
    await confirmCampaignTransaction(tx.txHash, provider);
  } catch (error) {
    if (isRecord(error) && error.code === "SCRIPT_FAILED") {
      return { ...receipt, phase: "rejected" };
    }
    return { ...receipt, phase: acknowledged ? "submitted" : "submission-uncertain" };
  }
  const walletSynced = await waitForWalletSpend(wallet, tx.built.inputs);
  const { action, closed } = tx.summary;
  const closingAction = closed && (action === "pay" || action === "refund") ? action : undefined;
  return { ...receipt, phase: "confirmed", walletSynced, closingAction };
}

export async function fetchSingleCampaign(
  plan: ProviderPlan,
  protocol: CampaignProtocol,
  id: string,
): Promise<LiveCampaign | null> {
  const [provider, offchain] = await Promise.all([
    createMeshProvider(plan),
    loadOffChainLibrary(),
  ]);
  return offchain.getCampaign(provider, protocol, id);
}

export async function fetchProtocolRules(
  plan: ProviderPlan,
  protocol: CampaignProtocol,
): Promise<{ readonly utxo: UTxO; readonly state: SettingsState } | null> {
  if (!protocol.settings.address) return null;
  const [provider, offchain] = await Promise.all([
    createMeshProvider(plan),
    loadOffChainLibrary(),
  ]);
  const utxo = await offchain.findSettingsUtxo(provider, protocol.settings);
  if (!utxo || !utxo.output.plutusData) return null;
  const decoded = offchain.decodeSettings(utxo.output.plutusData, protocol.networkId);
  return { utxo, state: decoded.state };
}
