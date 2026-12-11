import type { IFetcher, ISubmitter, Protocol } from "@meshsdk/core";

import { loadMeshCore } from "../lib/offchain";
import type { ProviderPlan } from "./config";

export interface ChainTipSnapshot {
  readonly blockHash: string;
  readonly height: number | null;
  readonly slot: number | null;
  readonly epoch: number | null;
  readonly blockTimeMs: number | null;
  readonly checkedAtMs: number;
}

export interface ProtocolReadiness {
  readonly epoch: number;
  readonly maxTxSize: number;
  readonly coinsPerUtxoSize: number;
  readonly minFeeA: number;
  readonly minFeeB: number;
  readonly maxTxExMem: string;
  readonly maxTxExSteps: string;
}

export type MeshChainProvider = IFetcher & ISubmitter;

function asNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Lightweight tip check using fetch() so the landing page can show live chain
 * readiness before loading the full MeshJS bundle.
 */
export async function fetchChainTip(
  plan: ProviderPlan,
  fetchImpl: typeof fetch = fetch,
): Promise<ChainTipSnapshot> {
  const base = plan.endpoint.replace(/\/$/, "");
  const url = plan.transport === "koios" ? `${base}/tip` : `${base}/blocks/latest`;

  const response = await fetchImpl(url, {
    method: "GET",
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    throw new Error(`Chain provider returned HTTP ${response.status} while reading latest block.`);
  }

  const raw: unknown = await response.json();
  const checkedAtMs = Date.now();

  if (plan.transport === "koios") {
    const first = Array.isArray(raw) ? (raw[0] as Record<string, unknown> | undefined) : undefined;
    if (!first || typeof first !== "object") {
      throw new Error("Koios tip response was empty.");
    }
    const blockTimeSec = asNumberOrNull(first.block_time);
    return {
      blockHash: asString(first.hash),
      height: asNumberOrNull(first.block_height) ?? asNumberOrNull(first.block_no),
      slot: asNumberOrNull(first.abs_slot),
      epoch: asNumberOrNull(first.epoch_no),
      blockTimeMs: blockTimeSec !== null ? blockTimeSec * 1000 : null,
      checkedAtMs,
    };
  }

  if (!raw || typeof raw !== "object") {
    throw new Error("Chain provider returned an invalid latest block response.");
  }
  const block = raw as Record<string, unknown>;
  const timeSec = asNumberOrNull(block.time);
  return {
    blockHash: asString(block.hash),
    height: asNumberOrNull(block.height),
    slot: asNumberOrNull(block.slot),
    epoch: asNumberOrNull(block.epoch),
    blockTimeMs: timeSec !== null ? timeSec * 1000 : null,
    checkedAtMs,
  };
}

/**
 * Lazy-load @meshsdk/core and instantiate the matching Mesh provider.
 */
export async function createMeshProvider(plan: ProviderPlan): Promise<MeshChainProvider> {
  const { BlockfrostProvider, KoiosProvider, YaciProvider } = await loadMeshCore();

  switch (plan.transport) {
    case "yaci":
      return new YaciProvider(plan.endpoint);
    case "blockfrost":
      return new BlockfrostProvider(plan.endpoint);
    case "koios":
      return new KoiosProvider(plan.endpoint);
  }
}

export function summarizeProtocolParameters(params: Protocol): ProtocolReadiness {
  return {
    epoch: params.epoch,
    maxTxSize: params.maxTxSize,
    coinsPerUtxoSize: params.coinsPerUtxoSize,
    minFeeA: params.minFeeA,
    minFeeB: params.minFeeB,
    maxTxExMem: params.maxTxExMem,
    maxTxExSteps: params.maxTxExSteps,
  };
}

/**
 * Verify full MeshJS provider read capability (tip + protocol parameters).
 */
export async function verifyMeshProtocolRead(
  plan: ProviderPlan,
): Promise<{ readonly tip: ChainTipSnapshot; readonly protocol: ProtocolReadiness }> {
  const [tip, provider] = await Promise.all([fetchChainTip(plan), createMeshProvider(plan)]);
  const params = await provider.fetchProtocolParameters(tip.epoch ?? Number.NaN);
  return {
    tip,
    protocol: summarizeProtocolParameters(params),
  };
}

/**
 * Safely count UTxOs at an address after verifying the provider is reachable,
 * because Mesh's fetchAddressUTxOs can return [] on provider errors.
 */
export async function fetchAddressUtxoSummary(
  plan: ProviderPlan,
  address: string,
): Promise<{ readonly utxoCount: number; readonly totalLovelace: bigint }> {
  await fetchChainTip(plan);
  const provider = await createMeshProvider(plan);
  const utxos = await provider.fetchAddressUTxOs(address);
  let totalLovelace = 0n;
  for (const utxo of utxos) {
    for (const asset of utxo.output.amount) {
      if (asset.unit === "lovelace") {
        totalLovelace += BigInt(asset.quantity);
      }
    }
  }
  return { utxoCount: utxos.length, totalLovelace };
}
