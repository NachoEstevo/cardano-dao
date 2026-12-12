import type { IncomingMessage, ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin, type ProxyOptions } from "vite";

const fromHere = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

type CardanoNetwork = "preprod" | "preview" | "mainnet";
export type ProxyMode = "devnet" | "demeter-proxy" | "blockfrost-proxy" | "koios-proxy";

const KOIOS_URLS: Record<CardanoNetwork, string> = {
  preprod: "https://preprod.koios.rest/api/v1",
  preview: "https://preview.koios.rest/api/v1",
  mainnet: "https://api.koios.rest/api/v1",
};

const DEMETER_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,62}$/;
const BLOCKFROST_KEY_RE = /^(preprod|preview|mainnet)[A-Za-z0-9]{16,64}$/;
const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
const EVALUATE_MAX_BODY_BYTES = 256 * 1024;

const KOIOS_GET_PATHS = [
  /^\/tip$/,
  /^\/asset_history\?_asset_policy=[0-9a-f]{56}&_asset_name=[0-9a-f]{64}$/,
  /^\/policy_asset_mints\?_asset_policy=[0-9a-f]{56}&order=creation_time\.desc,asset_name\.asc&limit=7&offset=\d{1,5}$/,
  /^\/genesis$/,
  /^\/epoch_params(?:\?_epoch_no=\d+)?$/,
  /^\/ogmios$/,
];

const KOIOS_POST_PATHS = [
  /^\/address_utxos$/,
  /^\/address_info$/,
  /^\/block_info$/,
  /^\/utxo_info$/,
  /^\/tx_info$/,
  /^\/tx_cbor$/,
  /^\/tx_status$/,
  /^\/submittx$/,
  /^\/tx\/submit$/,
  /^\/ogmios$/,
];

const BLOCKFROST_GET_PATHS = [
  /^\/blocks\/latest$/,
  /^\/genesis$/,
  /^\/epochs\/(?:latest|\d+)\/parameters$/,
  /^\/addresses\/[A-Za-z0-9_]{20,160}\/utxos(?:\/[0-9a-fA-F]{56,120})?(?:\?(?:page=\d+|count=\d+|order=(?:asc|desc))(?:&(?:page=\d+|count=\d+|order=(?:asc|desc)))*)?$/,
  /^\/addresses\/[A-Za-z0-9_]{20,160}\/transactions(?:\?(?:page=\d+|count=\d+|order=(?:asc|desc))(?:&(?:page=\d+|count=\d+|order=(?:asc|desc)))*)?$/,
  /^\/txs\/[0-9a-fA-F]{64}(?:\/(?:utxos|cbor))?$/,
  /^\/scripts\/[0-9a-fA-F]{56}(?:\/cbor)?$/,
  /^\/assets\/[0-9a-fA-F]{56,120}\/addresses(?:\?(?:page=\d+|count=\d+|order=(?:asc|desc))(?:&(?:page=\d+|count=\d+|order=(?:asc|desc)))*)?$/,
];

const DEVNET_GET_PATHS = [
  ...BLOCKFROST_GET_PATHS,
  /^\/blocks\/\d+$/,
  /^\/blocks\/[0-9a-fA-F]{64}\/cbor\/hex$/,
];

const BLOCKFROST_POST_PATHS = [/^\/tx\/submit$/, /^\/utils\/txs\/evaluate(?:\/utxos)?$/];

function normalizeNetwork(raw: string | undefined): CardanoNetwork {
  const value = (raw ?? "preprod").trim().toLowerCase();
  if (value === "preview" || value === "mainnet") return value;
  return "preprod";
}

function validateIndexerUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("Invalid INDEXER_URL: expected a valid http(s) URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Invalid INDEXER_URL: only http: and https: protocols are allowed.");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("Invalid INDEXER_URL: embedded credentials are not allowed.");
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    throw new Error("Invalid INDEXER_URL: query strings and fragments are not allowed.");
  }
  return raw.replace(/\/$/, "");
}

function demeterEndpoint(network: CardanoNetwork, apiKey: string): string {
  const cleanKey = apiKey.trim();
  if (!DEMETER_KEY_RE.test(cleanKey)) {
    throw new Error(
      "Invalid DEMETER_API_KEY: expected 8 to 63 alphanumeric, underscore, or hyphen characters.",
    );
  }
  const url = `https://${cleanKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;
  const expectedHost = `${cleanKey.toLowerCase()}.cardano-${network}.blockfrost-m1.demeter.run`;
  if (new URL(url).hostname.toLowerCase() !== expectedHost) {
    throw new Error("Invalid DEMETER_API_KEY: resolved hostname mismatch.");
  }
  return url;
}

function blockfrostEndpoint(network: CardanoNetwork, projectId: string): string {
  const cleanKey = projectId.trim();
  const match = BLOCKFROST_KEY_RE.exec(cleanKey);
  if (!match) {
    throw new Error(
      "Invalid BLOCKFROST_API_KEY: expected network prefix (preprod/preview/mainnet) followed by 16 to 64 alphanumeric characters.",
    );
  }
  if (match[1] !== network) {
    throw new Error(
      `Invalid BLOCKFROST_API_KEY: project_id targets ${match[1]}, but CARDANO_NETWORK is ${network}.`,
    );
  }
  return `https://cardano-${network}.blockfrost.io/api/v0`;
}

const PROVIDER_CONNECT_HOSTS = [
  "https://api.github.com/repos/",
  "https://rally-cardano-preprod.vercel.app",
  "https://*.cardano-preprod.blockfrost-m1.demeter.run",
  "https://*.cardano-preview.blockfrost-m1.demeter.run",
  "https://*.cardano-mainnet.blockfrost-m1.demeter.run",
  "https://cardano-preprod.blockfrost.io",
  "https://cardano-preview.blockfrost.io",
  "https://cardano-mainnet.blockfrost.io",
].join(" ");

const PRODUCTION_META_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  `connect-src 'self' ${PROVIDER_CONNECT_HOSTS}`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join("; ");

const PREVIEW_HEADER_CSP = `${PRODUCTION_META_CSP}; frame-ancestors 'none'`;

// Vite dev server requires inline module script preamble + WebSocket HMR on localhost.
const DEV_HEADER_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  `connect-src 'self' ws://localhost:* ws://127.0.0.1:* ${PROVIDER_CONNECT_HOSTS}`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

function buildSecurityHeaders(csp: string): Record<string, string> {
  return {
    "Content-Security-Policy": csp,
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  };
}

export interface ChainProxyDecision {
  readonly allowed: boolean;
  readonly status: number;
  readonly reason?: string;
  readonly maxBodyBytes?: number;
}

/**
 * Validate incoming requests to `/chain/*` before forwarding to Koios, Demeter,
 * or local Yaci devnet: enforces same-origin, method/path allowlists, traversal
 * rejection, and request body limits.
 */
export function validateChainProxyRequest(
  req: {
    readonly method?: string;
    readonly url?: string;
    readonly headers: Record<string, string | string[] | undefined>;
  },
  proxyMode: ProxyMode,
): ChainProxyDecision {
  const method = (req.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "POST") {
    return { allowed: false, status: 405, reason: "Method not allowed on /chain proxy." };
  }

  const secFetchSite = String(req.headers["sec-fetch-site"] ?? "").toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return { allowed: false, status: 403, reason: "Cross-site requests to /chain are blocked." };
  }

  const originHeader = req.headers.origin;
  const hostHeader = req.headers.host;
  if (typeof originHeader === "string" && originHeader.trim() !== "") {
    try {
      const originUrl = new URL(originHeader);
      if (typeof hostHeader === "string" && hostHeader.trim() !== "") {
        if (originUrl.host.toLowerCase() !== hostHeader.trim().toLowerCase()) {
          return { allowed: false, status: 403, reason: "Origin mismatch on /chain proxy." };
        }
      }
    } catch {
      return { allowed: false, status: 403, reason: "Invalid Origin header." };
    }
  }

  const rawUrl = req.url ?? "";
  if (!rawUrl.startsWith("/chain/")) {
    return { allowed: false, status: 404, reason: "Invalid /chain path." };
  }
  const subPath = rawUrl.slice("/chain".length);
  if (
    subPath.includes("..") ||
    subPath.includes("\\") ||
    /%2e|%2f|%5c|[\u0000-\u001f\u007f]/i.test(subPath)
  ) {
    return { allowed: false, status: 400, reason: "Malformed path in /chain request." };
  }

  const patterns =
    proxyMode === "koios-proxy"
      ? method === "GET"
        ? KOIOS_GET_PATHS
        : KOIOS_POST_PATHS
      : method === "GET"
        ? proxyMode === "devnet" ? DEVNET_GET_PATHS : BLOCKFROST_GET_PATHS
        : BLOCKFROST_POST_PATHS;

  const matched = patterns.some((re) => re.test(subPath));
  if (!matched) {
    return { allowed: false, status: 403, reason: "Endpoint not allowed on /chain proxy." };
  }

  const maxBodyBytes = /^\/utils\/txs\/evaluate/.test(subPath)
    ? EVALUATE_MAX_BODY_BYTES
    : DEFAULT_MAX_BODY_BYTES;

  if (method === "POST") {
    const contentLengthRaw = req.headers["content-length"];
    if (contentLengthRaw !== undefined) {
      const len = Number(Array.isArray(contentLengthRaw) ? contentLengthRaw[0] : contentLengthRaw);
      if (!Number.isSafeInteger(len) || len < 0 || len > maxBodyBytes) {
        return { allowed: false, status: 413, reason: "Request body exceeds /chain size limit." };
      }
    }
  }

  return { allowed: true, status: 200, maxBodyBytes };
}

function createChainProxyGuardPlugin(proxyMode: ProxyMode): Plugin {
  const middleware = (
    req: IncomingMessage,
    res: ServerResponse,
    next: (err?: unknown) => void,
  ) => {
    if (!req.url || !req.url.startsWith("/chain")) {
      next();
      return;
    }
    const decision = validateChainProxyRequest(req, proxyMode);
    if (!decision.allowed) {
      res.statusCode = decision.status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: decision.reason ?? "Forbidden" }));
      return;
    }
    // Strip browser headers before forwarding, even when the proxy reuses a socket.
    delete req.headers.cookie;
    delete req.headers["x-forwarded-for"];
    delete req.headers["x-forwarded-host"];
    delete req.headers["x-forwarded-proto"];
    // Provider credentials are configured on the proxy. Strip page credentials
    // and the empty Bearer header Mesh sends for custom Koios URLs.
    delete req.headers.authorization;
    if ((req.method ?? "GET").toUpperCase() === "POST" && decision.maxBodyBytes !== undefined) {
      let seen = 0;
      const limit = decision.maxBodyBytes;
      req.on("data", (chunk: Buffer | string) => {
        seen += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
        if (seen > limit && !res.writableEnded) {
          res.statusCode = 413;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: "Request body exceeds /chain size limit." }));
          req.destroy();
        }
      });
    }
    next();
  };

  return {
    name: "cardao-chain-proxy-guard",
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

function createProductionCspMetaPlugin(): Plugin {
  return {
    name: "cardao-production-csp-meta",
    apply: "build",
    transformIndexHtml(html) {
      const metaTag = `    <meta http-equiv="Content-Security-Policy" content="${PRODUCTION_META_CSP}" />\n`;
      return html.replace("<head>\n", `<head>\n${metaTag}`);
    },
  };
}

// Mesh 2.0.1 and its Cardano serialization dependencies reference Node globals
// (`global`, `Buffer`, `process`) when loaded in a browser bundle.
const nodeShims = {
  define: { global: "globalThis" },
  inject: {
    Buffer: ["buffer/", "Buffer"] as [string, string],
    process: "process/browser.js",
  },
};

export default defineConfig(({ mode }) => {
  const rootEnv = loadEnv(mode, fromHere(".."), [
    "CARDANO_NETWORK",
    "INDEXER_URL",
    "DEMETER_API_KEY",
    "BLOCKFROST_API_KEY",
  ]);
  const frontendEnv = loadEnv(mode, fromHere("."), [
    "DEMETER_API_KEY",
    "BLOCKFROST_API_KEY",
    "VITE_DEMETER_API_KEY",
  ]);

  const network = normalizeNetwork(rootEnv.CARDANO_NETWORK);
  const indexerUrl = (rootEnv.INDEXER_URL ?? "").trim();
  const serverDemeterKey = (frontendEnv.DEMETER_API_KEY || rootEnv.DEMETER_API_KEY || "").trim();
  const serverBlockfrostKey = (
    frontendEnv.BLOCKFROST_API_KEY ||
    rootEnv.BLOCKFROST_API_KEY ||
    ""
  ).trim();
  const clientDemeterKey = (frontendEnv.VITE_DEMETER_API_KEY ?? "").trim();
  if (clientDemeterKey && !DEMETER_KEY_RE.test(clientDemeterKey)) {
    throw new Error(
      "Invalid VITE_DEMETER_API_KEY: expected 8 to 63 alphanumeric, underscore, or hyphen characters.",
    );
  }
  const hasClientDemeterKey = Boolean(clientDemeterKey);

  let proxyTarget: string;
  let proxyMode: ProxyMode;
  let blockfrostHeaderKey: string | null = null;

  if (indexerUrl) {
    proxyTarget = validateIndexerUrl(indexerUrl);
    proxyMode = "devnet";
  } else if (serverDemeterKey) {
    proxyTarget = demeterEndpoint(network, serverDemeterKey);
    proxyMode = "demeter-proxy";
  } else if (serverBlockfrostKey) {
    proxyTarget = blockfrostEndpoint(network, serverBlockfrostKey);
    proxyMode = "blockfrost-proxy";
    blockfrostHeaderKey = serverBlockfrostKey;
  } else {
    proxyTarget = KOIOS_URLS[network];
    proxyMode = "koios-proxy";
  }

  const proxy: Record<string, ProxyOptions> = {
    "/chain": {
      target: proxyTarget,
      changeOrigin: true,
      rewrite: (path) => path.replace(/^\/chain/, ""),
      headers: blockfrostHeaderKey === null ? undefined : { project_id: blockfrostHeaderKey },
    },
  };

  // Expose only non-secret connection metadata to the client bundle.
  // Never include DEMETER_API_KEY, BLOCKFROST_API_KEY, MNEMONIC, or raw INDEXER_URL here.
  const chainConfig = {
    network,
    devnet: Boolean(indexerUrl),
    indexerUrl: "",
    demeterProxy: proxyMode === "demeter-proxy",
    blockfrostProxy: proxyMode === "blockfrost-proxy",
    hasClientDemeterKey,
  };

  return {
    plugins: [react(), createChainProxyGuardPlugin(proxyMode), createProductionCspMetaPlugin()],
    envPrefix: "VITE_",
    define: {
      __CARDAO_CHAIN_CONFIG__: JSON.stringify(chainConfig),
    },
    resolve: {
      dedupe: ["@meshsdk/core"],
      alias: {
        buffer: "buffer/",
        events: "events/",
        stream: "readable-stream",
      },
    },
    build: {
      target: "es2022",
      rolldownOptions: {
        transform: nodeShims,
      },
    },
    optimizeDeps: {
      rolldownOptions: {
        transform: nodeShims,
      },
    },
    server: {
      port: 5173,
      headers: buildSecurityHeaders(DEV_HEADER_CSP),
      proxy,
    },
    preview: {
      headers: buildSecurityHeaders(PREVIEW_HEADER_CSP),
      proxy,
    },
  };
});
