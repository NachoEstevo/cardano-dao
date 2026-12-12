import type { UTxO } from "@meshsdk/core";
import type {
  BuiltClubTx, BuiltTreasuryTx, BuiltVentureTx, LiveClub, LiveTreasury, LiveVenture,
  TreasuryAction, TreasuryProtocol, VentureAction, VentureProtocol,
} from "cardao-build-off-chain";

import { loadMeshCore } from "../lib/offchain";
import type { TxLifecycleState } from "../ui/TxStatus";
import {
  evaluateNetworkMismatch, verifyWalletIdentityBeforeSign, WalletKeyUnavailableError, type ConnectedWalletSession,
} from "../wallet/cip30";
import { mapChainError, type MappedError } from "../wallet/errors";
import type { ProviderPlan } from "./config";
import type { MemberQuote } from "./pendingMember";
import { submitCampaignTx, type loadCampaignChain } from "./protocol";
import { fetchChainTip } from "./provider";

/** Only messages from local checks are safe to show verbatim. */
export class MemberReviewError extends Error {}

export function memberTransactionError(error: unknown, subject: "treasury" | "project"): MappedError {
  if (error instanceof MemberReviewError) return {
    kind: "unknown", title: `Could not prepare the ${subject} transaction`,
    message: error.message, action: "Review the details before trying again.",
  };
  const mapped = mapChainError(error);
  return mapped.kind === "collateral-warning"
    ? { ...mapped, message: "Your wallet’s collateral failed a safety check." }
    : mapped;
}

export function memberWalletProblem(
  subject: "Club" | "Treasury" | "Project", plan: ProviderPlan, session: ConnectedWalletSession | null,
): string | null {
  if (plan.network !== "preprod" || (plan.transport !== "koios" && plan.transport !== "blockfrost")) {
    return `${subject} transactions require a Cardano Preprod provider.`;
  }
  if (!session) return null;
  if (session.expectedNetwork !== "preprod" || session.isWrongNetwork ||
      evaluateNetworkMismatch(session.networkId, "preprod", session.networkMagic).isWrongNetwork) {
    return "Connect a Cardano Preprod wallet.";
  }
  if (session.isPureCosigner || !session.paymentKeyHash) {
    return "Connect a payment wallet with tADA for the network fee and collateral.";
  }
  return null;
}

/** HD wallets can spend from a member key that differs from their change address. */
export function ownsPaymentKey(session: ConnectedWalletSession | null, key: string): boolean {
  return !!session && [session.paymentKeyHash, ...session.paymentKeyHashes]
    .some(hash => hash?.toLowerCase() === key.toLowerCase());
}

function changed(): never {
  throw Object.assign(new Error("The reviewed output has changed."), { code: "UTXO_NOT_FOUND" });
}

function sameOutput(a: UTxO, b: UTxO) {
  return a.input.txHash === b.input.txHash && a.input.outputIndex === b.input.outputIndex &&
    a.output.plutusData === b.output.plutusData;
}

type ReviewedOutput = Pick<LiveClub, "unit" | "lovelace" | "utxo">;
type MemberStateRequest =
  | { action: "open" }
  | { action: TreasuryAction["action"]; live: LiveTreasury }
  | { action: VentureAction["action"]; live: LiveVenture };

export function assertReviewedOutput(expected: ReviewedOutput, current: ReviewedOutput | null) {
  if (!current || current.unit !== expected.unit || current.lovelace !== expected.lovelace ||
      !sameOutput(current.utxo, expected.utxo)) changed();
}

/** Only opening a treasury or project references Settings. An update to the
 * rules must never block a later payment, refund or settlement. */
export async function currentMemberState(
  request: MemberStateRequest, protocol: TreasuryProtocol | VentureProtocol, plan: ProviderPlan,
  chain: Awaited<ReturnType<typeof loadCampaignChain>>, reviewedSettings?: UTxO,
) {
  const { offchain, provider } = chain;
  const [tip, current] = await Promise.all([
    fetchChainTip(plan),
    request.action === "open"
      ? offchain.findSettingsUtxo(provider, protocol.settings)
      : protocol.kind === "treasury"
        ? offchain.getTreasury(provider, protocol, request.live.id)
        : offchain.getVenture(provider, protocol, request.live.id),
  ]);
  if (tip.isStale || tip.blockTimeMs === null) {
    throw new MemberReviewError("No recent Preprod block is available. Refresh or switch providers.");
  }
  const now = tip.blockTimeMs;
  if (request.action !== "open") {
    assertReviewedOutput(request.live, current && "utxo" in current ? current : null);
    return { now, settingsUtxo: undefined, rules: undefined };
  }
  if (!current || !("output" in current) || !current.output.plutusData) {
    const subject = protocol.kind === "treasury" ? "treasury" : "project";
    throw new MemberReviewError(`A confirmed Settings output is required to open a ${subject}.`);
  }
  if (reviewedSettings && !sameOutput(reviewedSettings, current)) changed();
  const { rules } = offchain.decodeSettings(current.output.plutusData, 0).state;
  if (!rules.open) {
    throw new MemberReviewError(protocol.kind === "treasury"
      ? "New treasuries are paused. Existing groups can still settle."
      : "New projects are paused. Existing projects can still settle.");
  }
  return { now, settingsUtxo: current, rules };
}

/** The builder verifies an ordered prefix of state and payout outputs. A payout
 * and change can share an address, so only count payments in that prefix. */
export async function reviewMemberWallet(
  session: ConnectedWalletSession, tx: BuiltClubTx | BuiltTreasuryTx | BuiltVentureTx,
  previous: LiveClub | LiveTreasury | LiveVenture | null,
) {
  const { recipients, fee, validUntil } = tx.summary;
  const change = tx.built.outputs.slice(recipients.length);
  const { collateral } = tx.built;
  if (change.some(output => output.address !== session.address) ||
      (collateral?.return && collateral.return.address !== session.address)) {
    throw new MemberReviewError("The change address differs from your wallet. Reconnect before signing.");
  }

  const { deserializeAddress } = await loadMeshCore();
  let incoming = 0n;
  let otherRecipients = false;
  for (const payout of recipients) {
    if (payout.role === "treasury" || payout.role === "club" || payout.role === "venture") continue;
    if (ownsPaymentKey(session, deserializeAddress(payout.address).pubKeyHash)) incoming += payout.lovelace;
    else otherRecipients = true;
  }
  // The contract supplies its previous balance, including any reserve it releases.
  const gross = recipients.reduce((sum, p) => sum + p.lovelace, 0n) - (previous?.lovelace ?? 0n);
  const amounts = { change, collateral: collateral?.total, gross, incoming, otherRecipients, fee, validUntil };

  // The script input is verified on chain. All other spending inputs, including
  // the opening seed, must still be available from this account.
  const state = previous?.utxo.input;
  const refs = tx.built.inputs.filter(u => !state || u.txHash !== state.txHash || u.outputIndex !== state.outputIndex)
    .map(u => `${u.txHash}#${u.outputIndex}`);
  const paymentKeys = tx.built.signers.keys.filter(k => k.roles.includes("guard")).map(k => k.keyHash);
  return { amounts, spend: { refs, paymentKeys } };
}

export type MemberWalletAmounts = Awaited<ReturnType<typeof reviewMemberWallet>>["amounts"];

export async function signMemberTx(
  quote: MemberQuote, currentBlock: () => Promise<number>,
  isCurrent: () => boolean, report: (state: TxLifecycleState) => void,
) {
  const { tx, session, summary, chain, plan, spend } = quote;
  function checkReview() {
    if (!isCurrent()) throw new MemberReviewError("Your wallet or page changed. Request a new review.");
    if (Date.now() >= tx.summary.validUntil) throw new Error("EXPIRED");
  }
  async function verifyReview() {
    checkReview();
    const now = await currentBlock();
    if (now < tx.summary.validFrom || now >= tx.summary.validUntil) throw new Error("EXPIRED");
    try {
      await verifyWalletIdentityBeforeSign(session.api, {
        expectedNetwork: "preprod", expectedChangeAddressHex: session.rawChangeAddressHex, providerPlan: plan, spend,
      });
    } catch (error) {
      if (error instanceof WalletKeyUnavailableError) throw new MemberReviewError(error.message);
      throw error;
    }
    checkReview();
  }
  await verifyReview();
  report({ phase: "awaiting-signature", summary, label: `Review the transaction in ${session.walletName}.` });
  await tx.built.sign({ signers: [session.api], partial: false });
  report({
    phase: "signed", summary, txHash: tx.txHash, feeLovelace: tx.summary.fee,
    note: "Checking that your wallet and the transaction inputs still match the review.",
  });
  await verifyReview();
  return submitCampaignTx({ tx, provider: chain.provider, wallet: session, summary, onProgress: report });
}
