import type { UTxO } from "@meshsdk/core";
import type {
  LiveTreasury, TreasuryAction, TreasuryProtocol, TreasuryTerms,
} from "cardao-build-off-chain";

import type { TxLifecycleState, TxSummary } from "../ui/TxStatus";
import type { ConnectedWalletSession } from "../wallet/cip30";
import { mapChainError, type MappedError } from "../wallet/errors";
import type { ProviderPlan } from "./config";
import { formatAda } from "./format";
import { MemberReviewError, memberWalletProblem, ownsPaymentKey, reviewMemberWallet, signMemberTx } from "./memberWallet";
import { loadCampaignChain } from "./protocol";
import { fetchChainTip } from "./provider";

export type TreasuryRequest =
  | { action: "open"; terms: TreasuryTerms }
  | (TreasuryAction & { live: LiveTreasury });

export { ownsPaymentKey as treasuryOwnsKey };

/** Only local form and protocol validation can supply text to this error. */
export class TreasuryReviewError extends MemberReviewError {}

export function treasuryError(error: unknown): MappedError {
  if (error instanceof MemberReviewError) return {
    kind: "unknown", title: "Could not prepare the treasury transaction",
    message: error.message, action: "Review the details before trying again.",
  };
  const mapped = mapChainError(error);
  return mapped.kind === "collateral-warning"
    ? { ...mapped, message: "Your wallet’s collateral failed a safety check." }
    : mapped;
}

export function treasuryWalletProblem(plan: ProviderPlan, session: ConnectedWalletSession | null) {
  return memberWalletProblem("Treasury", plan, session);
}

type Chain = Awaited<ReturnType<typeof loadCampaignChain>>;

function changed(): never {
  throw Object.assign(new Error("The reviewed output has changed."), { code: "UTXO_NOT_FOUND" });
}

function sameOutput(a: UTxO, b: UTxO) {
  return a.input.txHash === b.input.txHash && a.input.outputIndex === b.input.outputIndex &&
    a.output.plutusData === b.output.plutusData;
}

async function currentState(
  request: TreasuryRequest, protocol: TreasuryProtocol, plan: ProviderPlan, chain: Chain, reviewedSettings?: UTxO,
) {
  const { offchain, provider } = chain;
  const [tip, current] = await Promise.all([
    fetchChainTip(plan),
    request.action === "open"
      ? offchain.findSettingsUtxo(provider, protocol.settings)
      : offchain.getTreasury(provider, protocol, request.live.id),
  ]);
  if (tip.isStale || tip.blockTimeMs === null) {
    throw new TreasuryReviewError("No recent Preprod block is available. Refresh or switch providers.");
  }
  const now = tip.blockTimeMs;
  // Settings is a reference input only for opening. Updating it must never block payouts.
  if (request.action === "open") {
    if (!current || !("output" in current) || !current.output.plutusData) {
      throw new TreasuryReviewError("A confirmed Settings output is required to open a treasury.");
    }
    if (reviewedSettings && !sameOutput(reviewedSettings, current)) changed();
    if (!offchain.decodeSettings(current.output.plutusData, 0).state.rules.open) {
      throw new TreasuryReviewError("New treasuries are paused. Existing groups can still settle.");
    }
    return { now, settingsUtxo: current };
  }
  const { live } = request;
  if (!current || !("utxo" in current) || current.unit !== live.unit || current.lovelace !== live.lovelace ||
      !sameOutput(current.utxo, live.utxo)) changed();
  return { now, settingsUtxo: undefined };
}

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
  const { now, settingsUtxo } = await currentState(request, protocol, plan, chain);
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
  return { request, tx, chain, protocol, plan, session, settingsUtxo, summary, payment: amounts.gross - reserve, reserve, amounts, spend };
}

export type TreasuryQuote = Awaited<ReturnType<typeof prepareTreasuryTx>>;

export async function signTreasuryTx(
  quote: TreasuryQuote, isCurrent: () => boolean, report: (state: TxLifecycleState) => void,
) {
  const { request, chain, protocol, plan, settingsUtxo } = quote;
  return signMemberTx(quote, async () => (await currentState(request, protocol, plan, chain, settingsUtxo)).now,
    isCurrent, report);
}
