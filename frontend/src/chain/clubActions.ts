import type {
  BuiltClubTx, ClubAction, ClubOffer, ClubProtocol, LiveCampaign, LiveClub,
} from "cardao-build-off-chain";

import { loadMeshCore, loadOffChainLibrary } from "../lib/offchain";
import type { TxLifecycleState, TxSummary } from "../ui/TxStatus";
import type { ConnectedWalletSession } from "../wallet/cip30";
import { mapChainError, type MappedError } from "../wallet/errors";
import { clubSummary } from "./clubs";
import type { ProviderPlan } from "./config";
import { formatAda, parseAdaToLovelace, parseUtcDateTimeLocal, sanitizeOnChainText } from "./format";
import { MemberReviewError, memberWalletProblem, ownsPaymentKey, reviewMemberWallet, signMemberTx } from "./memberWallet";
import { loadCampaignChain } from "./protocol";
import { fetchChainTip } from "./provider";

export type ClubRequest =
  | { action: "open"; source: LiveCampaign; terms: ClubOffer }
  | (ClubAction & { live: LiveClub });

/** Only messages from local checks are safe to show verbatim. */
class ClubReviewError extends MemberReviewError {}

export function clubError(error: unknown): MappedError {
  if (!(error instanceof MemberReviewError)) return mapChainError(error);
  return {
    kind: "unknown", title: "Could not prepare the club transaction",
    message: error.message, action: "Review the details before trying again.",
  };
}

export function readClubOffer(form: FormData): ClubOffer {
  const text = (field: string) => String(form.get(field) ?? "").trim();
  const amount = (field: string) => {
    const raw = text(field);
    const value = raw.includes(",") ? null : parseAdaToLovelace(raw);
    if (value === null || value <= 0n) {
      throw new ClubReviewError("Use positive tADA amounts with a decimal point and up to six decimal places.");
    }
    return value;
  };
  const salesClose = parseUtcDateTimeLocal(text("salesClose"));
  const voteClose = parseUtcDateTimeLocal(text("voteClose"));
  if (salesClose === null || voteClose === null) {
    throw new ClubReviewError("Enter the date and time in UTC for both deadlines.");
  }
  const offer = text("offer");
  const proposal = text("proposal");
  if (!offer || !proposal || offer !== sanitizeOnChainText(offer) || proposal !== sanitizeOnChainText(proposal)) {
    throw new ClubReviewError("Enter an offer and a proposal without control characters.");
  }
  return {
    offer, proposal, price: amount("price"), perSale: amount("perSale"),
    grant: amount("grant"), beneficiary: text("beneficiary"), salesClose, voteClose,
  };
}

export function clubWalletProblem(plan: ProviderPlan, session: ConnectedWalletSession | null) {
  return memberWalletProblem("Club", plan, session);
}

export async function clubOpeningAccess(source: LiveCampaign, session: ConnectedWalletSession | null) {
  const { campaign } = source;
  const lib = await loadOffChainLibrary();
  const next = lib.nextMilestone(campaign);
  const members = campaign.positions;
  if (!next || !lib.paidCount(campaign) || lib.unitsLeft(campaign) !== 0 ||
      members.length < 2 || members.length > 8 || lib.unitsSold(campaign) > 1_000_000_000) return null;
  const { deserializeAddress } = await loadMeshCore();
  const developer = deserializeAddress(campaign.terms.developer).pubKeyHash;
  const keys = members.map(m => deserializeAddress(m.refundTo).pubKeyHash);
  if (new Set([developer, ...keys]).size !== members.length + 1) return null;
  return { developer: ownsPaymentKey(session, developer), deadline: next.deadline, reserve: lib.CLUB_RESERVE };
}

export async function clubVotingAccess(live: LiveClub, session: ConnectedWalletSession | null) {
  const { decision, members } = await clubSummary(live.club);
  return { funded: decision.funded, voters: members.filter(m => ownsPaymentKey(session, m.key)) };
}

type Chain = Awaited<ReturnType<typeof loadCampaignChain>>;

/** The page, quote and signature must all refer to the same immutable output. */
async function currentState(
  request: ClubRequest, protocol: ClubProtocol, plan: ProviderPlan, chain: Chain,
) {
  const { offchain, provider } = chain;
  const expected = request.action === "open" ? request.source : request.live;
  const [current, tip] = await Promise.all([
    request.action === "open"
      ? offchain.getCampaign(provider, protocol.campaign, expected.id)
      : offchain.getClub(provider, protocol, expected.id),
    fetchChainTip(plan),
  ]);
  if (!current || current.unit !== expected.unit || current.lovelace !== expected.lovelace ||
      current.utxo.input.txHash !== expected.utxo.input.txHash ||
      current.utxo.input.outputIndex !== expected.utxo.input.outputIndex ||
      current.utxo.output.plutusData !== expected.utxo.output.plutusData) {
    throw Object.assign(new Error("The reviewed output has changed."), { code: "UTXO_NOT_FOUND" });
  }
  if (tip.isStale || tip.blockTimeMs === null) {
    throw new ClubReviewError("The provider has no recent Preprod block. Refresh the page or switch providers.");
  }
  return tip.blockTimeMs;
}

function describe(request: ClubRequest): TxSummary {
  switch (request.action) {
    case "open": return { what: "Club reserve", to: "the new club" };
    case "buy": return { what: formatAda(request.live.club.terms.price), to: "the seller and club" };
    case "vote": return { what: request.approve ? "Yes vote" : "No vote", to: "the club" };
    case "settle": return { what: "Club settlement", to: "the listed recipients" };
  }
}

export async function prepareClubTx(
  request: ClubRequest, protocol: ClubProtocol, plan: ProviderPlan, session: ConnectedWalletSession,
) {
  const problem = clubWalletProblem(plan, session);
  if (problem) throw new ClubReviewError(problem);
  if (request.action === "open" && !(await clubOpeningAccess(request.source, session))?.developer) {
    throw new ClubReviewError("Only this campaign's developer can open a club.");
  }
  if (request.action === "vote") {
    const { funded, voters } = await clubVotingAccess(request.live, session);
    const member = voters.find(m => m.key === request.voter);
    if (!funded || !member || member.ballot === request.approve) {
      throw new ClubReviewError("Choose an eligible member key and a new vote.");
    }
  }
  const chain = await loadCampaignChain(plan, session);
  const { offchain, provider, network } = chain;
  const now = await currentState(request, protocol, plan, chain);
  const ctx = {
    network, protocol, provider, payer: session.api, now,
    referenceScriptHint: offchain.getDeployment("preprod")?.club?.referenceScript,
  };
  let tx: BuiltClubTx;
  if (request.action === "open") {
    // Surface local terms validation before requesting any payer inputs.
    try {
      offchain.openClub(request.source, request.terms, now, now + 1);
    } catch (error) {
      if (error instanceof Error) throw new ClubReviewError(error.message);
      throw error;
    }
    tx = await offchain.buildOpenClubTx({ ...ctx, source: request.source, terms: request.terms });
  } else {
    const { salesClose, voteClose } = request.live.club.terms;
    if ((request.action === "vote" && now < salesClose) || (request.action === "settle" && now < voteClose)) {
      throw new ClubReviewError("The latest block is still before the deadline. Wait for the next block.");
    }
    tx = await offchain.buildClubTx({ ...ctx, ...request });
  }
  const { amounts, spend } = await reviewMemberWallet(session, tx, request.action === "open" ? null : request.live);
  return { request, tx, chain, protocol, plan, session, summary: describe(request), amounts, spend };
}

export type ClubQuote = Awaited<ReturnType<typeof prepareClubTx>>;

export async function signClubTx(
  quote: ClubQuote, isCurrent: () => boolean, report: (state: TxLifecycleState) => void,
) {
  const { request, chain, protocol, plan } = quote;
  return signMemberTx(quote, () => currentState(request, protocol, plan, chain), isCurrent, report);
}

export { checkReviewedTransaction as checkClubTx } from "./pendingMember";
