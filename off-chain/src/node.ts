import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";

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
  type DeploymentNetwork,
  PROPOSE_TTL_MS,
  ProtocolSettings,
  type SettingsDeployment,
  validateSettingsDeployment,
} from "./settings.js";

// Node-only helpers: reading configuration from the environment, persisting the
// Settings deployment, and wiring up a provider + wallet. Importing this in a
// browser bundle would pull in `node:fs` (via dotenv); frontends import the
// package root ("." -> ./blueprint + ./campaign + ./settings).

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

// Single DNS label (no dots, slashes, @, #, ?, whitespace, or control chars).
const DEMETER_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;
const BLOCKFROST_KEY_RE = /^(preview|preprod|mainnet)[A-Za-z0-9]{16,64}$/;
const TX_HASH_RE = /^[0-9a-f]{64}$/i;
const MAX_SLEEP_CHUNK_MS = 60_000;

/** Validate a Demeter API key so it cannot inject URL authority, path, or subdomains. */
export function validateDemeterApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!DEMETER_KEY_RE.test(trimmed)) {
    throw new Error(
      "Invalid DEMETER_API_KEY: expected 1-63 alphanumeric, underscore, or hyphen characters.",
    );
  }
  return trimmed;
}

/** Validate a standard Blockfrost project ID and check its network prefix when provided. */
export function validateBlockfrostApiKey(
  apiKey: string,
  expectedNetwork?: Network,
): string {
  const trimmed = apiKey.trim();
  if (!BLOCKFROST_KEY_RE.test(trimmed)) {
    throw new Error(
      "Invalid BLOCKFROST_API_KEY: expected a preview, preprod, or mainnet Blockfrost project ID.",
    );
  }
  if (expectedNetwork !== undefined && !trimmed.startsWith(expectedNetwork)) {
    throw new Error(
      `Invalid BLOCKFROST_API_KEY: key prefix does not match CARDANO_NETWORK "${expectedNetwork}".`,
    );
  }
  return trimmed;
}

/** Validate a chain indexer/admin base URL (http(s) only, no embedded credentials or query/hash). */
export function validateEndpointUrl(raw: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid ${label}: must be a valid http(s) URL.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Invalid ${label}: only http: and https: protocols are allowed.`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error(`Invalid ${label}: embedded URL credentials are not allowed.`);
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    throw new Error(`Invalid ${label}: query strings and fragments are not allowed.`);
  }
  return raw;
}

// Demeter's Blockfrost-compatible API, authenticated by the key in the hostname.
const demeterUrl = (network: Network, apiKey: string) => {
  const key = validateDemeterApiKey(apiKey);
  const url = `https://${key}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;
  const expectedHost = `${key.toLowerCase()}.cardano-${network}.blockfrost-m1.demeter.run`;
  if (new URL(url).hostname.toLowerCase() !== expectedHost) {
    throw new Error("Invalid DEMETER_API_KEY: resolved hostname mismatch.");
  }
  return url;
};

const blockfrostUrl = (network: Network) =>
  `https://cardano-${network}.blockfrost.io/api/v0`;

// How this project reaches the chain. The choice is driven entirely by the
// shared ../.env connection seam:
//
//   - INDEXER_URL set -> a local devnet is up (e.g. Yaci DevKit). Use a
//     YaciProvider against its Blockfrost-compatible API; no API key is needed,
//     and the devnet faucet (YACI_ADMIN_URL) can fund wallets.
//   - INDEXER_URL absent -> Demeter's Blockfrost-compatible API (DEMETER_API_KEY)
//     or standard Blockfrost (BLOCKFROST_API_KEY).
export type ChainProvider = BlockfrostProvider | YaciProvider;

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; url: string; projectId?: string };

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

/** Redact Demeter URLs, Demeter/Blockfrost keys, and mnemonics before printing logs or errors. */
export function redactSecrets(text: string, extraSecrets: string[] = []): string {
  let out = text
    .replace(
      DEMETER_HOST_SECRET_RE,
      (_match, proto: string | undefined, _key: string, host: string) =>
        `${proto ?? ""}<REDACTED>${host}`,
    )
    .replace(/dmtr_[A-Za-z0-9_-]+/g, "[REDACTED_DEMETER_KEY]")
    .replace(/\b(?:preview|preprod|mainnet)[A-Za-z0-9]{24,}\b/g, "[REDACTED_BLOCKFROST_KEY]");

  const candidates = [
    process.env.DEMETER_API_KEY?.trim(),
    process.env.BLOCKFROST_API_KEY?.trim(),
    process.env.MNEMONIC?.trim(),
    ...extraSecrets,
  ];
  for (const secret of candidates) {
    if (secret && secret.length >= 8) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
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
  const safeNet: Network = network in NETWORK_IDS ? network : "preview";

  let provider: ProviderConfig = { kind: "blockfrost", url: "" };
  if (indexerUrl) {
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    let validIndexer: string | null = null;
    try {
      validIndexer = validateEndpointUrl(indexerUrl, "INDEXER_URL");
    } catch {
      missing.push("INDEXER_URL (must be a valid http/https URL without credentials)");
    }
    let validAdmin: string | undefined;
    if (adminUrl) {
      try {
        validAdmin = validateEndpointUrl(adminUrl, "YACI_ADMIN_URL");
      } catch {
        missing.push("YACI_ADMIN_URL (must be a valid http/https URL without credentials)");
      }
    }
    if (validIndexer !== null) {
      provider = { kind: "yaci", url: validIndexer, adminUrl: validAdmin };
    }
  } else {
    const demeterKey = (process.env.DEMETER_API_KEY ?? "").trim();
    const blockfrostKey = (process.env.BLOCKFROST_API_KEY ?? "").trim();
    if (demeterKey) {
      try {
        provider = {
          kind: "blockfrost",
          url: demeterUrl(safeNet, demeterKey),
        };
      } catch {
        missing.push("DEMETER_API_KEY (must be a valid Demeter project key)");
      }
    } else if (blockfrostKey) {
      try {
        const validated = validateBlockfrostApiKey(blockfrostKey, safeNet);
        provider = {
          kind: "blockfrost",
          url: blockfrostUrl(safeNet),
          projectId: validated,
        };
      } catch {
        missing.push(
          `BLOCKFROST_API_KEY (must be a valid ${safeNet} Blockfrost project ID)`,
        );
      }
    } else {
      missing.push(
        "DEMETER_API_KEY or BLOCKFROST_API_KEY (or start a local devnet: INDEXER_URL)",
      );
    }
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
  if (config.projectId) {
    return new BlockfrostProvider(config.projectId);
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

export function loadDeployment(
  path = DEPLOYMENT_FILE,
  expected?: { network?: DeploymentNetwork; networkId?: 0 | 1 },
): SettingsDeployment | null {
  if (!existsSync(path)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch (err) {
    throw new Error(`Invalid settings deployment JSON in ${path}`, { cause: err });
  }
  return validateSettingsDeployment(parsed, expected);
}

export function saveDeployment(
  deployment: SettingsDeployment,
  path = DEPLOYMENT_FILE,
): void {
  const validated = validateSettingsDeployment(deployment);
  const tmpPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(validated, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmpPath, path);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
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
  const expected: { network: DeploymentNetwork; networkId: 0 | 1 } = {
    network: env.provider.kind === "yaci" ? "devnet" : env.network,
    networkId: env.networkId,
  };
  if (env.provider.kind === "yaci") {
    const file = loadDeployment(path, expected);
    return file === null ? null : { deployment: file, source: "file", registry: null };
  }
  const registry = getDeployment(env.network);
  if (registry !== null) {
    return {
      deployment: validateSettingsDeployment(registry.settings, expected),
      source: "registry",
      registry,
    };
  }
  const file = loadDeployment(path, expected);
  return file === null ? null : { deployment: file, source: "file", registry: null };
}

/**
 * Wire up a provider (Yaci devnet, Demeter, or Blockfrost, per the environment)
 * and a mnemonic-backed MeshWallet. The wallet is initialized and ready to use.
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
  if (typeof txHash !== "string" || !TX_HASH_RE.test(txHash)) {
    throw new Error("Invalid txHash: expected a 32-byte hex hash.");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error("Invalid timeoutMs: expected a positive safe integer.");
  }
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
  if (!Number.isSafeInteger(time) || time <= 0) {
    throw new Error("Invalid target time: expected a positive safe integer.");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error("Invalid timeoutMs: expected a positive safe integer.");
  }
  // Chunk sleeps so delays > 24.8 days never overflow Node's 32-bit setTimeout limit.
  while (Date.now() < time) {
    const remaining = time - Date.now();
    if (remaining <= 0) break;
    await wait(Math.min(remaining, MAX_SLEEP_CHUNK_MS));
  }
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
 * wallet has something to spend. No-op on public providers. `ada` is in ADA, not lovelace.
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
