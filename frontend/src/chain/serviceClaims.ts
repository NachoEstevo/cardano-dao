import type { ServicePurchase } from "cardao-build-off-chain";
import { loadMeshCore, loadOffChainLibrary } from "../lib/offchain";
import { type ConnectedWalletSession, extractPaymentKeyHashFromHex, verifyWalletIdentityBeforeSign } from "../wallet/cip30";
import type { ProviderPlan } from "./config";
import { ownsPaymentKey } from "./memberWallet";
import { acceptVerifiedOrder, readLocalOrder, recordInvitation, ServiceOrderError } from "./serviceOrders";

export type ServiceSession = {
  wallet: ConnectedWalletSession;
  plan: ProviderPlan;
  current: () => boolean;
};

async function checkSession({ wallet, plan, current }: ServiceSession, key: string) {
  if (!current() || plan.kind === "devnet" || plan.network !== "preprod" || wallet.expectedNetwork !== "preprod" ||
      wallet.isWrongNetwork || !ownsPaymentKey(wallet, key)) {
    throw new ServiceOrderError("Connect the Preprod wallet for this purchase and start again.");
  }
  await verifyWalletIdentityBeforeSign(wallet.api, {
    expectedChangeAddressHex: wallet.rawChangeAddressHex, expectedNetwork: "preprod",
    providerPlan: plan, allowEmptyWallet: true, spend: { refs: [], paymentKeys: [key] },
  });
  if (!current()) throw new ServiceOrderError("The wallet or selected sale changed.");
}

/** Never send pasted text directly to a wallet. Callers reconstruct the only
 * two possible messages from our verified receipt and the one-use challenge. */
async function sign(session: ServiceSession, key: string, message: string, expiresAt: number) {
  const { wallet } = session;
  if (!wallet.api.signData) throw new ServiceOrderError("This wallet does not support signed messages.");
  const { core } = await loadMeshCore();
  const hex = [wallet.address, ...wallet.addresses].filter(a => a.startsWith("addr_test1"))
    .map(a => core.Address.fromBech32(a).toBytes()).find(bytes => extractPaymentKeyHashFromHex(bytes) === key);
  if (!hex) throw new ServiceOrderError("This account does not list the payment address for this order.");
  await checkSession(session, key);
  if (expiresAt <= Date.now()) throw new ServiceOrderError("The request expired. Ask for a new invitation.");
  const signature = await wallet.api.signData(hex, core.HexBlob.fromBytes(new TextEncoder().encode(message)));
  await checkSession(session, key);
  return signature;
}

export async function prepareInvitation(purchase: ServicePurchase) {
  const [lib, previous] = await Promise.all([loadOffChainLibrary(), readLocalOrder(purchase)]);
  if (previous?.state === "accepted") throw new ServiceOrderError("Already accepted in this browser.");
  const now = Date.now();
  const challenge = lib.createServiceChallenge(purchase, now);
  return {
    previous: previous?.challenge ?? null, challenge, message: lib.sellerMessage(purchase, challenge, now),
    ...lib.readServiceChallenge(purchase, challenge, now),
  };
}

export async function issueInvitation(
  purchase: ServicePurchase, draft: Awaited<ReturnType<typeof prepareInvitation>>, session: ServiceSession,
) {
  const lib = await loadOffChainLibrary();
  const { previous, challenge } = draft;
  const details = lib.readServiceChallenge(purchase, challenge, Date.now());
  const message = lib.sellerMessage(purchase, challenge, Date.now());
  if (message !== draft.message) throw new ServiceOrderError("The invitation changed. Start again.");
  const signature = await sign(session, details.seller, message, details.expiresAt);
  const code = await lib.createServiceInvitation(purchase, challenge, signature, Date.now());
  await recordInvitation(purchase, previous, challenge, details.expiresAt, session.current);
  return code;
}

export async function reviewInvitation(purchase: ServicePurchase, code: string) {
  const lib = await loadOffChainLibrary();
  return lib.readServiceInvitation(purchase, code, Date.now());
}

export async function answerInvitation(
  purchase: ServicePurchase, code: string, reviewed: string, session: ServiceSession,
) {
  const lib = await loadOffChainLibrary();
  const { challenge, buyer, expiresAt } = await reviewInvitation(purchase, code);
  if (challenge !== reviewed) throw new ServiceOrderError("The invitation changed. Review it again.");
  const response = lib.encodeServiceResponse(await sign(session, buyer, challenge, expiresAt));
  await lib.verifyServiceResponse(purchase, challenge, response, Date.now());
  if (!session.current()) throw new ServiceOrderError("The sale or wallet changed. Start again.");
  return response;
}

export async function acceptOrder(
  purchase: ServicePurchase, expected: string, response: string, session: ServiceSession,
) {
  const lib = await loadOffChainLibrary();
  const { seller, expiresAt } = await lib.verifyServiceResponse(purchase, expected, response, Date.now());
  await checkSession(session, seller);
  return acceptVerifiedOrder(purchase, expected, expiresAt, session.current);
}
