import type { Cip30WalletApi } from "@meshsdk/core";

import type { CardanoNetwork, ProviderPlan } from "../chain/config";
import { createMeshProvider } from "../chain/provider";
import { loadMeshCore } from "../lib/offchain";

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
  readonly balanceLovelace: bigint;
  readonly utxoCount: number;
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
 * Connect to a CIP-30 wallet, decode its bech32 address and lovelace balance
 * by lazy-loading MeshJS, and flag Mainnet vs Preprod mismatches clearly.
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
  const { TxBuilder } = await loadMeshCore();
  const readerNetwork: CardanoNetwork = networkId === 1 ? "mainnet" : expectedNetwork;

  let address = rawChangeAddressHex;
  let balanceLovelace = 0n;
  let utxoCount = 0;

  try {
    const builder = new TxBuilder({ network: readerNetwork });
    const payer = await builder.readPayer(api);
    address = payer.changeAddress;
    utxoCount = payer.utxos.length;
    for (const utxo of payer.utxos) {
      const lovelace = utxo.value.lovelace;
      if (typeof lovelace === "bigint") {
        balanceLovelace += lovelace;
      }
    }
  } catch {
    // If the wallet returns an unusual UTxO shape or empty payload on a mismatched network,
    // keep the session open so the wrong-network warning and disconnect action stay visible.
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
    balanceLovelace,
    utxoCount,
    api,
  };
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
