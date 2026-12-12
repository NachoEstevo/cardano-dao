import type { core } from "@meshsdk/core";
import { type Campaign, MAX_EVIDENCE_BYTES, paymentSplit, unitsLeft } from "./campaign.js";
import { utf8ToHex } from "./datum.js";

type PaymentBody = ReturnType<core.TransactionBody["toCore"]>;

/** An inline integer zero is still a datum. Check presence, not truthiness. */
export function isAdaPayout(out: PaymentBody["outputs"][number] | undefined, address: string) {
  return !!out && out.address === address && !out.value.assets?.size &&
    out.datum === undefined && out.datumHash === undefined && out.scriptReference === undefined;
}

/** Check the same signer, evidence and output rules for a closed campaign and a club's source snapshot.
 * The caller verifies the transaction body hash and signatures before passing the verified key set. */
export function verifyPaymentProof(
  campaign: Campaign, milestone: number, evidenceHex: string,
  body: PaymentBody, verified: ReadonlySet<string>,
) {
  const { terms, evidence } = campaign;
  const notes = campaign.evidenceHex ?? evidence.map(utf8ToHex);
  if (!Number.isInteger(milestone) || milestone <= 0 || milestone > notes.length + 1 ||
      !evidenceHex || evidenceHex.length > 2 * MAX_EVIDENCE_BYTES) {
    throw new Error("Missing payment evidence.");
  }
  if ((milestone <= notes.length && notes[milestone - 1] !== evidenceHex) ||
      notes.slice(0, milestone - 1).includes(evidenceHex)) {
    throw new Error("Payment evidence does not match the campaign history.");
  }
  const split = paymentSplit({ ...campaign, evidence: evidence.slice(0, milestone - 1) });
  const pays = (i: number, address: string, amount: bigint) => {
    const out = body.outputs[i];
    return isAdaPayout(out, address) && out.value.coins === amount;
  };
  if (!split || unitsLeft(campaign) !== 0 || !pays(1, terms.developer, split.developer) ||
      (split.fee && !pays(2, terms.feeTo, split.fee))) throw new Error("Unexpected milestone payment.");
  const required = new Set<string>(body.requiredExtraSignatures ?? []);
  const verifiedApprovers = [...required].filter(k => terms.approvers.includes(k) && verified.has(k)).length;
  if (verifiedApprovers < terms.quorum || [...required].some(k => !verified.has(k))) {
    throw new Error("Missing or invalid payment approval.");
  }
  return { developer: split.developer, protocolFee: split.fee, verifiedApprovers };
}
