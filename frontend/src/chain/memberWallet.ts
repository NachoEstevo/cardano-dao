import type { BuiltClubTx, BuiltTreasuryTx, LiveClub, LiveTreasury } from "cardao-build-off-chain";

import { loadMeshCore } from "../lib/offchain";
import type { TxLifecycleState } from "../ui/TxStatus";
import {
  evaluateNetworkMismatch, verifyWalletIdentityBeforeSign, WalletKeyUnavailableError, type ConnectedWalletSession,
} from "../wallet/cip30";
import type { ProviderPlan } from "./config";
import type { MemberQuote } from "./pendingMember";
import { submitCampaignTx } from "./protocol";

/** Only messages from local checks are safe to show verbatim. */
export class MemberReviewError extends Error {}

export function memberWalletProblem(
  subject: "Club" | "Treasury", plan: ProviderPlan, session: ConnectedWalletSession | null,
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

/** The builder verifies an ordered prefix of state and payout outputs. A payout
 * and change can share an address, so only count payments in that prefix. */
export async function reviewMemberWallet(
  session: ConnectedWalletSession, tx: BuiltClubTx | BuiltTreasuryTx, previous: LiveClub | LiveTreasury | null,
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
    if (payout.role === "treasury" || payout.role === "club") continue;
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
