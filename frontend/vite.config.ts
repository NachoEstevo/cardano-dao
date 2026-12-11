import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type ProxyOptions } from "vite";

const fromHere = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

type CardanoNetwork = "preprod" | "preview" | "mainnet";

const KOIOS_URLS: Record<CardanoNetwork, string> = {
  preprod: "https://preprod.koios.rest/api/v1",
  preview: "https://preview.koios.rest/api/v1",
  mainnet: "https://api.koios.rest/api/v1",
};

function normalizeNetwork(raw: string | undefined): CardanoNetwork {
  const value = (raw ?? "preprod").trim().toLowerCase();
  if (value === "preview" || value === "mainnet") return value;
  return "preprod";
}

function demeterEndpoint(network: "preprod" | "preview" | "mainnet", apiKey: string): string {
  return `https://${apiKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;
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
  ]);
  const frontendEnv = loadEnv(mode, fromHere("."), [
    "DEMETER_API_KEY",
    "VITE_DEMETER_API_KEY",
  ]);

  const network = normalizeNetwork(rootEnv.CARDANO_NETWORK);
  const indexerUrl = (rootEnv.INDEXER_URL ?? "").trim();
  const serverDemeterKey = (frontendEnv.DEMETER_API_KEY || rootEnv.DEMETER_API_KEY || "").trim();
  const hasClientDemeterKey = Boolean((frontendEnv.VITE_DEMETER_API_KEY ?? "").trim());

  let proxyTarget: string;
  let proxyMode: "devnet" | "demeter-proxy" | "koios-proxy";
  let stripAuthHeader = false;

  if (indexerUrl) {
    proxyTarget = indexerUrl.replace(/\/$/, "");
    proxyMode = "devnet";
  } else if (serverDemeterKey) {
    proxyTarget = demeterEndpoint(network, serverDemeterKey);
    proxyMode = "demeter-proxy";
  } else {
    proxyTarget = KOIOS_URLS[network];
    proxyMode = "koios-proxy";
    stripAuthHeader = true;
  }

  const proxy: Record<string, ProxyOptions> = {
    "/chain": {
      target: proxyTarget,
      changeOrigin: true,
      rewrite: (path) => path.replace(/^\/chain/, ""),
      configure: stripAuthHeader
        ? (proxyServer) => {
            // Mesh's KoiosProvider attaches an empty Bearer header when given a base URL,
            // which Koios rejects with 403 unless removed.
            proxyServer.on("proxyReq", (req) => {
              req.removeHeader("authorization");
            });
          }
        : undefined,
    },
  };

  // Expose only non-secret connection metadata to the client bundle.
  // Never include DEMETER_API_KEY or MNEMONIC here.
  const chainConfig = {
    network,
    devnet: Boolean(indexerUrl),
    indexerUrl: indexerUrl ? proxyTarget : "",
    demeterProxy: proxyMode === "demeter-proxy",
    hasClientDemeterKey,
  };

  return {
    plugins: [react()],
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
      proxy,
    },
    preview: {
      proxy,
    },
  };
});
