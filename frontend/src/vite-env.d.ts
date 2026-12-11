/// <reference types="vite/client" />

export interface BuildChainConfig {
  readonly network: "preprod" | "preview" | "mainnet";
  readonly devnet: boolean;
  readonly indexerUrl: string;
  readonly demeterProxy: boolean;
  readonly blockfrostProxy?: boolean;
  readonly hasClientDemeterKey: boolean;
}

declare global {
  const __CARDAO_CHAIN_CONFIG__: BuildChainConfig;
}
