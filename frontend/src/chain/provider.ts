import type { IFetcher, ISubmitter } from "@meshsdk/core";

import { loadMeshCore } from "../lib/offchain";
import type { ProviderPlan } from "./config";

export const FETCH_TIMEOUT_MS = 10_000;
export const STALE_TIP_THRESHOLD_MS = 3 * 60 * 1000;
export const FUTURE_TIP_SKEW_MS = 2 * 60 * 1000;
export const BLOCKFROST_PAGE_SIZE = 100;
export const MAX_UTXO_PAGES = 50;

const BLOCK_HASH_RE = /^[0-9a-f]{8,64}$/i;
const TX_HASH_RE = /^[0-9a-f]{64}$/i;

export interface ChainTipSnapshot {
  readonly blockHash: string;
  readonly height: number | null;
  readonly slot: number | null;
  readonly epoch: number | null;
  readonly blockTimeMs: number | null;
  readonly checkedAtMs: number;
  readonly isStale?: boolean;
}

export interface FetchChainTipOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export type MeshChainProvider = IFetcher & ISubmitter;

export type WalletCorroborationResult = "verified" | "mismatch" | "unverified" | "skipped-empty";

function asNonNegativeIntOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function asValidatedBlockHash(value: unknown): string {
  if (typeof value !== "string" || !BLOCK_HASH_RE.test(value.trim())) {
    throw new Error("Chain provider returned a malformed block hash.");
  }
  return value.trim().toLowerCase();
}

function buildTipSnapshot(params: {
  readonly plan: ProviderPlan;
  readonly blockHash: string;
  readonly height: number | null;
  readonly slot: number | null;
  readonly epoch: number | null;
  readonly blockTimeSec: number | null;
  readonly checkedAtMs: number;
}): ChainTipSnapshot {
  if (params.height === null && params.slot === null) {
    throw new Error("Chain provider tip response is missing both block height and slot.");
  }
  const blockTimeMs =
    params.blockTimeSec !== null &&
    params.blockTimeSec > 0 &&
    Number.isSafeInteger(params.blockTimeSec * 1000)
      ? params.blockTimeSec * 1000
      : null;

  const isPublicChain = params.plan.kind !== "devnet";
  const isStale =
    isPublicChain &&
    (blockTimeMs === null ||
      params.checkedAtMs - blockTimeMs > STALE_TIP_THRESHOLD_MS ||
      blockTimeMs - params.checkedAtMs > FUTURE_TIP_SKEW_MS);

  return {
    blockHash: params.blockHash,
    height: params.height,
    slot: params.slot,
    epoch: params.epoch,
    blockTimeMs,
    checkedAtMs: params.checkedAtMs,
    ...(isStale ? { isStale: true } : {}),
  };
}

function buildProviderHeaders(
  plan: ProviderPlan,
  extra: Record<string, string> = {},
): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json", ...extra };
  if (plan.kind === "blockfrost-direct") {
    headers.project_id = plan.projectId;
  }
  return headers;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  options: FetchChainTipOptions = {},
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const controller = new AbortController();
  const onCallerAbort = () => controller.abort(options.signal?.reason);
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort(options.signal.reason);
    } else {
      options.signal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }
  const timeoutId = setTimeout(() => {
    controller.abort(new Error("Chain provider request timed out."));
  }, timeoutMs);

  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
    options.signal?.removeEventListener("abort", onCallerAbort);
  }
}

/**
 * Lightweight tip check using fetch() with an AbortController timeout so the
 * landing page can show live chain readiness before loading MeshJS.
 */
export async function fetchChainTip(
  plan: ProviderPlan,
  fetchImpl: typeof fetch = fetch,
  options: FetchChainTipOptions = {},
): Promise<ChainTipSnapshot> {
  const base = plan.endpoint.replace(/\/$/, "");
  const url = plan.transport === "koios" ? `${base}/tip` : `${base}/blocks/latest`;

  const response = await fetchWithTimeout(
    url,
    {
      method: "GET",
      headers: buildProviderHeaders(plan),
    },
    fetchImpl,
    options,
  );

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
    return buildTipSnapshot({
      plan,
      blockHash: asValidatedBlockHash(first.hash),
      height: asNonNegativeIntOrNull(first.block_height) ?? asNonNegativeIntOrNull(first.block_no),
      slot: asNonNegativeIntOrNull(first.abs_slot),
      epoch: asNonNegativeIntOrNull(first.epoch_no),
      blockTimeSec: asNonNegativeIntOrNull(first.block_time),
      checkedAtMs,
    });
  }

  if (!raw || typeof raw !== "object") {
    throw new Error("Chain provider returned an invalid latest block response.");
  }
  const block = raw as Record<string, unknown>;
  return buildTipSnapshot({
    plan,
    blockHash: asValidatedBlockHash(block.hash),
    height: asNonNegativeIntOrNull(block.height),
    slot: asNonNegativeIntOrNull(block.slot),
    epoch: asNonNegativeIntOrNull(block.epoch),
    blockTimeSec: asNonNegativeIntOrNull(block.time),
    checkedAtMs,
  });
}

/**
 * Lazy-load @meshsdk/core and instantiate the matching Mesh provider.
 */
export async function createMeshProvider(plan: ProviderPlan): Promise<MeshChainProvider> {
  const { BlockfrostProvider, KoiosProvider, YaciProvider } = await loadMeshCore();

  if (plan.kind === "blockfrost-direct") {
    return new BlockfrostProvider(plan.projectId);
  }

  switch (plan.transport) {
    case "yaci": {
      class YaciChainProvider extends YaciProvider {
        override async fetchTxInfo(hash: string) {
          const info = await super.fetchTxInfo(hash);
          if (info.validContract !== undefined) return info;
          // Yaci 2.0.7 exposes script validity as "invalid".
          const record: unknown = await this.get(`txs/${hash}`);
          if (
            record !== null && typeof record === "object" &&
            "hash" in record && record.hash === hash &&
            "invalid" in record && typeof record.invalid === "boolean"
          ) {
            return { ...info, validContract: !record.invalid };
          }
          return info;
        }
      }
      return new YaciChainProvider(plan.endpoint);
    }
    case "blockfrost":
      return new BlockfrostProvider(plan.endpoint);
    case "koios":
      return new KoiosProvider(plan.endpoint);
  }
}

export async function fetchDevnetMagic(plan: ProviderPlan, fetchImpl: typeof fetch = fetch): Promise<number> {
  const url = plan.endpoint.replace(/\/$/, "") + "/genesis";
  const response = await fetchWithTimeout(url, { headers: buildProviderHeaders(plan) }, fetchImpl);
  if (!response.ok) {
    throw new Error(`Chain provider returned HTTP ${response.status} while reading the devnet genesis.`);
  }
  const body: unknown = await response.json();
  const magic = body !== null && typeof body === "object" && "network_magic" in body
    ? asNonNegativeIntOrNull(body.network_magic)
    : null;
  if (magic === null) throw new Error("Chain provider returned no network magic for the devnet.");
  return magic;
}

function extractBlockfrostLovelace(rec: Record<string, unknown>): bigint {
  if (!Array.isArray(rec.amount)) {
    throw new Error("Missing amount list in UTxO response.");
  }
  let foundLovelace = false;
  let total = 0n;
  for (const asset of rec.amount) {
    if (
      asset &&
      typeof asset === "object" &&
      (asset as { unit?: unknown }).unit === "lovelace"
    ) {
      const qty = (asset as { quantity?: unknown }).quantity;
      if (typeof qty !== "string" || !/^\d+$/.test(qty)) {
        throw new Error("Invalid lovelace quantity in UTxO response.");
      }
      total += BigInt(qty);
      foundLovelace = true;
    }
  }
  if (!foundLovelace) {
    throw new Error("UTxO response is missing lovelace amount.");
  }
  return total;
}

function outpointKeyForBlockfrost(rec: Record<string, unknown>, fallbackIndex: number): string {
  const txHash =
    typeof rec.tx_hash === "string" && TX_HASH_RE.test(rec.tx_hash.trim())
      ? rec.tx_hash.trim().toLowerCase()
      : null;
  const outputIndex =
    typeof rec.output_index === "number" &&
    Number.isSafeInteger(rec.output_index) &&
    rec.output_index >= 0
      ? rec.output_index
      : typeof rec.tx_index === "number" &&
          Number.isSafeInteger(rec.tx_index) &&
          rec.tx_index >= 0
        ? rec.tx_index
        : null;
  if (txHash !== null && outputIndex !== null) {
    return `${txHash}#${outputIndex}`;
  }
  return `row#${fallbackIndex}`;
}

/**
 * Paginate address UTxOs directly with strict HTTP error handling and unique
 * outpoint deduplication so balances past 100 UTxOs are never truncated or
 * double-counted.
 */
export async function fetchAddressUtxoSummary(
  plan: ProviderPlan,
  address: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ readonly utxoCount: number; readonly totalLovelace: bigint }> {
  const cleanAddr = address.trim();
  if (!/^[A-Za-z0-9_]{20,160}$/.test(cleanAddr)) {
    throw new Error("Invalid Cardano address format.");
  }

  const base = plan.endpoint.replace(/\/$/, "");
  const seenOutpoints = new Set<string>();
  let totalLovelace = 0n;

  if (plan.transport === "koios") {
    const response = await fetchWithTimeout(
      `${base}/address_utxos`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ _addresses: [cleanAddr] }),
      },
      fetchImpl,
    );

    if (!response.ok) {
      throw new Error(`Chain provider returned HTTP ${response.status} while reading UTxOs.`);
    }

    const raw: unknown = await response.json();
    if (!Array.isArray(raw)) {
      throw new Error("Chain provider returned an invalid UTxO list.");
    }

    raw.forEach((item, idx) => {
      if (!item || typeof item !== "object") {
        throw new Error("Invalid UTxO entry in Koios response.");
      }
      const rec = item as Record<string, unknown>;
      const key = outpointKeyForBlockfrost(rec, idx);
      if (seenOutpoints.has(key)) return;
      const val =
        typeof rec.value === "string" && /^\d+$/.test(rec.value) ? BigInt(rec.value) : null;
      if (val === null) throw new Error("Invalid lovelace quantity in Koios UTxO response.");
      seenOutpoints.add(key);
      totalLovelace += val;
    });

    return { utxoCount: seenOutpoints.size, totalLovelace };
  }

  // Blockfrost / Demeter / Yaci paginated fetch (100 items per page).
  let rowSeq = 0;
  for (let page = 1; page <= MAX_UTXO_PAGES; page += 1) {
    const url = `${base}/addresses/${encodeURIComponent(cleanAddr)}/utxos?count=${BLOCKFROST_PAGE_SIZE}&page=${page}`;
    const response = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: buildProviderHeaders(plan),
      },
      fetchImpl,
    );

    if (response.status === 404) {
      break;
    }
    if (!response.ok) {
      throw new Error(`Chain provider returned HTTP ${response.status} while reading UTxOs.`);
    }

    const raw: unknown = await response.json();
    if (!Array.isArray(raw)) {
      throw new Error("Chain provider returned an invalid UTxO list.");
    }

    let addedOnPage = 0;
    for (const item of raw) {
      if (!item || typeof item !== "object") {
        throw new Error("Invalid UTxO entry in chain provider response.");
      }
      const rec = item as Record<string, unknown>;
      const key = outpointKeyForBlockfrost(rec, rowSeq++);
      if (seenOutpoints.has(key)) continue;
      const lovelace = extractBlockfrostLovelace(rec);
      seenOutpoints.add(key);
      totalLovelace += lovelace;
      addedOnPage += 1;
    }

    if (raw.length < BLOCKFROST_PAGE_SIZE || addedOnPage === 0) {
      break;
    }
  }

  return { utxoCount: seenOutpoints.size, totalLovelace };
}

/**
 * Corroborate at least one wallet-local UTxO outpoint (`txHash#outputIndex`)
 * against the active chain provider when a testnet wallet does not expose
 * CIP-142 `networkMagic` (catches Preview wallets connected to a Preprod app).
 */
export async function corroborateWalletUtxosOnProvider(
  plan: ProviderPlan,
  utxoOutpoints: readonly string[],
  fetchImpl: typeof fetch = fetch,
): Promise<WalletCorroborationResult> {
  const candidates: { txHash: string; outputIndex: number; ref: string }[] = [];
  const seenRefs = new Set<string>();
  for (const raw of utxoOutpoints) {
    const parts = raw.trim().toLowerCase().split("#");
    const txHash = parts[0] ?? "";
    const idx = Number.parseInt(parts[1] ?? "", 10);
    if (!TX_HASH_RE.test(txHash) || !Number.isSafeInteger(idx) || idx < 0) continue;
    const ref = `${txHash}#${idx}`;
    if (seenRefs.has(ref)) continue;
    seenRefs.add(ref);
    candidates.push({ txHash, outputIndex: idx, ref });
    if (candidates.length >= 3) break;
  }

  if (candidates.length === 0) return "skipped-empty";

  const base = plan.endpoint.replace(/\/$/, "");

  if (plan.transport === "koios") {
    try {
      const response = await fetchWithTimeout(
        `${base}/utxo_info`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ _utxo_refs: candidates.map((c) => c.ref) }),
        },
        fetchImpl,
      );
      if (!response.ok) return "unverified";
      const raw: unknown = await response.json();
      if (!Array.isArray(raw)) return "unverified";
      if (raw.length === 0) return "mismatch";
      const match = raw.some((row: unknown) => {
        if (
          row === null || typeof row !== "object" ||
          !("tx_hash" in row) || typeof row.tx_hash !== "string" ||
          !("tx_index" in row) || ("is_spent" in row && row.is_spent === true)
        ) return false;
        const index = asNonNegativeIntOrNull(row.tx_index);
        return index !== null && seenRefs.has(`${row.tx_hash.toLowerCase()}#${index}`);
      });
      return match ? "verified" : "unverified";
    } catch {
      return "unverified";
    }
  }

  let confirmedMissing = 0;
  for (const candidate of candidates) {
    try {
      const response = await fetchWithTimeout(
        `${base}/txs/${candidate.txHash}/utxos`,
        {
          method: "GET",
          headers: buildProviderHeaders(plan),
        },
        fetchImpl,
      );
      if (response.ok) {
        const raw: unknown = await response.json();
        if (
          raw === null || typeof raw !== "object" ||
          !("hash" in raw) || typeof raw.hash !== "string" ||
          raw.hash.toLowerCase() !== candidate.txHash ||
          !("outputs" in raw) || !Array.isArray(raw.outputs)
        ) continue;
        const match = raw.outputs.some((output: unknown) =>
          output !== null && typeof output === "object" &&
          "output_index" in output && output.output_index === candidate.outputIndex &&
          !("consumed_by_tx" in output && typeof output.consumed_by_tx === "string")
        );
        if (match) return "verified";
        confirmedMissing += 1;
        continue;
      }
      if (response.status === 404) {
        confirmedMissing += 1;
        continue;
      }
    } catch {
      // Another wallet outpoint may still be confirmed by the provider.
    }
  }

  return confirmedMissing === candidates.length ? "mismatch" : "unverified";
}
