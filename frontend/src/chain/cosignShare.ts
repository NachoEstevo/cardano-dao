import type { BuiltCampaignTx } from "cardao-build-off-chain";
import { resolveCosignNetwork } from "../components/campaign/campaignViewModel";
import type { ProviderPlan } from "./config";
import { loadOffChainLibrary } from "../lib/offchain";

/** Only share the original transaction once the payer has signed every funding input. */
export async function campaignShare(
  tx: BuiltCampaignTx, witness: string, keys: readonly string[], plan: ProviderPlan,
) {
  const lib = await loadOffChainLibrary();
  const cbor = await lib.acceptFeePayerWitness(tx.built, witness);
  const status = await lib.missingApprovers({ tx: cbor, approvers: keys });
  const network = resolveCosignNetwork(plan.network, plan.kind === "devnet");
  const envelopeJson = lib.encodeCosignEnvelope({ v: 1, network, cbor });
  let fragment: string | null = null;
  try {
    fragment = lib.encodeCosignFragment(cbor);
  } catch {
    // Full transactions with inline scripts may need the JSON file.
  }
  return {
    txHash: tx.txHash,
    validUntilMs: tx.summary.validUntil,
    envelopeJson, fragment,
    fragmentError: fragment ? null : "This transaction is too large for a URL.",
    requiredApprovers: status.required,
    signedApprovers: status.signed,
    missingApprovers: status.missing,
  };
}

export type CosignShareBundle = Awaited<ReturnType<typeof campaignShare>>;
