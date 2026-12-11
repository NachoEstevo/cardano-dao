import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  BlockfrostProvider,
  customNetwork,
  MeshWallet,
  type NetworkInput,
  YaciProvider,
} from "@meshsdk/core";
import { DEFAULT_PROPOSE_TTL_MS } from "@contracts-library/meshjs";

import { getDeployment, type NetworkDeployment } from "./deployments.js";
import {
  chainTime,
  PROPOSE_TTL_MS,
  ProtocolSettings,
  type SettingsDeployment,
} from "./settings.js";

// Node-only helpers: reading configuration from the environment, persisting the
// Settings deployment, and wiring up a provider + wallet. Importing this in a
// browser bundle would pull in `node:fs` (via dotenv); frontends import the
// package root ("." -> ./blueprint + ./campaign + ./settings).

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

// Demeter's Blockfrost-compatible API, authenticated by the key in the hostname.
const demeterUrl = (network: Network, apiKey: string) =>
  `https://${apiKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;

// How this project reaches the chain. The choice is driven entirely by the
// shared ../.env connection seam:
//
//   - INDEXER_URL set -> a local devnet is up (e.g. Yaci DevKit). Use a
//     YaciProvider against its Blockfrost-compatible API; no API key is needed,
//     and the devnet faucet (YACI_ADMIN_URL) can fund wallets.
//   - INDEXER_URL absent -> Demeter's Blockfrost-compatible API, which needs
//     DEMETER_API_KEY.
export type ChainProvider = BlockfrostProvider | YaciProvider;

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; url: string };

export type ReadOnlyEnv = {
  network: Network;
  networkId: 0 | 1;
  provider: ProviderConfig;
};

export type ReadOnlyEnvResult =
  | { ok: true; env: ReadOnlyEnv }
  | { ok: false; missing: string[] };

export type OffChainEnv = ReadOnlyEnv & {
  mnemonic: string[];
};

export type EnvResult =
  | { ok: true; env: OffChainEnv }
  | { ok: false; missing: string[] };

const DEMETER_HOST_SECRET_RE =
  /(https?:\/\/)?([^\s/:@]+)(\.cardano-(?:preview|preprod|mainnet)\.blockfrost-m1\.demeter\.run)/gi;

/** Redact Demeter API keys embedded in URLs or bare hostnames before printing logs or errors. */
export function redactSecrets(text: string): string {
  return text.replace(
    DEMETER_HOST_SECRET_RE,
    (_match, proto: string | undefined, _key: string, host: string) =>
      `${proto ?? ""}<REDACTED>${host}`,
  );
}

function loadEnvFiles(envFiles: readonly string[]): void {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }
}

/**
 * Load read-only chain configuration from the environment. Does not require
 * `MNEMONIC`, so read-only commands (`status`, `campaigns`, `campaign`) work
 * without a wallet seed phrase.
 */
export function loadReadOnlyEnv(
  envFiles = ["../.env.local", "../.env", ".env.local", ".env"],
): ReadOnlyEnvResult {
  loadEnvFiles(envFiles);

  const network = (process.env.CARDANO_NETWORK ?? "preview") as Network;
  const indexerUrl = (process.env.INDEXER_URL ?? "").trim();

  const missing: string[] = [];
  if (!(network in NETWORK_IDS)) {
    missing.push("CARDANO_NETWORK (one of preview|preprod|mainnet)");
  }

  let provider: ProviderConfig;
  if (indexerUrl) {
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    provider = { kind: "yaci", url: indexerUrl, adminUrl: adminUrl || undefined };
  } else {
    const apiKey = (process.env.DEMETER_API_KEY ?? "").trim();
    if (!apiKey) missing.push("DEMETER_API_KEY (or start a local devnet: INDEXER_URL)");
    provider = {
      kind: "blockfrost",
      url: demeterUrl(network in NETWORK_IDS ? network : "preview", apiKey),
    };
  }

  if (missing.length > 0) return { ok: false, missing };

  return {
    ok: true,
    env: {
      network,
      networkId: NETWORK_IDS[network],
      provider,
    },
  };
}

/**
 * Load full signing configuration from the environment, requiring `MNEMONIC`
 * in addition to network and provider settings.
 */
export function loadEnv(
  envFiles = ["../.env.local", "../.env", ".env.local", ".env"],
): EnvResult {
  const base = loadReadOnlyEnv(envFiles);
  const mnemonicRaw = (process.env.MNEMONIC ?? "").trim();
  const missing = base.ok ? [] : [...base.missing];
  if (!mnemonicRaw) missing.push("MNEMONIC");
  if (missing.length > 0 || !base.ok) return { ok: false, missing };

  return {
    ok: true,
    env: {
      ...base.env,
      mnemonic: mnemonicRaw.split(/\s+/),
    },
  };
}

/** Construct the chain provider described by the resolved environment. */
export function createProvider(config: ProviderConfig): ChainProvider {
  if (config.kind === "yaci") {
    return config.adminUrl
      ? new YaciProvider(config.url, config.adminUrl)
      : new YaciProvider(config.url);
  }
  return new BlockfrostProvider(config.url);
}

/**
 * The network to build for. A public network is known by name. A local devnet
 * is described as a `customNetwork` with its own slot clock derived from the
 * indexer's `/genesis` (or 1 s slots) and the latest block.
 */
export async function resolveNetwork(
  env: ReadOnlyEnv,
  provider: ChainProvider,
): Promise<NetworkInput> {
  if (env.provider.kind !== "yaci") return env.network;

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
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

/**
 * Where the Settings deployment is persisted locally. It names public chain
 * data (a seed UTxO and a key hash) and is per network; a reset devnet needs a
 * fresh `settings-init`.
 */
export const DEPLOYMENT_FILE = "settings.json";

export function loadDeployment(path = DEPLOYMENT_FILE): SettingsDeployment | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf-8")) as SettingsDeployment;
}

export function saveDeployment(
  deployment: SettingsDeployment,
  path = DEPLOYMENT_FILE,
): void {
  writeFileSync(path, `${JSON.stringify(deployment, null, 2)}\n`);
}

export type ResolvedDeployment = {
  deployment: SettingsDeployment;
  source: "file" | "registry";
  registry: NetworkDeployment | null;
};

/**
 * Resolve the active Settings deployment for `env`:
 * - Local devnet (`yaci`): reads local `settings.json` only.
 * - Public network (`blockfrost`): prefers the versioned `DEPLOYMENTS` entry
 *   when recorded, falling back to local `settings.json`.
 */
export function resolveSettingsDeployment(
  env: ReadOnlyEnv,
  path = DEPLOYMENT_FILE,
): ResolvedDeployment | null {
  if (env.provider.kind === "yaci") {
    const file = loadDeployment(path);
    return file === null ? null : { deployment: file, source: "file", registry: null };
  }
  const registry = getDeployment(env.network);
  if (registry !== null) {
    return { deployment: registry.settings, source: "registry", registry };
  }
  const file = loadDeployment(path);
  return file === null ? null : { deployment: file, source: "file", registry: null };
}

/**
 * Wire up a provider (Yaci devnet or Demeter, per the environment) and a
 * mnemonic-backed MeshWallet. The wallet is initialized and ready to use.
 */
export async function createWalletFromEnv(env: OffChainEnv): Promise<{
  wallet: MeshWallet;
  provider: ChainProvider;
}> {
  // The wallet and contracts share one provider object so MeshWallet's 10 s
  // UTxO cache is cleared on submit.
  const provider = createProvider(env.provider);
  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.mnemonic },
  });
  await wallet.init();
  return { wallet, provider };
}

/**
 * Wire up the provider, wallet, and Settings instance in `deployment`.
 */
export async function createSettingsFromEnv(options: {
  env: OffChainEnv;
  deployment: SettingsDeployment;
}): Promise<{
  settings: ProtocolSettings;
  wallet: MeshWallet;
  provider: ChainProvider;
}> {
  const { env, deployment } = options;
  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);
  const settings = new ProtocolSettings({ provider, wallet, network, deployment });
  return { settings, wallet, provider };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Wait until a submitted tx is on chain (its outputs are queryable). With
 * `address`, also wait until that address lists the tx's outputs so a lagging
 * address index does not hand the next command a stale wallet.
 */
export async function waitForTx(
  provider: ChainProvider,
  txHash: string,
  address?: string,
  timeoutMs = 180_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (
        (await provider.fetchUTxOs(txHash)).length > 0 &&
        (address === undefined ||
          (await provider.fetchAddressUTxOs(address)).some((u) => u.input.txHash === txHash))
      )
        return;
    } catch {
      // not indexed yet
    }
    await wait(2000);
  }
  throw new Error(`tx ${txHash} was not confirmed in time`);
}

/**
 * Wait until the chain's latest block reaches `time` (POSIX ms), so a validity
 * range starting there is accepted.
 */
export async function waitUntil(
  provider: ChainProvider,
  time: number,
  timeoutMs = 600_000,
): Promise<void> {
  const ms = time - Date.now();
  if (ms > 0) await wait(ms);
  const deadline = Date.now() + timeoutMs;
  while ((await chainTime(provider)) < time) {
    if (Date.now() > deadline) throw new Error("the chain did not advance in time");
    await wait(2000);
  }
}

/**
 * How long a Settings proposal stays valid. A local Yaci devnet produces a
 * block every second or two, so the library's 30 s default is enough there;
 * public networks use PROPOSE_TTL_MS (3 minutes).
 */
export function proposeTtlMs(provider: ChainProvider): number {
  return provider instanceof YaciProvider ? DEFAULT_PROPOSE_TTL_MS : PROPOSE_TTL_MS;
}

/**
 * On a local Yaci devnet, fund an address from the built-in faucet so a fresh
 * wallet has something to spend. No-op on Demeter. `ada` is in ADA, not lovelace.
 */
export async function topupOnDevnet(
  provider: ChainProvider,
  address: string,
  ada: string,
): Promise<boolean> {
  if (provider instanceof YaciProvider) {
    await provider.addressTopup(address, ada);
    return true;
  }
  return false;
}
