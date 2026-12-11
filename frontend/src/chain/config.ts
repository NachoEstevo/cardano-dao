import type { BuildChainConfig } from "../vite-env";

export type CardanoNetwork = "preprod" | "preview" | "mainnet";

export type ProviderTransport = "yaci" | "blockfrost" | "koios";

export type ProviderKeyKind = "blockfrost" | "demeter";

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
      readonly kind: "blockfrost-proxy";
      readonly network: CardanoNetwork;
      readonly transport: "blockfrost";
      readonly endpoint: string;
      readonly label: string;
      readonly detail: string;
    }
  | {
      readonly kind: "blockfrost-direct";
      readonly network: CardanoNetwork;
      readonly transport: "blockfrost";
      readonly endpoint: string;
      readonly projectId: string;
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
  /** Session-only Demeter key or standard Blockfrost project_id entered in the UI. */
  readonly runtimeProviderKey?: string;
  /** Backwards-compatible alias for `runtimeProviderKey`. */
  readonly runtimeDemeterKey?: string;
  readonly origin?: string;
}

const DEFAULT_BUILD_CONFIG: BuildChainConfig = {
  network: "preprod",
  devnet: false,
  indexerUrl: "",
  demeterProxy: false,
  blockfrostProxy: false,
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
// Standard Blockfrost project_id: network prefix + 16..64 alphanumeric characters (typically 32).
const BLOCKFROST_KEY_RE = /^(preprod|preview|mainnet)[A-Za-z0-9]{16,64}$/;

export function isValidBlockfrostKey(raw: string): boolean {
  return BLOCKFROST_KEY_RE.test(raw.trim());
}

export function blockfrostKeyNetwork(raw: string): CardanoNetwork | null {
  const match = BLOCKFROST_KEY_RE.exec(raw.trim());
  if (!match) return null;
  const prefix = match[1];
  if (prefix === "preprod" || prefix === "preview" || prefix === "mainnet") {
    return prefix;
  }
  return null;
}

export function buildBlockfrostEndpoint(network: CardanoNetwork): string {
  return `https://cardano-${network}.blockfrost.io/api/v0`;
}

export function isValidDemeterKey(raw: string): boolean {
  return DEMETER_KEY_RE.test(raw.trim());
}

export function detectProviderKeyKind(raw: string): ProviderKeyKind | "invalid" {
  const trimmed = raw.trim();
  if (isValidBlockfrostKey(trimmed)) return "blockfrost";
  if (isValidDemeterKey(trimmed)) return "demeter";
  return "invalid";
}

export function validateProviderKey(
  raw: string,
  expectedNetwork: CardanoNetwork,
):
  | { readonly ok: true; readonly kind: ProviderKeyKind; readonly key: string }
  | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a Demeter key or a standard Blockfrost project_id." };
  }
  const bfNet = blockfrostKeyNetwork(trimmed);
  if (bfNet !== null) {
    if (bfNet !== expectedNetwork) {
      return {
        ok: false,
        error: `This Blockfrost project_id targets ${bfNet}, but the app is configured for ${expectedNetwork}.`,
      };
    }
    return { ok: true, kind: "blockfrost", key: trimmed };
  }
  if (/^(preprod|preview|mainnet)/i.test(trimmed) && !trimmed.startsWith("dmtr_")) {
    return {
      ok: false,
      error: `Invalid Blockfrost project_id format. Expected "${expectedNetwork}" followed by 16 to 64 alphanumeric characters (no spaces or URL).`,
    };
  }
  if (isValidDemeterKey(trimmed)) {
    return { ok: true, kind: "demeter", key: trimmed };
  }
  return {
    ok: false,
    error:
      "Enter a valid Demeter key (8 to 63 characters, e.g. dmtr_...) or a Blockfrost project_id (e.g. preprod...), with no URL or spaces.",
  };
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
 * 2. Runtime Demeter key or Blockfrost project_id supplied in the current browser session.
 * 3. Server-side DEMETER_API_KEY via Vite /chain proxy (never bundled).
 * 4. Server-side BLOCKFROST_API_KEY via Vite /chain proxy (never bundled).
 * 5. Client-side VITE_DEMETER_API_KEY from frontend/.env.local.
 * 6. Public Koios on Preprod via Vite /chain proxy (zero-config fallback).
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

  const runtimeKey = (input.runtimeProviderKey ?? input.runtimeDemeterKey ?? "").trim();
  if (runtimeKey) {
    const validated = validateProviderKey(runtimeKey, network);
    if (validated.ok) {
      if (validated.kind === "blockfrost") {
        return {
          kind: "blockfrost-direct",
          network,
          transport: "blockfrost",
          endpoint: buildBlockfrostEndpoint(network),
          projectId: validated.key,
          label: "Blockfrost (session key)",
          detail: `Standard Blockfrost ${network} API using your session project_id`,
        };
      }
      return {
        kind: "demeter-direct",
        network,
        transport: "blockfrost",
        endpoint: buildDemeterEndpoint(network, validated.key),
        label: "Demeter (session key)",
        detail: `Blockfrost-compatible ${network} endpoint using your session key`,
      };
    }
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

  if (buildConfig.blockfrostProxy) {
    return {
      kind: "blockfrost-proxy",
      network,
      transport: "blockfrost",
      endpoint: origin ? `${origin}/chain` : "/chain",
      label: "Blockfrost (local proxy)",
      detail: `Standard Blockfrost ${network} API via Vite /chain proxy`,
    };
  }

  const clientKey = (input.clientDemeterKey ?? "").trim();
  if (clientKey && isValidDemeterKey(clientKey) && !isValidBlockfrostKey(clientKey)) {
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

export function getActiveProviderPlan(runtimeProviderKey?: string): ProviderPlan {
  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost:5173";
  const clientDemeterKey =
    typeof import.meta !== "undefined" && import.meta.env
      ? String(import.meta.env.VITE_DEMETER_API_KEY ?? "")
      : "";

  return resolveProviderPlan({
    buildConfig: getBuildChainConfig(),
    clientDemeterKey,
    runtimeProviderKey,
    origin,
  });
}
