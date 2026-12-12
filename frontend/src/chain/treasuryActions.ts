import type {
  LiveTreasury, TreasuryAction, TreasuryProtocol, TreasuryTerms,
} from "cardao-build-off-chain";

import type { TxLifecycleState, TxSummary } from "../ui/TxStatus";
import type { ConnectedWalletSession } from "../wallet/cip30";
import type { ProviderPlan } from "./config";
import { formatAda } from "./format";
import {
  currentMemberState, MemberReviewError as TreasuryReviewError, memberTransactionError, memberWalletProblem,
  ownsPaymentKey, reviewMemberWallet, signMemberTx,
} from "./memberWallet";
import { loadCampaignChain } from "./protocol";

export type TreasuryRequest =
  | { action: "open"; terms: TreasuryTerms }
  | (TreasuryAction & { live: LiveTreasury });

export { ownsPaymentKey as treasuryOwnsKey, TreasuryReviewError };

export function treasuryError(error: unknown) {
  return memberTransactionError(error, "treasury");
}

export function treasuryWalletProblem(plan: ProviderPlan, session: ConnectedWalletSession | null) {
  return memberWalletProblem("Treasury", plan, session);
}

type Chain = Awaited<ReturnType<typeof loadCampaignChain>>;

/** Validate locally against the tip before asking the wallet for inputs.
 * The builder still rounds the final validity interval to slots. */
function preflight(request: TreasuryRequest, lib: Chain["offchain"], now: number) {
  try {
    switch (request.action) {
      case "open": return lib.openTreasury(request.terms, now, now + 1).joined[0];
      case "join": return lib.joinTreasury(request.live.treasury, request.member, now + 1).joined[0];
      case "propose":
        return lib.proposeInvoice(request.live.treasury, request.invoice, now, now + 1).proposers[0];
      case "vote": {
        const t = request.live.treasury;
        const next = lib.voteOnInvoice(t, request.voter, request.approve, now + 1);
        const voter = next.pending!.ballots[0]!.voter;
        if (t.pending?.ballots.some(b => b.voter === voter && b.approve === request.approve)) {
          throw new TreasuryReviewError("That vote is already recorded for this key.");
        }
        return voter;
      }
      case "buy": lib.buyFromTreasury(request.live.treasury, now + 1); break;
      case "resolve": lib.resolveInvoice(request.live.treasury, now); break;
      case "settle": lib.treasuryPayouts(request.live.treasury, now); break;
    }
  } catch (error) {
    if (error instanceof Error) throw new TreasuryReviewError(error.message);
    throw error;
  }
}

function describe(request: TreasuryRequest, payment: bigint): TxSummary {
  switch (request.action) {
    case "open": return { what: formatAda(payment), to: "the new treasury" };
    case "join":
    case "buy": return { what: formatAda(payment), to: "the treasury" };
    case "propose": return { what: "Invoice proposal", to: "the treasury" };
    case "vote": return { what: request.approve ? "Yes vote" : "No vote", to: "the treasury" };
    case "resolve": return { what: "Invoice decision", to: "the treasury" };
    case "settle": return { what: "Final payouts", to: "the listed members" };
  }
}

export async function prepareTreasuryTx(
  request: TreasuryRequest, protocol: TreasuryProtocol, plan: ProviderPlan, session: ConnectedWalletSession,
) {
  const problem = treasuryWalletProblem(plan, session);
  if (problem) throw new TreasuryReviewError(problem);
  const chain = await loadCampaignChain(plan, session);
  const { offchain, provider, network } = chain;
  const { now, settingsUtxo } = await currentMemberState(request, protocol, plan, chain);
  const signer = preflight(request, offchain, now);
  if (signer && !ownsPaymentKey(session, signer)) {
    throw new TreasuryReviewError("Connect the wallet that holds the selected member’s payment key.");
  }
  const ctx = {
    network, protocol, provider, payer: session.api, now,
    referenceScriptHint: offchain.getDeployment("preprod")?.treasury?.referenceScript,
  };
  const tx = request.action === "open"
    ? await offchain.buildOpenTreasuryTx({ ...ctx, terms: request.terms, settingsUtxo })
    : await offchain.buildTreasuryTx({ ...ctx, ...request });
  const reserve = request.action === "open" ? offchain.TREASURY_RESERVE : 0n;
  const { amounts, spend } = await reviewMemberWallet(session, tx, request.action === "open" ? null : request.live);
  const summary = describe(request, amounts.gross);
  return {
    request, tx, chain, protocol, plan, session, settingsUtxo, summary, amounts, spend,
    payment: amounts.gross - reserve, reserve,
  };
}

export type TreasuryQuote = Awaited<ReturnType<typeof prepareTreasuryTx>>;

export async function signTreasuryTx(
  quote: TreasuryQuote, isCurrent: () => boolean, report: (state: TxLifecycleState) => void,
) {
  const { request, chain, protocol, plan, settingsUtxo } = quote;
  return signMemberTx(quote, async () => (await currentMemberState(request, protocol, plan, chain, settingsUtxo)).now,
    isCurrent, report);
}
