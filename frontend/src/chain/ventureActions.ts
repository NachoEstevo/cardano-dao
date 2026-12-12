import type {
  LiveVenture, Position, Rules, VentureAction, VentureProtocol, VentureTerms,
} from "cardao-build-off-chain";

import { loadMeshCore } from "../lib/offchain";
import type { TxLifecycleState, TxSummary } from "../ui/TxStatus";
import type { ConnectedWalletSession } from "../wallet/cip30";
import type { ProviderPlan } from "./config";
import { formatAda } from "./format";
import {
  currentMemberState, MemberReviewError as VentureReviewError, memberTransactionError, memberWalletProblem,
  ownsPaymentKey, reviewMemberWallet, signMemberTx,
} from "./memberWallet";
import { loadCampaignChain } from "./protocol";

export type VentureRequest =
  | { action: "open"; terms: VentureTerms }
  | (VentureAction & { live: LiveVenture });

export { ownsPaymentKey as ventureOwnsKey, VentureReviewError };

export function ventureError(error: unknown) {
  return memberTransactionError(error, "project");
}

export function ventureWalletProblem(plan: ProviderPlan, session: ConnectedWalletSession | null) {
  return memberWalletProblem("Project", plan, session);
}

/** Reject ambiguous bytes and invisible controls without changing the signed text.
 * A line feed is allowed for a multiline brief. */
export function safeVentureText(value: string, rawHex?: string): boolean {
  return rawHex === undefined && !!value.trim() &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/u.test(value.replaceAll("\n", ""));
}

export function safeVentureTerms(terms: VentureTerms): boolean {
  return safeVentureText(terms.title, terms.titleHex) && safeVentureText(terms.brief, terms.briefHex) &&
    safeVentureText(terms.offer, terms.offerHex);
}

type Chain = Awaited<ReturnType<typeof loadCampaignChain>>;

/** Validate the exact role and terms before the builder requests payer inputs.
 * Unsafe public text must not prevent a NO vote or the return of locked funds. */
async function preflight(
  request: VentureRequest, lib: Chain["offchain"], now: number, rules: Rules | undefined,
): Promise<{ signer: string | null; position?: Position }> {
  const { deserializeAddress } = await loadMeshCore();
  const paymentKey = (address: string) => deserializeAddress(address).pubKeyHash;
  const terms = request.action === "open" ? request.terms : request.live.venture.terms;
  if (request.action !== "resolve" && request.action !== "settle" &&
      (request.action !== "vote" || request.approve)) {
    const state = request.action === "open" ? null : request.live.venture;
    if (!safeVentureTerms(terms) ||
        (state?.evidence != null && !safeVentureText(state.evidence, state.evidenceHex)) ||
        (request.action === "deliver" && !safeVentureText(request.evidence))) {
      throw new VentureReviewError("The project contains hidden characters or unreadable text. Check the original terms and evidence.");
    }
  }

  // Only local SDK validation errors may be shown verbatim.
  try {
    switch (request.action) {
      case "open":
        if (!rules) throw new VentureReviewError("Refresh Settings before opening a project.");
        lib.openVenture(terms, rules, now, now + 1);
        return { signer: paymentKey(terms.developer) };
      case "back":
        lib.backVenture(request.live.venture, request.refundTo, request.units, now + 1);
        return { signer: paymentKey(request.refundTo) };
      case "deliver":
        lib.deliverVenture(request.live.venture, request.evidence, now + 1);
        return { signer: paymentKey(terms.developer) };
      case "vote": {
        const v = request.live.venture;
        const next = lib.voteOnVenture(v, request.voter, request.approve, now + 1);
        const signer = next.ballots[0]!.voter;
        if (v.ballots.some(b => b.voter === signer && b.approve === request.approve)) {
          throw new VentureReviewError("That vote is already recorded for this key.");
        }
        const position = v.positions.find(p => paymentKey(p.refundTo) === signer);
        if (!position) throw new VentureReviewError("Select a key that backed this project.");
        return { signer, position };
      }
      case "resolve":
        lib.resolveVenture(request.live.venture, now, now + 1);
        return { signer: null };
      case "buy":
        lib.buyFromVenture(request.live.venture, now + 1);
        if (!/^[a-f0-9]{56}$/i.test(request.buyer)) throw new VentureReviewError("Select a buyer payment key.");
        return { signer: request.buyer.toLowerCase() };
      case "settle":
        lib.venturePayouts(request.live.venture, now);
        return { signer: null };
    }
  } catch (error) {
    if (error instanceof Error) throw new VentureReviewError(error.message);
    throw error;
  }
}

function describe(request: VentureRequest, gross: bigint): TxSummary {
  switch (request.action) {
    case "open": return { what: formatAda(gross), to: "the new project reserve" };
    case "back": return { what: formatAda(gross), to: "the project" };
    case "deliver": return { what: "Public evidence", to: "the project" };
    case "vote": return { what: request.approve ? "Yes vote" : "No vote", to: "the project" };
    case "resolve": return { what: "Project decision", to: "the listed recipients" };
    case "buy": return { what: formatAda(gross), to: "the developer and sales pool" };
    case "settle": return { what: "Final payouts", to: "the listed recipients" };
  }
}

export async function prepareVentureTx(
  request: VentureRequest, protocol: VentureProtocol, plan: ProviderPlan, session: ConnectedWalletSession,
) {
  const problem = ventureWalletProblem(plan, session);
  if (problem) throw new VentureReviewError(problem);
  const chain = await loadCampaignChain(plan, session);
  const { offchain, provider, network } = chain;
  const { now, settingsUtxo, rules } = await currentMemberState(request, protocol, plan, chain);
  const { signer, position } = await preflight(request, offchain, now, rules);
  if (signer !== null && !ownsPaymentKey(session, signer)) {
    throw new VentureReviewError("Connect the wallet that holds the payment key for this action.");
  }
  const ctx = {
    network, protocol, provider, payer: session.api, now,
    referenceScriptHint: offchain.getDeployment("preprod")?.venture?.referenceScript,
  };
  const tx = request.action === "open"
    ? await offchain.buildOpenVentureTx({ ...ctx, terms: request.terms, settingsUtxo })
    : await offchain.buildVentureTx({ ...ctx, ...request });
  const { amounts, spend } = await reviewMemberWallet(session, tx, request.action === "open" ? null : request.live);
  // An HD wallet can pay the fee with other inputs. Only the named buyer
  // may be a required signer for the service receipt.
  if (signer === null ? spend.paymentKeys.length !== 0 :
      spend.paymentKeys.length !== 1 || spend.paymentKeys[0] !== signer) {
    throw new VentureReviewError("The required signing keys differ from your selection. Refresh the project.");
  }
  const { purchase } = tx.summary;
  if (request.action === "buy" && (!purchase || purchase.buyer !== signer ||
      purchase.price !== request.live.venture.terms.price || purchase.price !== amounts.gross)) {
    throw new VentureReviewError("The buyer or price has changed. Review the purchase again.");
  }
  const reserve = request.action === "open" ? offchain.VENTURE_RESERVE : 0n;
  return {
    request, tx, chain, protocol, plan, session, settingsUtxo, amounts, spend, position,
    summary: describe(request, amounts.gross), payment: amounts.gross - reserve, reserve,
  };
}

export type VentureQuote = Awaited<ReturnType<typeof prepareVentureTx>>;

export async function signVentureTx(
  quote: VentureQuote, isCurrent: () => boolean, report: (state: TxLifecycleState) => void,
) {
  const { request, chain, protocol, plan, settingsUtxo } = quote;
  return signMemberTx(quote, async () => (await currentMemberState(request, protocol, plan, chain, settingsUtxo)).now,
    isCurrent, report);
}
