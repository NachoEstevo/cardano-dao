import type { BuildChainConfig } from "../vite-env";

export type CardanoNetwork = "preprod" | "preview" | "mainnet";

export type ProviderTransport = "yaci" | "blockfrost" | "koios";

export type ProviderPlan =
  | {
      readonly kind: "devnet";
      readonly network: CardanoNetwork;
      readonly transport: "yaci";
      readonly endpoint: string;
      readonly label: string;
      readonly detail: string;
    }
  | {
      readonly kind: "demeter-proxy";
      readonly network: CardanoNetwork;
      readonly transport: "blockfrost";
      readonly endpoint: string;
      readonly label: string;
      readonly detail: string;
    }
  | {
      readonly kind: "demeter-direct";
      readonly network: CardanoNetwork;
      readonly transport: "blockfrost";
      readonly endpoint: string;
      readonly label: string;
      readonly detail: string;
    }
  | {
      readonly kind: "koios-proxy";
      readonly network: CardanoNetwork;
      readonly transport: "koios";
      readonly endpoint: string;
      readonly label: string;
      readonly detail: string;
    };

export interface ResolveProviderInput {
  readonly buildConfig: BuildChainConfig;
  readonly clientDemeterKey?: string;
  readonly runtimeDemeterKey?: string;
  readonly origin?: string;
}

const DEFAULT_BUILD_CONFIG: BuildChainConfig = {
  network: "preprod",
  devnet: false,
  indexerUrl: "",
  demeterProxy: false,
  hasClientDemeterKey: false,
};

export function getBuildChainConfig(): BuildChainConfig {
  if (typeof __CARDAO_CHAIN_CONFIG__ !== "undefined") {
    return __CARDAO_CHAIN_CONFIG__;
  }
  return DEFAULT_BUILD_CONFIG;
}

// Single DNS label (RFC 1123 max 63 chars; allows Demeter's underscore prefix like dmtr_blockfrost1...).
const DEMETER_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,62}$/;

export function isValidDemeterKey(raw: string): boolean {
  return DEMETER_KEY_RE.test(raw.trim());
}

export function buildDemeterEndpoint(network: CardanoNetwork, apiKey: string): string {
  const cleanKey = apiKey.trim();
  if (!DEMETER_KEY_RE.test(cleanKey)) {
    throw new Error(
      "Invalid Demeter API key: expected 8 to 63 alphanumeric, underscore, or hyphen characters.",
    );
  }
  const url = `https://${cleanKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;
  const expectedHost = `${cleanKey.toLowerCase()}.cardano-${network}.blockfrost-m1.demeter.run`;
  if (new URL(url).hostname.toLowerCase() !== expectedHost) {
    throw new Error("Invalid Demeter API key: resolved hostname mismatch.");
  }
  return url;
}

/**
 * Resolve the chain provider following the project's .env connection seam:
 * 1. Local devnet (INDEXER_URL in root .env) via Vite /chain proxy.
 * 2. Runtime Demeter key supplied in the current browser session.
 * 3. Server-side DEMETER_API_KEY via Vite /chain proxy (never bundled).
 * 4. Client-side VITE_DEMETER_API_KEY from frontend/.env.local.
 * 5. Public Koios on Preprod via Vite /chain proxy (zero-config fallback).
 */
export function resolveProviderPlan(input: ResolveProviderInput): ProviderPlan {
  const { buildConfig } = input;
  const network = buildConfig.network;
  const origin = (input.origin ?? "").replace(/\/$/, "");

  if (buildConfig.devnet) {
    return {
      kind: "devnet",
      network,
      transport: "yaci",
      endpoint: origin ? `${origin}/chain/` : "/chain/",
      label: "Local devnet",
      detail: buildConfig.indexerUrl
        ? `Connected through INDEXER_URL (${buildConfig.indexerUrl})`
        : "Connected through local devnet indexer",
    };
  }

  const runtimeKey = (input.runtimeDemeterKey ?? "").trim();
  if (runtimeKey && isValidDemeterKey(runtimeKey)) {
    return {
      kind: "demeter-direct",
      network,
      transport: "blockfrost",
      endpoint: buildDemeterEndpoint(network, runtimeKey),
      label: "Demeter (session key)",
      detail: `Blockfrost-compatible ${network} endpoint using your session key`,
    };
  }

  if (buildConfig.demeterProxy) {
    return {
      kind: "demeter-proxy",
      network,
      transport: "blockfrost",
      endpoint: origin ? `${origin}/chain` : "/chain",
      label: "Demeter (local proxy)",
      detail: `Blockfrost-compatible ${network} endpoint via Vite /chain proxy`,
    };
  }

  const clientKey = (input.clientDemeterKey ?? "").trim();
  if (clientKey && isValidDemeterKey(clientKey)) {
    return {
      kind: "demeter-direct",
      network,
      transport: "blockfrost",
      endpoint: buildDemeterEndpoint(network, clientKey),
      label: "Demeter (env key)",
      detail: `Blockfrost-compatible ${network} endpoint via VITE_DEMETER_API_KEY`,
    };
  }

  // Mesh's KoiosProvider only treats its argument as a custom baseUrl when it starts with "http".
  const koiosEndpoint = origin ? `${origin}/chain` : "http://localhost:5173/chain";
  return {
    kind: "koios-proxy",
    network,
    transport: "koios",
    endpoint: koiosEndpoint,
    label: "Koios public fallback",
    detail: `Public ${network} Koios API via Vite /chain proxy (no API key required)`,
  };
}

export function getActiveProviderPlan(runtimeDemeterKey?: string): ProviderPlan {
  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost:5173";
  const clientDemeterKey =
    typeof import.meta !== "undefined" && import.meta.env
      ? String(import.meta.env.VITE_DEMETER_API_KEY ?? "")
      : "";

  return resolveProviderPlan({
    buildConfig: getBuildChainConfig(),
    clientDemeterKey,
    runtimeDemeterKey,
    origin,
  });
}
