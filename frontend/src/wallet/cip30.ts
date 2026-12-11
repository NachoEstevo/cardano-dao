import type { Cip30WalletApi } from "@meshsdk/core";

import type { CardanoNetwork, ProviderPlan } from "../chain/config";
import { createMeshProvider } from "../chain/provider";
import { loadMeshCore } from "../lib/offchain";
import { mapChainError } from "./errors";

export interface Cip30Extension {
  readonly id: string;
  readonly name: string;
  readonly icon?: string;
  readonly apiVersion?: string;
  enable(): Promise<Cip30WalletApi & { getBalance?(): Promise<string> }>;
  isEnabled?(): Promise<boolean>;
}

export interface ConnectedWalletSession {
  readonly walletId: string;
  readonly walletName: string;
  readonly walletIcon?: string;
  readonly networkId: number;
  readonly expectedNetwork: CardanoNetwork;
  readonly isMainnetWarning: boolean;
  readonly isWrongNetwork: boolean;
  readonly address: string;
  readonly rawChangeAddressHex: string;
  /** 28-byte lowercase hex payment key hash, or null if address is script/pointer/unparseable. */
  readonly paymentKeyHash: string | null;
  readonly balanceLovelace: bigint;
  readonly utxoCount: number;
  /** True when the wallet has 0 UTxOs / 0 lovelace and can still act as a pure cosigner. */
  readonly isPureCosigner: boolean;
  readonly api: Cip30WalletApi & { getBalance?(): Promise<string> };
}

export interface WalletChangeSnapshot {
  readonly networkId: number;
  readonly rawChangeAddressHex: string;
}

export interface SimpleTxSignResult {
  readonly txHash: string;
  readonly feeLovelace: bigint;
  readonly signedCborHex: string;
}

export const LAST_WALLET_STORAGE_KEY = "cardao.build.lastWalletId";

const EVEN_HEX_RE = /^[0-9a-f]+$/i;
const HASH28_RE = /^[0-9a-f]{56}$/i;

function isCip30Entry(value: unknown): value is {
  name: string;
  icon?: string;
  apiVersion?: string;
  enable: () => Promise<Cip30WalletApi & { getBalance?(): Promise<string> }>;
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

  for (const [key, entry] of Object.entries(source)) {
    if (!isCip30Entry(entry)) continue;
    const id = key.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    extensions.push({
      id,
      name: entry.name.trim() || id,
      icon: typeof entry.icon === "string" ? entry.icon : undefined,
      apiVersion: typeof entry.apiVersion === "string" ? entry.apiVersion : undefined,
      enable: () => entry.enable(),
      isEnabled: typeof entry.isEnabled === "function" ? () => entry.isEnabled!() : undefined,
    });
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

export function evaluateNetworkMismatch(
  networkId: number,
  expectedNetwork: CardanoNetwork,
): { readonly isMainnetWarning: boolean; readonly isWrongNetwork: boolean } {
  const expectsMainnet = expectedNetwork === "mainnet";
  const isMainnet = networkId === 1;
  return {
    isMainnetWarning: !expectsMainnet && isMainnet,
    isWrongNetwork: expectsMainnet ? !isMainnet : networkId !== 0,
  };
}

/**
 * Connect to a CIP-30 wallet, decode its bech32 address, paymentKeyHash, and
 * lovelace balance by lazy-loading MeshJS. Supports 0-ADA / 0-UTxO wallets in
 * pure-cosigner mode without rejecting connection.
 */
export async function connectCip30Wallet(params: {
  readonly extension: Cip30Extension;
  readonly expectedNetwork: CardanoNetwork;
}): Promise<ConnectedWalletSession> {
  const { extension, expectedNetwork } = params;
  const api = await extension.enable();
  const [networkId, rawChangeAddressHex] = await Promise.all([
    api.getNetworkId(),
    api.getChangeAddress(),
  ]);

  const { isMainnetWarning, isWrongNetwork } = evaluateNetworkMismatch(networkId, expectedNetwork);

  // Lazy-load Mesh only when a wallet actually connects.
  const { TxBuilder, core, deserializeAddress } = await loadMeshCore();
  const readerNetwork: CardanoNetwork = networkId === 1 ? "mainnet" : expectedNetwork;

  let address = rawChangeAddressHex;
  let paymentKeyHash = extractPaymentKeyHashFromHex(rawChangeAddressHex);
  let balanceLovelace = 0n;
  let utxoCount = 0;

  // Always decode raw hex change address to bech32 first so 0-UTxO pure-cosigner
  // wallets still get a valid bech32 address and verified paymentKeyHash.
  try {
    const decodedBech32 = core.Address.fromBytes(core.HexBlob(rawChangeAddressHex)).toBech32();
    if (decodedBech32) {
      address = decodedBech32;
      const deserialized = deserializeAddress(decodedBech32);
      if (deserialized.pubKeyHash && HASH28_RE.test(deserialized.pubKeyHash)) {
        paymentKeyHash = deserialized.pubKeyHash.toLowerCase();
      }
    }
  } catch {
    // Keep raw address and hex-extracted paymentKeyHash fallback.
  }

  try {
    const builder = new TxBuilder({ network: readerNetwork });
    const payer = await builder.readPayer(api);
    if (payer.changeAddress) {
      address = payer.changeAddress;
      const deserialized = deserializeAddress(payer.changeAddress);
      if (deserialized.pubKeyHash && HASH28_RE.test(deserialized.pubKeyHash)) {
        paymentKeyHash = deserialized.pubKeyHash.toLowerCase();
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
    // A 0-UTxO wallet or mismatched network may throw during UTxO decoding.
    // Keep the session open in pure-cosigner mode so the approver can still sign.
  }

  return {
    walletId: extension.id,
    walletName: extension.name,
    walletIcon: extension.icon,
    networkId,
    expectedNetwork,
    isMainnetWarning,
    isWrongNetwork,
    address,
    rawChangeAddressHex,
    paymentKeyHash,
    balanceLovelace,
    utxoCount,
    isPureCosigner: utxoCount === 0 && balanceLovelace === 0n,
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
  api: Cip30WalletApi,
): Promise<WalletChangeSnapshot> {
  const [networkId, rawChangeAddressHex] = await Promise.all([
    api.getNetworkId(),
    api.getChangeAddress(),
  ]);
  return { networkId, rawChangeAddressHex };
}

/**
 * Lazy-load @meshsdk/core in the browser to read chain parameters, build a
 * simple lovelace transaction, and request a CIP-30 wallet signature (without
 * submitting unless the caller chooses to submit).
 */
export async function buildAndSignSimpleTx(params: {
  readonly api: Cip30WalletApi;
  readonly expectedNetwork: CardanoNetwork;
  readonly providerPlan: ProviderPlan;
  readonly recipientAddress: string;
  readonly lovelace: bigint;
}): Promise<SimpleTxSignResult> {
  const networkId = await params.api.getNetworkId();
  const { isWrongNetwork } = evaluateNetworkMismatch(networkId, params.expectedNetwork);
  if (isWrongNetwork) {
    throw new Error(
      `NETWORK_MISMATCH: wallet is on networkId ${networkId}, expected ${params.expectedNetwork}.`,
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

  const built = await builder.build(
    [
      output({
        address: params.recipientAddress,
        value: { lovelace: params.lovelace },
      }),
    ],
    { payer: params.api },
  );

  await built.sign({ partial: false });

  return {
    txHash: built.txHash,
    feeLovelace: built.fee,
    signedCborHex: built.signedTx ?? built.tx,
  };
}
