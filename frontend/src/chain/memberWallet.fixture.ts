import { core, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { vi } from "vitest";

import type { ConnectedWalletSession } from "../wallet/cip30";

await core.Crypto.ready();
const signingKey = (i: number) => core.Ed25519PrivateKey.fromNormalBytes(new Uint8Array(32).fill(i));
export const key = (i: number) => signingKey(i).toPublic().hash().hex().toLowerCase();
export const address = (i: number) => serializeAddressObj(pubKeyAddress(key(i)), 0);

export function signWitness(actor: number, cbor: string, secondary?: number) {
  const txHash = core.Transaction.fromCbor(core.TxCBOR(cbor)).getId();
  const witnesses = [actor, ...(secondary === undefined ? [] : [secondary])].map(i => {
    const privateKey = signingKey(i);
    const signature = privateKey.sign(core.HexBlob(txHash));
    return `825820${privateKey.toPublic().hex()}5840${signature.hex()}`;
  });
  return `a100d901028${witnesses.length}${witnesses.join("")}`;
}

/** Use the same offline CIP-30 outputs for building and signing. */
export function wallet(actor: number) {
  const rawChangeAddressHex = "60" + key(actor);
  const hash = actor.toString(16).padStart(64, "d");
  const utxos = [500_000_000n, 10_000_000n].map((coins, index) =>
    core.Serialization.TransactionUnspentOutput.fromCore([
      { txId: core.Cardano.TransactionId(hash), index },
      { address: core.Cardano.PaymentAddress(address(actor)), value: { coins } },
    ]).toCbor());
  const api = {
    getChangeAddress: vi.fn().mockResolvedValue(rawChangeAddressHex), getNetworkId: async () => 0,
    getNetworkMagic: vi.fn().mockResolvedValue(1), signTx: vi.fn().mockRejectedValue({ code: 2, info: "User declined" }),
    getUsedAddresses: vi.fn().mockResolvedValue([rawChangeAddressHex]),
    getUnusedAddresses: vi.fn().mockResolvedValue([]), getUtxos: vi.fn().mockResolvedValue(utxos),
  };
  const session: ConnectedWalletSession = {
    walletId: "test", walletName: "Test", networkId: 0, networkMagic: 1, expectedNetwork: "preprod",
    isMainnetWarning: false, isWrongNetwork: false, isPureCosigner: false, paymentKeyHash: key(actor),
    paymentKeyHashes: [key(actor)], address: address(actor), addresses: [address(actor)], rawChangeAddressHex,
    utxoOutpoints: utxos.map((_, index) => `${hash}#${index}`), collateralOutpoints: [],
    balanceLovelace: 510_000_000n, utxoCount: utxos.length, api,
  };
  return { session, api, payer: { changeAddress: session.address, utxos } };
}
