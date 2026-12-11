import type { ProviderPlan } from "./config";

const TX_HASH_RE = /^[0-9a-f]{64}$/i;

/** Public explorer page for a transaction. A local devnet has none. */
export function explorerTxUrl(
  plan: Pick<ProviderPlan, "kind" | "network">,
  txHash: string,
): string | null {
  if (plan.kind === "devnet" || !TX_HASH_RE.test(txHash)) return null;
  const host = plan.network === "mainnet" ? "cardanoscan.io" : `${plan.network}.cardanoscan.io`;
  return `https://${host}/transaction/${txHash.toLowerCase()}`;
}
