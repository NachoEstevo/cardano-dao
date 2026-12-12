import {
  core, deserializeAddress, MeshWallet, pubKeyAddress, scriptAddress, serializeAddressObj, signData,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import { utf8ToHex } from "./datum.js";
import { getDeployment } from "./deployments.js";
import {
  createServiceChallenge, createServiceInvitation, encodeServiceResponse, readServiceChallenge,
  readServiceInvitation, sellerMessage, type ServicePurchase, verifyServiceResponse,
} from "./service-claim.js";

await core.Crypto.ready();

const now = 1_800_000_000_000;
const seller = "ab".repeat(28);
const key = core.Ed25519PrivateKey.fromNormalBytes(new Uint8Array(32).fill(7));
const buyer = key.toPublic().hash().hex();
const amount = 10_000_001n;
const address = (hash: string) => serializeAddressObj(pubKeyAddress(hash), 0);
const flip = (text: string) => text.slice(0, -1) + (text.endsWith("0") ? "1" : "0");

// Synthetic projection of a verified purchase. The receipt suite tests chain replay.
function purchase(buyerKey: string = buyer, sellerKey: string = seller): ServicePurchase {
  const saleTxHash = "ef".repeat(32);
  const opened = "cd".repeat(32);
  return {
    saleTxHash,
    history: {
      id: "bc".repeat(32), opened,
      venture: {
        terms: {
          title: "Untrusted title", brief: "Untrusted brief", offer: "Untrusted offer",
          developer: address(sellerKey), price: amount, perSale: 5_000_000n, goal: 2,
          unitPrice: 25_000_000n, minimumYes: 2, quorum: 2, fee: 200, feeTo: address("fe".repeat(28)),
          fundingDeadline: now - 600_000, deliveryDeadline: now - 400_000,
          voteClose: now - 200_000, saleWindow: 300_000,
        },
        positions: [], ballots: [], evidence: "Untrusted evidence", salesClose: now + 100_000, sales: 1,
      },
      events: [
        { action: "open", txHash: opened, developer: sellerKey, fee: 1n, balance: 15_000_000n, payouts: [] },
        { action: "buy", txHash: saleTxHash, buyer: buyerKey, amount, fee: 1n, balance: 20_000_000n,
          payouts: [{ role: "developer", address: address(sellerKey), lovelace: 5_000_001n }] },
      ],
    },
  };
}

async function actor() {
  const words = MeshWallet.brew();
  if (!Array.isArray(words)) throw new Error("Expected synthetic wallet words.");
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });
  await wallet.init();
  const signer = await wallet.getChangeAddress();
  return { hash: deserializeAddress(signer).pubKeyHash, sign: (text: string) => wallet.signData(text, signer) };
}

describe("seller authentication before buyer signing", () => {
  const privateKey = core.Ed25519PrivateKey.fromNormalBytes(new Uint8Array(32).fill(9));
  const merchant = privateKey.toPublic().hash().hex();
  const signer = { key: privateKey, address: core.toAddress(address(merchant)) };

  it("rejects a copied payment and a signature from anyone except the seller on both sides", async () => {
    const sale = purchase(buyer, merchant);
    const challenge = createServiceChallenge(sale, now);
    const message = sellerMessage(sale, challenge, now);
    const forged = signData(message, { key, address: signer.address });
    await expect(createServiceInvitation(sale, challenge, forged, now)).rejects.toThrow();
    const code = await createServiceInvitation(sale, challenge, signData(message, signer), now);
    const prefix = code.split(".").slice(0, 3).join(".");
    await expect(readServiceInvitation(sale, challenge, now)).rejects.toThrow();
    await expect(readServiceInvitation(sale, `${prefix}.${forged.key}.${forged.signature}`, now)).rejects.toThrow();
    await expect(readServiceInvitation(purchase(buyer, seller), code, now)).rejects.toThrow();
    await expect(readServiceInvitation(purchase(seller, merchant), code, now)).rejects.toThrow();
  });

  it("separates both purposes even when the seller bought the service", async () => {
    const sale = purchase(merchant, merchant);
    const challenge = createServiceChallenge(sale, now);
    const message = sellerMessage(sale, challenge, now);
    const sellerProof = signData(message, signer);
    const buyerProof = signData(challenge, signer);
    const code = await createServiceInvitation(sale, challenge, sellerProof, now);
    await expect(readServiceInvitation(sale, code, now)).resolves.toMatchObject({ challenge });
    await expect(createServiceInvitation(sale, challenge, buyerProof, now)).rejects.toThrow();
    await expect(readServiceInvitation(sale, code.replace(sellerProof.signature, buyerProof.signature), now))
      .rejects.toThrow();
    await expect(verifyServiceResponse(sale, challenge, encodeServiceResponse(sellerProof), now)).rejects.toThrow();
    await expect(verifyServiceResponse(sale, challenge, encodeServiceResponse(buyerProof), now))
      .resolves.toMatchObject({ buyer: merchant, seller: merchant });
    expect(() => sellerMessage(sale, message, now)).toThrow();
  });

  it("checks exact sale, project, nonce, time window and complete invitation bytes", async () => {
    const sale = purchase(buyer, merchant);
    const challenge = createServiceChallenge(sale, now);
    const proof = signData(sellerMessage(sale, challenge, now), signer);
    const code = await createServiceInvitation(sale, challenge, proof, now);
    const [, expiry, nonce] = code.split(".");
    for (const invalid of [
      code + " ", code + ".extra", " " + code, code.repeat(100), code.slice(0, -2), code + "00",
      code.replace("RallyAsk1", "Rally1"), code.replace(expiry, "0" + expiry), code.replace(nonce, flip(nonce)),
      code.replace(expiry, String(now + 599_999)), flip(code), code.replace(proof.key, proof.key.toUpperCase()),
    ]) await expect(readServiceInvitation(sale, invalid, now)).rejects.toThrow();
    await expect(readServiceInvitation(sale, code, now + 599_999)).resolves.toMatchObject({ challenge });
    for (const time of [now - 1, now + 600_000, NaN]) {
      expect(() => sellerMessage(sale, challenge, time)).toThrow();
      await expect(createServiceInvitation(sale, challenge, proof, time)).rejects.toThrow();
      await expect(readServiceInvitation(sale, code, time)).rejects.toThrow();
    }
    const replacement = createServiceChallenge(sale, now);
    await expect(createServiceInvitation(sale, replacement, proof, now)).rejects.toThrow();
    const second = { ...sale, saleTxHash: "12".repeat(32) };
    sale.history.venture.sales++;
    sale.history.events.push({ ...sale.history.events[1], txHash: second.saleTxHash });
    await expect(readServiceInvitation(second, code, now)).rejects.toThrow();
    sale.history.id = "34".repeat(32);
    await expect(readServiceInvitation(sale, code, now)).rejects.toThrow();
  });
});

describe("one service per Venture purchase", () => {
  it("binds only the verified identifiers and exact amount to a fresh ten-minute request", () => {
    const sale = purchase();
    const challenge = createServiceChallenge(sale, now);
    expect(challenge).toMatch(/^Rally v1 \| Request one service only \| Cardano Preprod /);
    expect(challenge).toMatch(/Nonce [0-9a-f]{64}$/);
    expect(challenge).not.toContain("Untrusted");
    expect(challenge.length).toBeLessThanOrEqual(640);
    for (const value of [getDeployment("preprod")!.venture!.scriptHash, sale.history.id,
      sale.saleTxHash, seller, buyer, "10000001 lovelace"]) {
      expect(challenge).toContain(value);
    }
    expect(createServiceChallenge(sale, now)).not.toBe(challenge);
    expect(readServiceChallenge(sale, challenge, now)).toEqual({ buyer, seller, amount, expiresAt: now + 600_000 });
  });

  it("checks both MeshWallet signatures on an active sale and the same sale after settlement", async () => {
    const merchant = await actor();
    const customer = await actor();
    const sale = purchase(customer.hash, merchant.hash);
    const challenge = createServiceChallenge(sale, now);
    const message = sellerMessage(sale, challenge, now);
    expect(message).toBe(challenge.replace("Request one service only", "Verify one buyer only"));
    const code = await createServiceInvitation(sale, challenge, await merchant.sign(message), now);
    expect(code.length).toBeLessThanOrEqual(2450);
    expect(code).toMatch(/^RallyAsk1\.1800000600000\.[0-9a-f]{64}\.[0-9a-f]+\.[0-9a-f]+$/);
    const expected = { buyer: customer.hash, seller: merchant.hash, amount, expiresAt: now + 600_000 };
    const invitation = await readServiceInvitation(purchase(customer.hash, merchant.hash), code, now);
    expect(invitation).toEqual({ ...expected, challenge });
    const response = encodeServiceResponse(await customer.sign(invitation.challenge));
    expect(response.length).toBeLessThanOrEqual(2304);
    await expect(verifyServiceResponse(sale, challenge, response, now)).resolves.toEqual(expected);
    sale.history.events.push({ action: "settle", txHash: "01".repeat(32), fee: 1n, balance: 0n, payouts: [] });
    await expect(readServiceInvitation(sale, code, now + 599_999)).resolves.toEqual(invitation);
    await expect(verifyServiceResponse(sale, challenge, response, now + 599_999)).resolves.toEqual(expected);
    await expect(verifyServiceResponse(sale, challenge, response, now + 600_000)).rejects.toThrow();
  });

  it("rejects a different signer even when its signature includes the buyer address", async () => {
    const sale = purchase();
    const challenge = createServiceChallenge(sale, now);
    const otherKey = core.Ed25519PrivateKey.fromNormalBytes(new Uint8Array(32).fill(8));
    const data = signData(challenge, { key: otherKey, address: core.toAddress(address(buyer)) });
    await expect(verifyServiceResponse(sale, challenge, encodeServiceResponse(data), now)).rejects.toThrow();
  });

  it("accepts exactly one paid Buy with the agreed price and a testnet seller", () => {
    const sale = purchase();
    expect(() => createServiceChallenge({ ...sale, saleTxHash: sale.history.opened }, now)).toThrow();
    expect(() => createServiceChallenge({ ...sale, saleTxHash: "00".repeat(32) }, now)).toThrow();
    const mispriced = purchase();
    mispriced.history.venture.terms.price += 1n;
    expect(() => createServiceChallenge(mispriced, now)).toThrow();
    const wrongNet = purchase();
    wrongNet.history.venture.terms.developer = serializeAddressObj(pubKeyAddress(seller), 1);
    expect(() => createServiceChallenge(wrongNet, now)).toThrow();
    sale.history.events.push(sale.history.events[1]);
    expect(() => createServiceChallenge(sale, now)).toThrow();
  });

  it("refuses noncanonical or altered messages before asking for a signature", () => {
    const sale = purchase();
    const challenge = createServiceChallenge(sale, now);
    for (const text of [
      challenge + "\n", " " + challenge, challenge.repeat(200), challenge.replace("Request", "Approve"),
      challenge.replace("Preprod", "Mainnet"), challenge.replace(sale.history.id, "aa".repeat(32)),
      challenge.replace(sale.saleTxHash, sale.history.opened), challenge.replace(seller, buyer),
      challenge.replace(buyer, seller), challenge.replace("10000001", "010000001"),
      challenge.replace(getDeployment("preprod")!.venture!.scriptHash, seller),
      challenge.replace(/Nonce .+$/, "Nonce " + "AA".repeat(32)),
    ]) expect(() => readServiceChallenge(sale, text, now)).toThrow();
    for (const time of [now - 1, now + 600_000, now + 0.5, Number.NaN, Infinity]) {
      expect(() => readServiceChallenge(sale, challenge, time)).toThrow();
    }
  });

  it("requires the payment hash in the protected address even with a valid buyer signature", async () => {
    const sale = purchase();
    const challenge = createServiceChallenge(sale, now);
    for (const wrong of [
      address(seller), serializeAddressObj(pubKeyAddress(buyer), 1),
      serializeAddressObj(pubKeyAddress(seller, buyer), 0), serializeAddressObj(scriptAddress(buyer), 0),
      core.buildRewardAddress(0, core.Hash28ByteBase16(buyer)).toAddress().toBech32(),
    ]) {
      const data = signData(challenge, { key, address: core.toAddress(wrong) });
      await expect(verifyServiceResponse(sale, challenge, encodeServiceResponse(data), now)).rejects.toThrow();
    }
  });

  it("checks the exact local nonce and payload even when the same buyer paid twice", async () => {
    const sale = purchase();
    const signer = { key, address: core.toAddress(address(buyer)) };
    const challenge = createServiceChallenge(sale, now);
    const proof = encodeServiceResponse(signData(challenge, signer));
    await expect(verifyServiceResponse(sale, challenge, proof, now)).resolves.toMatchObject({ buyer });
    const next = createServiceChallenge(sale, now);
    await expect(verifyServiceResponse(sale, next, proof, now)).rejects.toThrow();
    const second = { ...sale, saleTxHash: "01".repeat(32) };
    second.history.venture.sales++;
    second.history.events.push({ ...sale.history.events[1], txHash: second.saleTxHash });
    await expect(verifyServiceResponse(second, challenge, proof, now)).rejects.toThrow();
    const hashed = core.blake2b.hash(core.HexBlob(utf8ToHex(challenge)), 28);
    const signedHash = encodeServiceResponse(signData(hashed, signer));
    await expect(verifyServiceResponse(sale, challenge, signedHash, now)).rejects.toThrow();
  });

  it("requires a cryptographically valid signature and strict response encoding", async () => {
    const sale = purchase();
    const challenge = createServiceChallenge(sale, now);
    const data = signData(challenge, { key, address: core.toAddress(address(buyer)) });
    const response = encodeServiceResponse(data);
    for (const text of [
      flip(response), response.replace(data.key, data.key.toUpperCase()), response + " ", response + ".extra", response + "00",
      response.repeat(300), response.slice(0, -2), response.slice(0, -1), "Rally1.a0.84",
      encodeServiceResponse({ ...data, key: data.key + "00" }),
    ]) await expect(verifyServiceResponse(sale, challenge, text, now)).rejects.toThrow();
    expect(() => encodeServiceResponse({ ...data, key: data.key.repeat(100) })).toThrow();
  });

  it("requires OKP, EdDSA and Ed25519 and rejects duplicate COSE key labels", async () => {
    const sale = purchase();
    const challenge = createServiceChallenge(sale, now);
    const data = signData(challenge, { key, address: core.toAddress(address(buyer)) });
    for (const [kty, alg, crv, duplicate] of [[2, -8, 6], [1, -7, 6], [1, -8, 4], [1, -8, 6, 1]]) {
      const writer = new core.CborWriter().writeStartMap(duplicate ? 5 : 4)
        .writeInt(1).writeInt(kty).writeInt(3).writeInt(alg).writeInt(-1).writeInt(crv)
        .writeInt(-2).writeByteString(key.toPublic().bytes());
      if (duplicate) writer.writeInt(1).writeInt(kty);
      const response = encodeServiceResponse({ ...data, key: writer.encodeAsHex() });
      await expect(verifyServiceResponse(sale, challenge, response, now)).rejects.toThrow();
    }
  });

  it("supports a wallet without kid and enforces the signed algorithm and unhashed marker", async () => {
    const sale = purchase();
    const challenge = createServiceChallenge(sale, now);
    const signer = core.toAddress(address(buyer));
    const data = signData(challenge, { key, address: signer });
    function proof(alg: number, hashed: boolean) {
      const headers = new core.CborWriter().writeStartMap(2).writeInt(1).writeInt(alg)
        .writeTextString("address").writeByteString(core.hexToBytes(signer.toBytes())).encode();
      const unsigned = new core.CborWriter().writeStartArray(4).writeByteString(headers)
        .writeStartMap(1).writeTextString("hashed").writeBoolean(hashed)
        .writeByteString(new TextEncoder().encode(challenge)).writeByteString(new Uint8Array(64)).encodeAsHex();
      const sign1 = core.CoseSign1.fromCbor(unsigned);
      const raw = key.sign(core.HexBlob.fromBytes(sign1.createSigStructure())).bytes();
      const signature = sign1.buildMessage(Buffer.from(raw)).toString("hex");
      return encodeServiceResponse({ key: data.key, signature });
    }
    await expect(verifyServiceResponse(sale, challenge, proof(-8, false), now)).resolves.toMatchObject({ buyer });
    await expect(verifyServiceResponse(sale, challenge, proof(-7, false), now)).rejects.toThrow();
    await expect(verifyServiceResponse(sale, challenge, proof(-8, true), now)).rejects.toThrow();
  });
});
