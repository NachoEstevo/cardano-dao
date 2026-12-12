import { type IFetcher, type NetworkInput, networkConfig, type TxBuilder, type UTxO } from "@meshsdk/core";
import type { StateScript } from "./protocol.js";
import { fetchAddressUtxosChecked } from "./settings.js";

/** Shared by joint launches and member contracts on Preprod and the local test ledger. */
export function ensureTestDeployment(protocol: StateScript, network: NetworkInput, builder?: TxBuilder) {
  const config = networkConfig(network);
  if (config.networkId !== 0 || protocol.networkId !== 0 ||
      !(config.name === "devnet" || (config.name === "preprod" && config.magic === 1))) {
    throw new Error("This action is available on Cardano Preprod and local devnet only.");
  }
  if (builder && (builder.network.name !== config.name || builder.network.magic !== config.magic ||
      builder.network.networkId !== config.networkId)) {
    throw new Error("The transaction builder is configured for a different network.");
  }
  return config;
}

/** Skip tokenless publications. A claimed state token with a malformed datum or
 * value is an error, since hiding it could make a live contract look closed. */
export async function listMemberStates<P extends StateScript, T extends { id: string }>(
  provider: IFetcher, protocol: P, requested: string | undefined,
  kind: "club" | "treasury" | "venture", parse: (utxo: UTxO, protocol: P) => T | null,
): Promise<T[]> {
  const id = requested?.toLowerCase();
  if (id !== undefined && !/^[a-f0-9]{64}$/.test(id)) throw new Error(`Invalid ${kind} ID.`);
  const unit = id ? protocol.policyId + id : undefined;
  const outputs = await fetchAddressUtxosChecked(provider, protocol.address, unit);
  const seen = new Set<string>();
  const states: T[] = [];
  for (const utxo of outputs) {
    const key = `${utxo.input.txHash.toLowerCase()}#${utxo.input.outputIndex}`;
    if (seen.has(key)) throw new Error(`Duplicate ${kind} outpoint from provider.`);
    seen.add(key);
    const hasToken = utxo.output.amount.some(a => unit
      ? a.unit.toLowerCase() === unit
      : a.unit.toLowerCase().startsWith(protocol.policyId));
    if (!hasToken) continue;
    const parsed = parse(utxo, protocol);
    if (!parsed) throw new Error(`Unverifiable ${kind} output. Check the provider.`);
    if (seen.has(parsed.id)) throw new Error(`Multiple outputs claim the same ${kind} token.`);
    seen.add(parsed.id);
    states.push(parsed);
  }
  return states;
}
