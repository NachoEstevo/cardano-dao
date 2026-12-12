import type { Cip30WalletApi, DataSignature } from "@meshsdk/core";

import type { CardanoNetwork, ProviderPlan } from "../chain/config";
import {
  corroborateWalletUtxosOnProvider,
  createMeshProvider,
  fetchDevnetMagic,
  type WalletCorroborationResult,
} from "../chain/provider";
import { loadMeshCore } from "../lib/offchain";
import { mapChainError } from "./errors";

export type Cip30ExtendedApi = Cip30WalletApi & {
  signData?(addressHex: string, payloadHex: string): Promise<DataSignature>;
  getBalance?(): Promise<string>;
  getUsedAddresses?(): Promise<string[]>;
  getUnusedAddresses?(): Promise<string[]>;
  getCollateral?(params?: { amount?: string }): Promise<string[] | null | undefined>;
  getNetworkMagic?(): Promise<number>;
  cip142?: { getNetworkMagic?(): Promise<number> };
  experimental?: {
    getNetworkMagic?(): Promise<number>;
    getCollateral?(params?: { amount?: string }): Promise<string[] | null | undefined>;
  };
};

export interface Cip30Extension {
  readonly id: string;
  readonly name: string;
  readonly icon?: string;
  readonly apiVersion?: string;
  enable(): Promise<Cip30ExtendedApi>;
  isEnabled?(): Promise<boolean>;
}

export interface ConnectedWalletSession {
  readonly walletId: string;
  readonly walletName: string;
  readonly walletIcon?: string;
  readonly networkId: number;
  readonly networkMagic?: number | null;
  readonly networkCorroboration?: "cip142" | WalletCorroborationResult;
  readonly networkWarningDetail?: string;
  readonly expectedNetwork: CardanoNetwork;
  readonly isMainnetWarning: boolean;
  readonly isWrongNetwork: boolean;
  readonly address: string;
  readonly rawChangeAddressHex: string;
  /** Primary 28-byte lowercase hex payment key hash, or null if address is script/pointer/unparseable. */
  readonly paymentKeyHash: string | null;
  /** All unique decoded bech32 addresses reported by the wallet (change, used, unused). */
  readonly addresses: readonly string[];
  /** Optional non-primary wallet address with a payment key hash distinct from `paymentKeyHash`. */
  readonly distinctPaymentAddress?: string;
  /** All unique 28-byte lowercase hex payment key hashes across change, used, unused, and UTxO addresses. */
  readonly paymentKeyHashes: readonly string[];
  /** All wallet UTxO outpoints (`txHash#outputIndex`) from CIP-30 `getUtxos()`. */
  readonly utxoOutpoints: readonly string[];
  /** All wallet collateral UTxO outpoints (`txHash#outputIndex`) from CIP-30 `getCollateral()`. */
  readonly collateralOutpoints: readonly string[];
  readonly balanceLovelace: bigint;
  readonly utxoCount: number;
  readonly balanceReadError?: string;
  /** True when the wallet has 0 UTxOs / 0 lovelace and can still act as a pure cosigner. */
  readonly isPureCosigner: boolean;
  readonly api: Cip30ExtendedApi;
}

const confirmedSpends = new Map<string, Set<string>>();

async function readWalletInputs(api: Pick<Cip30ExtendedApi, "getUtxos">) {
  const { core } = await loadMeshCore();
  const raw = await api.getUtxos();
  const inputs = (raw ?? []).map(hex => core.Serialization.TransactionUnspentOutput.fromCbor(core.HexBlob(hex)));
  const refs = inputs.map(u => `${u.input().transactionId()}#${u.input().index()}`);
  return { inputs, refs };
}

/** Wait for the CIP-30 view to drop inputs the chain has already spent. */
export async function waitForWalletSpend(
  wallet: Pick<ConnectedWalletSession, "api" | "rawChangeAddressHex">,
  spent: readonly { txHash: string; outputIndex: number }[] = [],
): Promise<boolean> {
  const address = wallet.rawChangeAddressHex.toLowerCase();
  const pending = confirmedSpends.get(address) ?? new Set<string>();
  for (const input of spent) pending.add(`${input.txHash}#${input.outputIndex}`);
  if (pending.size === 0) return true;
  confirmedSpends.set(address, pending);

  const deadline = Date.now() + 15_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), deadline - Date.now());
  });
  try {
    while (Date.now() < deadline) {
      const checked = [...pending];
      const observed = await Promise.race([readWalletInputs(wallet.api), timeout]);
      if (observed === "timeout") return false;
      const walletInputs = new Set(observed.refs);
      for (const ref of checked) {
        if (!walletInputs.has(ref)) pending.delete(ref);
      }
      if (pending.size === 0) {
        confirmedSpends.delete(address);
        return true;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 1_000));
    }
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
  return false;
}

export interface WalletChangeSnapshot {
  readonly networkId: number;
  readonly networkMagic?: number | null;
  readonly rawChangeAddressHex: string;
}

export interface SimpleTxSignResult {
  readonly txHash: string;
  readonly feeLovelace: bigint;
  readonly signedCborHex: string;
}

export const LAST_WALLET_STORAGE_KEY = "cardao.build.lastWalletId";

export const EXPECTED_NETWORK_MAGIC: Record<CardanoNetwork, number> = {
  preprod: 1,
  preview: 2,
  mainnet: 764824073,
};

const EVEN_HEX_RE = /^[0-9a-f]+$/i;
const HASH28_RE = /^[0-9a-f]{56}$/i;
const MAX_WALLET_NAME_LEN = 48;
const MAX_WALLET_VERSION_LEN = 16;
const MAX_WALLET_ICON_CHARS = 32_768;
const MAX_SIMPLE_TX_FEE_LOVELACE = 5_000_000n;
const CONTROL_AND_BIDI_RE =
  /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const SAFE_DATA_IMAGE_RE =
  /^data:image\/(png|jpeg|webp|gif|svg\+xml)(?:;charset=[a-z0-9-]+)?(?:;base64)?,[A-Za-z0-9+/=%._~-]+$/i;
const DANGEROUS_SVG_RE =
  /<script\b|foreignObject\b|<iframe\b|<object\b|<embed\b|\bon[a-z]+\s*=|javascript:|xlink:href\s*=\s*["']?\s*https?:/i;

export function sanitizeWalletText(raw: string, maxLen: number): string {
  return raw.replace(CONTROL_AND_BIDI_RE, "").trim().slice(0, maxLen);
}

export function sanitizeWalletIcon(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_WALLET_ICON_CHARS) return undefined;
  const match = SAFE_DATA_IMAGE_RE.exec(trimmed);
  if (!match) return undefined;
  if (match[1]?.toLowerCase() === "svg+xml") {
    const commaIdx = trimmed.indexOf(",");
    const payload = trimmed.slice(commaIdx + 1);
    const isBase64 = /;base64,/i.test(trimmed.slice(0, commaIdx + 1));
    try {
      const decoded = isBase64
        ? typeof atob === "function"
          ? atob(payload)
          : Buffer.from(payload, "base64").toString("utf8")
        : decodeURIComponent(payload);
      if (DANGEROUS_SVG_RE.test(decoded)) return undefined;
    } catch {
      if (DANGEROUS_SVG_RE.test(payload)) return undefined;
    }
  }
  return trimmed;
}

function isCip30Entry(value: unknown): value is {
  name: string;
  icon?: string;
  apiVersion?: string;
  enable: () => Promise<Cip30ExtendedApi>;
  isEnabled?: () => Promise<boolean>;
} {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.enable === "function" && typeof candidate.name === "string";
}

/**
 * Extract the 28-byte payment key hash directly from a raw Shelley address hex
 * string (base types 0/2 and enterprise type 6). Returns null for script,
 * pointer, reward, Byron, or malformed hex addresses.
 */
export function extractPaymentKeyHashFromHex(rawAddressHex: string): string | null {
  const clean = rawAddressHex.trim().toLowerCase();
  if (clean.length < 58 || clean.length % 2 !== 0 || !EVEN_HEX_RE.test(clean)) {
    return null;
  }
  const header = Number.parseInt(clean.slice(0, 2), 16);
  const addressType = (header >> 4) & 0x0f;
  // Types 0 (key/key base), 2 (key/script base), and 6 (enterprise key).
  if (addressType !== 0 && addressType !== 2 && addressType !== 6) {
    return null;
  }
  const keyHash = clean.slice(2, 58);
  return HASH28_RE.test(keyHash) ? keyHash : null;
}

/**
 * Discover installed CIP-30 Cardano wallet extensions on window.cardano.
 * Isolates throwing getters and sanitizes extension names, versions, and icons.
 */
export function discoverWallets(
  cardanoNamespace?: Record<string, unknown>,
): readonly Cip30Extension[] {
  const source =
    cardanoNamespace ??
    (typeof window !== "undefined"
      ? (window as unknown as { cardano?: Record<string, unknown> }).cardano
      : undefined);

  if (!source || typeof source !== "object") return [];

  const seen = new Set<string>();
  const extensions: Cip30Extension[] = [];

  let keys: string[];
  try {
    keys = Object.keys(source);
  } catch {
    return [];
  }

  for (const key of keys) {
    try {
      const entry = source[key];
      if (!isCip30Entry(entry)) continue;
      const id = sanitizeWalletText(key, MAX_WALLET_NAME_LEN);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const safeName = sanitizeWalletText(entry.name, MAX_WALLET_NAME_LEN) || id;
      const safeIcon = sanitizeWalletIcon(entry.icon);
      const safeVersion =
        typeof entry.apiVersion === "string"
          ? sanitizeWalletText(entry.apiVersion, MAX_WALLET_VERSION_LEN) || undefined
          : undefined;
      const enableFn = entry.enable.bind(entry);
      const isEnabledFn =
        typeof entry.isEnabled === "function" ? entry.isEnabled.bind(entry) : undefined;
      extensions.push({
        id,
        name: safeName,
        icon: safeIcon,
        apiVersion: safeVersion,
        enable: () => enableFn(),
        isEnabled: isEnabledFn ? () => isEnabledFn() : undefined,
      });
    } catch {
      // Isolate throwing getters or hostile extensions so other wallets stay usable.
    }
  }

  return extensions.sort((a, b) => a.name.localeCompare(b.name));
}

export function getSavedWalletId(storage?: Pick<Storage, "getItem">): string | null {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
    const id = store?.getItem(LAST_WALLET_STORAGE_KEY);
    return id && id.trim() ? id.trim() : null;
  } catch {
    return null;
  }
}

export function saveWalletId(walletId: string, storage?: Pick<Storage, "setItem">): void {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
    store?.setItem(LAST_WALLET_STORAGE_KEY, walletId);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function clearSavedWalletId(storage?: Pick<Storage, "removeItem">): void {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
    store?.removeItem(LAST_WALLET_STORAGE_KEY);
  } catch {
    // Ignore storage restrictions.
  }
}

/** Read CIP-142 network magic when exposed by the wallet extension, or null. */
export async function readOptionalNetworkMagic(api: Cip30ExtendedApi): Promise<number | null> {
  const getter =
    api.cip142?.getNetworkMagic ?? api.experimental?.getNetworkMagic ?? api.getNetworkMagic;
  if (typeof getter !== "function") return null;
  try {
    const raw = await getter.call(
      api.cip142?.getNetworkMagic
        ? api.cip142
        : api.experimental?.getNetworkMagic
          ? api.experimental
          : api,
    );
    const num = typeof raw === "bigint" ? Number(raw) : Number(raw);
    return Number.isSafeInteger(num) && num >= 0 ? num : null;
  } catch {
    return null;
  }
}

export function evaluateNetworkMismatch(
  networkId: number,
  expectedNetwork: CardanoNetwork,
  networkMagic?: number | null,
  expectedNetworkMagic: number = EXPECTED_NETWORK_MAGIC[expectedNetwork],
): { readonly isMainnetWarning: boolean; readonly isWrongNetwork: boolean } {
  const expectsMainnet = expectedNetwork === "mainnet";
  const isMainnet = networkId === 1;
  const hasMagic = typeof networkMagic === "number" && Number.isSafeInteger(networkMagic);
  const wrongMagic = hasMagic && networkMagic !== expectedNetworkMagic;
  return {
    isMainnetWarning: !expectsMainnet && isMainnet,
    isWrongNetwork: (expectsMainnet ? !isMainnet : networkId !== 0) || wrongMagic,
  };
}

export class WalletKeyUnavailableError extends Error {}

/** Check the current account and network, plus reviewed spending inputs and
 * required payment keys when supplied. Never request collateral or signatures. */
export async function verifyWalletIdentityBeforeSign(
  api: Cip30ExtendedApi,
  expected: {
    readonly expectedNetwork: CardanoNetwork;
    readonly expectedNetworkMagic?: number;
    readonly expectedChangeAddressHex: string;
    readonly providerPlan?: ProviderPlan;
    readonly allowEmptyWallet?: boolean;
    readonly spend?: { refs: readonly string[]; paymentKeys: readonly string[] };
  },
): Promise<void> {
  const [networkId, networkMagic, changeHex] = await Promise.all([
    api.getNetworkId(),
    readOptionalNetworkMagic(api),
    api.getChangeAddress(),
  ]);
  if (evaluateNetworkMismatch(
    networkId, expected.expectedNetwork, networkMagic, expected.expectedNetworkMagic,
  ).isWrongNetwork) {
    throw new Error(
      `NETWORK_MISMATCH: wallet network changed before signature (networkId ${networkId}${networkMagic !== null ? `, magic ${networkMagic}` : ""}).`,
    );
  }
  if (changeHex.trim().toLowerCase() !== expected.expectedChangeAddressHex.trim().toLowerCase()) {
    throw Object.assign(new Error("Wallet account changed before signature."), { code: -4 });
  }
  const plan = networkId === 0 && networkMagic === null ? expected.providerPlan : undefined;
  if (!plan && !expected.spend) return;

  const { inputs, refs } = await readWalletInputs(api);
  if (expected.spend) {
    if (expected.spend.refs.some(ref => !refs.includes(ref))) {
      throw Object.assign(new Error("A wallet input is no longer available."), { code: "UTXO_NOT_FOUND" });
    }
    const primary = extractPaymentKeyHashFromHex(changeHex);
    const missing = new Set(expected.spend.paymentKeys.filter(key => key !== primary));
    const checkAddress = (hex: string) => {
      const key = extractPaymentKeyHashFromHex(hex);
      if (key) missing.delete(key);
    };
    if (missing.size) inputs.forEach(u => checkAddress(u.output().address().toBytes()));
    if (missing.size) (await api.getUsedAddresses?.())?.forEach(checkAddress);
    if (missing.size) (await api.getUnusedAddresses?.())?.forEach(checkAddress);
    if (missing.size) {
      throw new WalletKeyUnavailableError("Your wallet no longer reports a required payment key. Reconnect and review again.");
    }
  }
  const corroboration = plan ? await corroborateWalletUtxosOnProvider(plan, refs) : "verified";
  if (corroboration === "verified" || (corroboration === "skipped-empty" && expected.allowEmptyWallet)) {
    const latest = await readWalletChangeSnapshot(api);
    if (evaluateNetworkMismatch(
      latest.networkId, expected.expectedNetwork, latest.networkMagic, expected.expectedNetworkMagic,
    ).isWrongNetwork) {
      throw new Error("NETWORK_MISMATCH: wallet network changed before signature.");
    }
    if (
      latest.rawChangeAddressHex.trim().toLowerCase() !==
      expected.expectedChangeAddressHex.trim().toLowerCase()
    ) {
      throw Object.assign(new Error("Wallet account changed before signature."), { code: -4 });
    }
    return;
  }
  if (corroboration === "mismatch") {
    throw new Error("NETWORK_MISMATCH: wallet outputs are missing on the active network.");
  }
  if (corroboration === "skipped-empty") {
    throw new Error("INSUFFICIENT_FUNDS: the wallet has no spending outputs.");
  }
  throw Object.assign(new Error("The active provider could not verify the wallet's network."), {
    code: "NETWORK_UNVERIFIED",
  });
}

async function safeReadHexList(fn?: () => Promise<string[] | null | undefined>): Promise<string[]> {
  if (typeof fn !== "function") return [];
  try {
    const result = await fn();
    if (!Array.isArray(result)) return [];
    return result.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  } catch {
    return [];
  }
}

/**
 * Connect to a CIP-30 wallet, decode all wallet addresses, payment key hashes,
 * UTxOs, and collateral outpoints by lazy-loading MeshJS. Supports 0-ADA /
 * 0-UTxO wallets in pure-cosigner mode and corroborates testnet UTxOs against
 * the active provider when CIP-142 networkMagic is unavailable.
 */
export async function connectCip30Wallet(params: {
  readonly extension: Cip30Extension;
  readonly expectedNetwork: CardanoNetwork;
  readonly providerPlan?: ProviderPlan;
  readonly fetchImpl?: typeof fetch;
}): Promise<ConnectedWalletSession> {
  const { extension, expectedNetwork } = params;
  const api = await extension.enable();
  const collateralFn =
    typeof api.getCollateral === "function"
      ? () => api.getCollateral!()
      : typeof api.experimental?.getCollateral === "function"
        ? () => api.experimental!.getCollateral!()
        : undefined;

  const [networkId, rawChangeAddressHex, networkMagic, usedHex, unusedHex, rawUtxosHex, rawCollateralHex] =
    await Promise.all([
      api.getNetworkId(),
      api.getChangeAddress(),
      readOptionalNetworkMagic(api),
      safeReadHexList(api.getUsedAddresses ? () => api.getUsedAddresses!() : undefined),
      safeReadHexList(api.getUnusedAddresses ? () => api.getUnusedAddresses!() : undefined),
      safeReadHexList(() => api.getUtxos()),
      safeReadHexList(collateralFn),
    ]);

  const isDevnet = params.providerPlan?.kind === "devnet";
  const expectedNetworkMagic = params.providerPlan?.kind === "devnet" && networkMagic !== null && networkId === 0
    ? await fetchDevnetMagic(params.providerPlan, params.fetchImpl)
    : undefined;
  let { isMainnetWarning, isWrongNetwork } = evaluateNetworkMismatch(
    networkId,
    expectedNetwork,
    networkMagic,
    expectedNetworkMagic,
  );

  // Lazy-load Mesh only when a wallet actually connects.
  const { TxBuilder, core, deserializeAddress } = await loadMeshCore();
  const readerNetwork: CardanoNetwork = networkId === 1 ? "mainnet" : expectedNetwork;

  const addressSet = new Set<string>();
  const keyHashSet = new Set<string>();
  const addressKeyMap = new Map<string, string>();

  const collectAddressFromHex = (hex: string): string | null => {
    const extracted = extractPaymentKeyHashFromHex(hex);
    if (extracted) keyHashSet.add(extracted);
    try {
      const bech32 = core.Address.fromBytes(core.HexBlob(hex)).toBech32();
      if (bech32) {
        addressSet.add(bech32);
        let addrHash = extracted;
        try {
          const deserialized = deserializeAddress(bech32);
          if (deserialized.pubKeyHash && HASH28_RE.test(deserialized.pubKeyHash)) {
            addrHash = deserialized.pubKeyHash.toLowerCase();
            keyHashSet.add(addrHash);
          }
        } catch {
          // Ignore non-standard addresses.
        }
        if (addrHash) addressKeyMap.set(bech32, addrHash);
        return bech32;
      }
    } catch {
      // Keep extracted keyHash if hex decoding failed.
    }
    return null;
  };

  let address = collectAddressFromHex(rawChangeAddressHex) ?? rawChangeAddressHex;
  let paymentKeyHash = extractPaymentKeyHashFromHex(rawChangeAddressHex);
  if (address !== rawChangeAddressHex) {
    try {
      const deserialized = deserializeAddress(address);
      if (deserialized.pubKeyHash && HASH28_RE.test(deserialized.pubKeyHash)) {
        paymentKeyHash = deserialized.pubKeyHash.toLowerCase();
        keyHashSet.add(paymentKeyHash);
      }
    } catch {
      // Keep hex-extracted paymentKeyHash fallback.
    }
  }

  for (const hex of usedHex) collectAddressFromHex(hex);
  for (const hex of unusedHex) collectAddressFromHex(hex);

  const decodeUtxoOutpoints = (cborList: readonly string[]): string[] => {
    const outpoints: string[] = [];
    const seen = new Set<string>();
    for (const hex of cborList) {
      try {
        const parsed = core.Serialization.TransactionUnspentOutput.fromCbor(core.HexBlob(hex));
        const txHash = parsed.input().transactionId().toString().toLowerCase();
        const index = Number(parsed.input().index());
        const ref = `${txHash}#${index}`;
        if (!seen.has(ref)) {
          seen.add(ref);
          outpoints.push(ref);
        }
        try {
          const bech32 = parsed.output().address().toBech32();
          if (bech32) {
            addressSet.add(bech32);
            const deserialized = deserializeAddress(bech32);
            if (deserialized.pubKeyHash && HASH28_RE.test(deserialized.pubKeyHash)) {
              keyHashSet.add(deserialized.pubKeyHash.toLowerCase());
            }
          }
        } catch {
          // Ignore address extraction failure on unusual UTxO outputs.
        }
      } catch {
        // Ignore unparseable CBOR entry here; balanceReadError handles full UTxO decoding issues.
      }
    }
    return outpoints;
  };

  const utxoOutpoints = decodeUtxoOutpoints(rawUtxosHex);
  const collateralOutpoints = decodeUtxoOutpoints(rawCollateralHex);

  let balanceLovelace = 0n;
  let utxoCount = 0;
  let balanceReadError: string | undefined;

  try {
    const builder = new TxBuilder({ network: readerNetwork });
    const payer = await builder.readPayer(api);
    if (payer.changeAddress) {
      address = payer.changeAddress;
      addressSet.add(payer.changeAddress);
      const deserialized = deserializeAddress(payer.changeAddress);
      if (deserialized.pubKeyHash && HASH28_RE.test(deserialized.pubKeyHash)) {
        paymentKeyHash = deserialized.pubKeyHash.toLowerCase();
        keyHashSet.add(paymentKeyHash);
      }
    }
    utxoCount = payer.utxos.length;
    for (const utxo of payer.utxos) {
      const lovelace = utxo.value.lovelace;
      if (typeof lovelace === "bigint") {
        balanceLovelace += lovelace;
      }
    }
  } catch {
    if (rawUtxosHex.length > 0) {
      // Wallet reported UTxOs, yet decoding failed -> surface unreadable balance instead of 0.
      balanceReadError = "Could not read wallet UTxOs or balance from extension.";
    }
  }

  let networkCorroboration: "cip142" | WalletCorroborationResult | undefined;
  let networkWarningDetail: string | undefined;

  if (networkMagic !== null) {
    networkCorroboration = "cip142";
    if (isWrongNetwork && !isMainnetWarning) {
      const magicLabel =
        networkMagic === 2
          ? "Preview (magic 2)"
          : networkMagic === 1
            ? "Preprod (magic 1)"
            : `magic ${networkMagic}`;
      const target = isDevnet ? `the local devnet (magic ${expectedNetworkMagic})` : `Cardano ${expectedNetwork}`;
      networkWarningDetail = `Wallet reports ${magicLabel}, but this app expects ${target}.`;
    }
  } else if (
    !isWrongNetwork &&
    networkId === 0 &&
    expectedNetwork !== "mainnet" &&
    params.providerPlan
  ) {
    if (utxoOutpoints.length === 0) {
      networkCorroboration = "skipped-empty";
    } else {
      networkCorroboration = await corroborateWalletUtxosOnProvider(
        params.providerPlan,
        utxoOutpoints,
        params.fetchImpl,
      );
      if (networkCorroboration === "mismatch") {
        isWrongNetwork = true;
        networkWarningDetail = `Your wallet holds ${utxoOutpoints.length} local UTxO(s), but none exist on the active Cardano ${expectedNetwork} provider. Your wallet may be set to Preview or another testnet.`;
      } else if (networkCorroboration === "unverified") {
        isWrongNetwork = true;
        networkWarningDetail = "The provider could not verify your wallet’s network. Refresh the wallet or choose another provider before signing.";
      }
    }
  }

  const isPureCosigner = !balanceReadError && utxoCount === 0 && balanceLovelace === 0n;
  let distinctPaymentAddress: string | undefined;
  if (paymentKeyHash) {
    for (const [candidateAddr, candidateHash] of addressKeyMap.entries()) {
      if (candidateHash !== paymentKeyHash) {
        distinctPaymentAddress = candidateAddr;
        break;
      }
    }
  }

  return {
    walletId: extension.id,
    walletName: extension.name,
    walletIcon: extension.icon,
    networkId,
    networkMagic,
    ...(networkCorroboration ? { networkCorroboration } : {}),
    ...(networkWarningDetail ? { networkWarningDetail } : {}),
    expectedNetwork,
    isMainnetWarning,
    isWrongNetwork,
    address,
    rawChangeAddressHex,
    paymentKeyHash,
    addresses: Array.from(addressSet),
    ...(distinctPaymentAddress ? { distinctPaymentAddress } : {}),
    paymentKeyHashes: Array.from(keyHashSet),
    utxoOutpoints,
    collateralOutpoints,
    balanceLovelace,
    utxoCount,
    ...(balanceReadError ? { balanceReadError } : {}),
    isPureCosigner,
    api,
  };
}

/**
 * Request a partial CIP-30 witness set (`api.signTx(txHex, true)`).
 * Works for 0-ADA / 0-UTxO approver wallets that hold only a required-signer key.
 * Throws human-readable errors mapped through `mapChainError`.
 */
export async function signPartialTx(
  api: Pick<Cip30WalletApi, "signTx">,
  unsignedTxHex: string,
): Promise<string> {
  const cleanTx = unsignedTxHex.trim();
  if (!cleanTx || cleanTx.length % 2 !== 0 || !EVEN_HEX_RE.test(cleanTx)) {
    throw new Error("Transaction CBOR hex is empty or malformed.");
  }

  let witnessHex: string;
  try {
    witnessHex = await api.signTx(cleanTx, true);
  } catch (err) {
    const mapped = mapChainError(err);
    const wrapped = new Error(`${mapped.title}: ${mapped.message}`, { cause: err });
    (wrapped as Error & { mapped?: typeof mapped }).mapped = mapped;
    throw wrapped;
  }

  const normalized = typeof witnessHex === "string" ? witnessHex.trim().toLowerCase() : "";
  if (!normalized || normalized.length % 2 !== 0 || !EVEN_HEX_RE.test(normalized)) {
    throw new Error(
      "Wallet returned an empty or malformed witness set. Confirm this wallet holds one of the required approver keys.",
    );
  }
  return normalized;
}

/**
 * Poll silent CIP-30 getters to detect account or network changes without prompting the user.
 */
export async function readWalletChangeSnapshot(
  api: Cip30ExtendedApi,
): Promise<WalletChangeSnapshot> {
  const [networkId, rawChangeAddressHex, networkMagic] = await Promise.all([
    api.getNetworkId(),
    api.getChangeAddress(),
    readOptionalNetworkMagic(api),
  ]);
  return {
    networkId,
    ...(networkMagic !== null ? { networkMagic } : {}),
    rawChangeAddressHex,
  };
}

/**
 * Locally parse and verify an unsigned simple-transfer CBOR transaction before
 * requesting a wallet signature (anti-blind-signing).
 */
export async function verifySimpleTxBeforeSign(
  unsignedCborHex: string,
  expected: {
    readonly expectedNetwork: CardanoNetwork;
    readonly recipientAddress: string;
    readonly changeAddress: string;
    readonly lovelace: bigint;
    readonly maxFeeLovelace?: bigint;
  },
): Promise<{ readonly txHash: string; readonly feeLovelace: bigint; readonly bodyCborHex: string }> {
  const { core } = await loadMeshCore();
  const tx = core.Serialization.Transaction.fromCbor(core.HexBlob(unsignedCborHex));
  const body = tx.body();

  const expectedNetId = expected.expectedNetwork === "mainnet" ? 1 : 0;
  const maxFee = expected.maxFeeLovelace ?? MAX_SIMPLE_TX_FEE_LOVELACE;
  const fee = body.fee();
  if (fee <= 0n || fee > maxFee) {
    throw new Error(`Pre-sign check failed: unexpected transaction fee ${fee} lovelace.`);
  }
  if (
    body.mint() ||
    body.certs() ||
    body.withdrawals() ||
    body.votingProcedures() ||
    body.proposalProcedures() ||
    body.donation() ||
    body.scriptDataHash()
  ) {
    throw new Error(
      "Pre-sign check failed: simple transfer must not include minting, certificates, withdrawals, governance actions, or scripts.",
    );
  }

  const isSelfTransfer = expected.recipientAddress === expected.changeAddress;
  let recipientTotal = 0n;
  for (const out of body.outputs()) {
    const outAddr = out.address();
    if (outAddr.getNetworkId() !== expectedNetId) {
      throw new Error(
        "Pre-sign check failed: output address network does not match target network.",
      );
    }
    if (out.scriptRef()) {
      throw new Error("Pre-sign check failed: unexpected reference script in simple transfer output.");
    }
    const bech32 = outAddr.toBech32();
    if (bech32 !== expected.recipientAddress && bech32 !== expected.changeAddress) {
      throw new Error(
        "Pre-sign check failed: transaction pays an unexpected third-party address.",
      );
    }
    if (bech32 === expected.recipientAddress) {
      if (!isSelfTransfer) {
        const multiasset = out.amount().multiasset();
        if (multiasset && multiasset.size > 0) {
          throw new Error(
            "Pre-sign check failed: simple transfer recipient output must not include native assets.",
          );
        }
      }
      recipientTotal += out.amount().coin();
    }
  }

  if (isSelfTransfer) {
    if (recipientTotal < expected.lovelace) {
      throw new Error(
        `Pre-sign check failed: self-transfer returns ${recipientTotal} lovelace, expected at least ${expected.lovelace}.`,
      );
    }
  } else if (recipientTotal !== expected.lovelace) {
    throw new Error(
      `Pre-sign check failed: recipient receives ${recipientTotal} lovelace, expected exact ${expected.lovelace}.`,
    );
  }

  return {
    txHash: tx.getId(),
    feeLovelace: fee,
    bodyCborHex: body.toCbor(),
  };
}

/**
 * Verify that a wallet-signed transaction carries at least one witness and
 * preserves the exact unsigned transaction body bit-for-bit.
 */
export async function verifySignedTxMatchesUnsigned(
  unsignedCborHex: string,
  signedCborHex: string | undefined,
): Promise<string> {
  if (!signedCborHex || signedCborHex.trim().length === 0 || signedCborHex === unsignedCborHex) {
    throw new Error("Wallet did not return a signed transaction.");
  }
  const { core } = await loadMeshCore();
  const unsignedTx = core.Serialization.Transaction.fromCbor(core.HexBlob(unsignedCborHex));
  const signedTx = core.Serialization.Transaction.fromCbor(core.HexBlob(signedCborHex));
  if (
    signedTx.body().toCbor() !== unsignedTx.body().toCbor() ||
    signedTx.getId() !== unsignedTx.getId()
  ) {
    throw new Error("Signed transaction body does not match the locally verified unsigned body.");
  }
  const vkeys = signedTx.witnessSet().vkeys()?.values().length ?? 0;
  const bootstraps = signedTx.witnessSet().bootstraps()?.values().length ?? 0;
  if (vkeys + bootstraps < 1) {
    throw new Error("Signed transaction carries no signature witnesses.");
  }
  return signedCborHex;
}

/**
 * Lazy-load @meshsdk/core in the browser to read chain parameters, build a
 * simple lovelace transaction, locally verify its CBOR body, and request a
 * CIP-30 wallet signature (without submitting unless the caller chooses to submit).
 */
export async function buildAndSignSimpleTx(params: {
  readonly api: Cip30ExtendedApi;
  readonly expectedNetwork: CardanoNetwork;
  readonly providerPlan: ProviderPlan;
  /** Optional explicit recipient; when omitted, sends a self-transfer to the fresh payer change address. */
  readonly recipientAddress?: string;
  readonly lovelace: bigint;
}): Promise<SimpleTxSignResult> {
  if (params.lovelace <= 0n) {
    throw new Error("Transfer amount must be positive.");
  }
  const [networkId, networkMagic, initialChangeHex] = await Promise.all([
    params.api.getNetworkId(),
    readOptionalNetworkMagic(params.api),
    params.api.getChangeAddress(),
  ]);
  const { isWrongNetwork } = evaluateNetworkMismatch(
    networkId,
    params.expectedNetwork,
    networkMagic,
  );
  if (isWrongNetwork) {
    throw new Error(
      `NETWORK_MISMATCH: wallet is on networkId ${networkId}${networkMagic !== null ? ` (magic ${networkMagic})` : ""}, expected ${params.expectedNetwork}.`,
    );
  }

  const [{ TxBuilder, output }, provider] = await Promise.all([
    loadMeshCore(),
    createMeshProvider(params.providerPlan),
  ]);

  const builder = new TxBuilder({
    network: params.expectedNetwork,
    provider,
  });

  const payer = await builder.readPayer(params.api);
  const recipientAddress = params.recipientAddress ?? payer.changeAddress;
  const built = await builder.build(
    [
      output({
        address: recipientAddress,
        value: { lovelace: params.lovelace },
      }),
    ],
    { payer: params.api },
  );

  // Verify the built unsigned CBOR locally BEFORE prompting the wallet to sign.
  const verified = await verifySimpleTxBeforeSign(built.tx, {
    expectedNetwork: params.expectedNetwork,
    recipientAddress,
    changeAddress: payer.changeAddress,
    lovelace: params.lovelace,
  });

  // Re-verify wallet network & account immediately before signTx (anti-TOCTOU).
  await verifyWalletIdentityBeforeSign(params.api, {
    expectedNetwork: params.expectedNetwork,
    expectedChangeAddressHex: initialChangeHex,
  });

  await built.sign({ partial: false });
  const signedCborHex = await verifySignedTxMatchesUnsigned(built.tx, built.signedTx);

  return {
    txHash: verified.txHash,
    feeLovelace: verified.feeLovelace,
    signedCborHex,
  };
}
