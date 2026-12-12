import type { BuiltCampaignTx, LaunchSigners, Terms } from "cardao-build-off-chain";

import { loadOffChainLibrary } from "../lib/offchain";
import { signPartialTx, verifyWalletIdentityBeforeSign, type ConnectedWalletSession } from "../wallet/cip30";
import type { ProviderPlan } from "./config";
import { campaignShare } from "./cosignShare";
import type { ResolvedProtocolState } from "./protocol";

export type LaunchMode = "sponsor" | LaunchSigners;
export class LaunchInputError extends Error {}

export function canShareLaunch(plan: ProviderPlan, state: ResolvedProtocolState) {
  return state.status === "ready" && (plan.kind === "devnet" ||
    (plan.network === "preprod" && state.network === "preprod" &&
      (state.source === "registry" || state.matchesPublicDeployment === true)));
}

export async function launchTeam(mode: LaunchSigners, terms: Terms, session: ConnectedWalletSession) {
  if (terms.sponsor !== session.address) {
    throw new LaunchInputError("Use the connected wallet’s change address for the sponsor. It funds the launch and receives the reserve.");
  }
  const { launchKeys } = await loadOffChainLibrary();
  let keys: string[];
  try {
    keys = launchKeys(terms, mode);
  } catch {
    throw new LaunchInputError("Enter testnet payment keys and readable text without hidden control characters.");
  }
  if (keys.length < 2) {
    throw new LaunchInputError("The developer already signs as sponsor. Invite the approvers too, or choose sponsor only.");
  }
  const [sponsor, developer = sponsor] = launchKeys(terms, "developer");
  const roles = new Map(keys.map(key => [key, [
    key === sponsor && "Sponsor", key === developer && "Developer", terms.approvers.includes(key) && "Approver",
  ].filter(Boolean).join(" / ")]));
  return { roles, keys };
}

export type SponsorReview = Awaited<ReturnType<typeof launchTeam>> & {
  tx: BuiltCampaignTx;
  session: ConnectedWalletSession;
  plan: ProviderPlan;
  magic?: number;
};

/** A partial signature can be circulated, never submitted from the sponsor form. */
export async function signSponsorLaunch(review: SponsorReview, current: () => boolean) {
  const { tx, session, plan, magic, keys } = review;
  function check() {
    if (!current()) throw new LaunchInputError("Your wallet or the terms changed. Review the launch again.");
    if (!tx.summary.validUntil || Date.now() >= tx.summary.validUntil) throw new Error("EXPIRED");
  }
  async function verify() {
    check();
    await verifyWalletIdentityBeforeSign(session.api, {
      expectedNetwork: plan.network, expectedNetworkMagic: magic,
      expectedChangeAddressHex: session.rawChangeAddressHex, providerPlan: plan,
      spend: { refs: tx.built.inputs.map(u => `${u.txHash}#${u.outputIndex}`), paymentKeys: [keys[0]!] },
    });
    check();
  }
  await verify();
  const witness = await signPartialTx(session.api, tx.cbor);
  await verify();
  const bundle = await campaignShare(tx, witness, keys, plan);
  check();
  return bundle;
}
