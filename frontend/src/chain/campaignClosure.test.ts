import { describe, expect, it } from "vitest";
import { core, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import {
  campaignDatum, closeMintRedeemer, getDeployment, payRedeemer, refundRedeemer, resolveCampaignProtocol,
  roundValidityInward, settingsRefFor,
} from "cardao-build-off-chain";
import { readPreprodClosure, type ReceiptReader } from "./campaignClosure";

const archives = import.meta.glob<Record<string, unknown[]>>("./receipts/*.json", { eager: true, import: "default" });
const protocol = resolveCampaignProtocol({ settings: settingsRefFor(getDeployment("preprod")!.settings, 0), networkId: 0 });
const read = (proof: Record<string, unknown[]>): ReceiptReader => async <T,>(path: string) => proof[path.split("?")[0]!] as T[];

describe("published Preprod receipts", () => {
  it("requires both valid signatures on the archived early refund", async () => {
    const id = "5447f764bd9c44577604cda96b0fe255d2782e73629c456fe4b7284f40aa6c29";
    const proof = structuredClone(archives[`./receipts/${protocol.policyId}-${id}.json`]!);
    const receipt = await readPreprodClosure(protocol, id, read(proof));
    expect(receipt?.reason).toContain("early refund");
    const records = proof["/tx_cbor"] as { tx_hash: string; cbor: string }[];
    const closing = records.find(t => t.tx_hash === receipt!.closed)!;
    const tx = core.Transaction.fromCbor(core.TxCBOR(closing.cbor));
    const signature = tx.witnessSet().vkeys()!.values()[1]!.signature();
    closing.cbor = closing.cbor.replace(signature, "00".repeat(64));
    await expect(readPreprodClosure(protocol, id, read(proof))).rejects.toThrow(/signature/i);
  });

  for (const [path, proof] of Object.entries(archives)) {
    const id = path.slice(-69, -5);
    it(`replays the confirmed closing spend for ${id}`, async () => {
      const receipt = await readPreprodClosure(protocol, id, read(proof));
      expect(receipt?.live.id).toBe(id);
      expect(receipt?.outputs[0]?.amount).toBe(receipt?.live.campaign.terms.reserve);
      expect(receipt?.fee).toBeGreaterThan(0n);
      expect(receipt?.payments).toHaveLength(receipt!.live.campaign.evidence.length + Number(receipt!.action === "pay"));
    });
    it("rejects missing transaction bytes and ignores mismatched campaign IDs", async () => {
      await expect(readPreprodClosure(protocol, id, read({ ...proof, "/tx_cbor": [] }))).rejects.toThrow("Missing confirmed");
      expect(await readPreprodClosure(protocol, "ab".repeat(32), read(proof))).toBeNull();
    });
  }
});

// Small signed transaction bodies exercise the receipt reader without a provider or a browser wallet.
const faults = ["signature", "quorum", "recipient", "amount", "evidence", "final evidence", "token", "body"] as const;
type RefundCase = "quorum" | "missing signer" | "public" | "unsigned public" | "top-ups" | "payout datum" |
  "refund fields" | "refund hash" | "burn" | "mint redeemer";
async function paymentHistory(scenario?: "refund" | typeof faults[number], refundCase?: RefundCase) {
  await core.Crypto.ready();
  const keys = [1, 2, 3].map(seed => core.Ed25519PrivateKey.fromNormalBytes(new Uint8Array(32).fill(seed)));
  const approvers = keys.map(k => k.toPublic().hash().hex());
  const address = (n: number) => serializeAddressObj(pubKeyAddress(n.toString().repeat(56)), 0);
  const id = "ab".repeat(32);
  const unit = core.AssetId(protocol.policyId + id);
  const ada = 1_000_000n;
  const terms = {
    title: "Reports", brief: "Four releases", sponsor: address(1), developer: address(2), feeTo: address(3),
    reserve: 5n * ada, goal: 10, minimum: 1, approvers, quorum: 2, fee: 200, fundingDeadline: 1_800_000_000_000,
    milestones: [10n, 2n, 20n, 3n].map((price, i) => ({ unitPrice: price * ada, deadline: 1_800_000_100_000 + i * 100_000 })),
  };
  const notes = ["v1", "v2", "v3", "v4"];
  const refund = scenario === "refund";
  const due = refundCase === "public" || refundCase === "unsigned public";
  const closingTime = due ? terms.milestones[1]!.deadline : terms.fundingDeadline;
  const payout = (to: string, amount: bigint) =>
    new core.TransactionOutput(core.toAddress(to), core.toValue([{ unit: "lovelace", quantity: String(amount * ada) }]));
  const payments: { tx_hash: string; block_hash: string; cbor: string }[] = [];
  let previous = "cc".repeat(32);
  const schedule = [[98n, 2n, 255n], [20n, 0n, 235n], [196n, 4n, 35n], [30n, 0n, 0n]] as const;
  for (const [i, [developer, fee, left]] of schedule.slice(0, refund ? 2 : 4).entries()) {
    const returning = refund && i === 1;
    let first = payout(terms.sponsor, returning && refundCase === "top-ups" ? 6n : 5n);
    if (left && !returning) {
      const token = scenario === "token" && i === 0 ? core.AssetId(protocol.policyId + "ba".repeat(32)) : unit;
      first = new core.TransactionOutput(core.toAddress(protocol.address),
        core.toValue([{ unit: "lovelace", quantity: String(left * ada) }, { unit: token, quantity: "1" }]));
      first.setDatum(core.Serialization.Datum.newInlineData(core.toPlutusData(campaignDatum({
        terms, positions: [{ refundTo: address(4), units: 10 }], evidence: notes.slice(0, i + 1),
      }))));
    }
    const recipient = scenario === "recipient" && i === 0 ? terms.sponsor : terms.developer;
    const amount = developer + (scenario === "amount" && i === 3 ? 1n : 0n);
    const outputs = [first, returning ? payout(address(4), refundCase === "top-ups" ? 251n : 250n) : payout(recipient, amount)];
    if (returning && refundCase === "payout datum") outputs[1]!.setDatum(core.Serialization.Datum.newInlineData(core.toPlutusData(0)));
    if (fee) outputs.push(payout(terms.feeTo, fee));
    const inputs = core.CborSet.fromCore([
      { txId: core.deserializeTxHash("00".repeat(32)), index: i + 1 },
      { txId: core.deserializeTxHash(previous), index: 0 },
    ], core.TransactionInput.fromCore);
    const body = new core.TransactionBody(inputs, outputs, 300_000n);
    // A second valid signature cannot count if the body only requires one approver.
    if (returning && due) {
      body.setValidityStartInterval(core.Slot(roundValidityInward({ from: closingTime }).invalidBefore!));
    } else {
      const short = (scenario === "quorum" && i === 0) || (returning && refundCase === "quorum");
      const required = short ? 1 : returning && refundCase === "missing signer" ? 3 : 2;
      body.setRequiredSigners(core.CborSet.fromCore(approvers.slice(0, required), core.Hash.fromCore));
    }
    if (!returning) body.setTtl(core.Slot(roundValidityInward({ until: terms.milestones[i]!.deadline }).invalidHereafter!));
    const closing = !left || returning;
    if (closing) {
      const mint = new Map([[unit, -1n]]);
      if (refundCase === "burn") mint.set(core.AssetId(protocol.policyId + "ba".repeat(32)), -1n);
      body.setMint(mint);
    }
    const witnesses = new core.TransactionWitnessSet();
    const note = scenario === "evidence" && i === 1 ? "other" : notes[i]!;
    const data = core.toPlutusData(returning
      ? refundCase === "refund fields" ? { alternative: 2, fields: [1] } : refundRedeemer()
      : payRedeemer(note));
    const spend = new core.Redeemer(core.RedeemerTag.Spend, 1n, data, new core.ExUnits(1n, 1n));
    const mint = new core.Redeemer(core.RedeemerTag.Mint, 0n, core.toPlutusData(closeMintRedeemer()), new core.ExUnits(1n, 1n));
    witnesses.setRedeemers(core.Redeemers.fromCore(closing && refundCase !== "mint redeemer"
      ? [spend.toCore(), mint.toCore()] : [spend.toCore()]));
    const signed = keys.slice(0, 2).map((key, j) => {
      const message = scenario === "signature" && i === 0 && j === 1 ? previous : body.hash();
      return new core.VkeyWitness(key.toPublic().hex(), key.sign(core.HexBlob(message)).hex()).toCore();
    });
    if (!returning || refundCase !== "unsigned public") witnesses.setVkeys(core.CborSet.fromCore(signed, core.VkeyWitness.fromCore));
    previous = body.hash();
    if (scenario === "body" && i === 0) body.setFee(1n);
    payments.push({ tx_hash: previous, block_hash: "dd".repeat(32), cbor: new core.Transaction(body, witnesses).toCbor() });
  }
  const spent = { tx_hash: payments.at(-2)!.tx_hash, tx_index: 0 };
  const hash = core.toPlutusData(refund && refundCase !== "refund hash"
    ? refundCase === "refund fields" ? { alternative: 2, fields: [1] } : refundRedeemer()
    : payRedeemer(scenario === "final evidence" ? "other" : "v4")).hash();
  const mintHash = core.toPlutusData(closeMintRedeemer()).hash();
  const requests: unknown[] = [];
  const reader: ReceiptReader = async <T,>(path: string, body?: Record<string, unknown>) => {
    if (path.startsWith("/asset_history")) return [{ policy_id: protocol.policyId, asset_name: id,
      minting_txs: [{ quantity: "1", tx_hash: "cc".repeat(32) }, { quantity: "-1", tx_hash: previous }] }] as T[];
    if (path === "/tx_info") return [{ tx_hash: previous, tx_timestamp: closingTime / 1000, block_hash: "dd".repeat(32),
      assets_minted: [{ policy_id: protocol.policyId, asset_name: id, quantity: "-1" }],
      inputs: [{ ...spent, asset_list: [{ policy_id: protocol.policyId, asset_name: id, quantity: "1" }] }],
      plutus_contracts: [{ script_hash: protocol.scriptHash, valid_contract: true, spends_input: spent,
        input: { redeemer: { purpose: "spend", datum: { hash, value: { constructor: refund ? 2 : 1 } } } } },
        { script_hash: protocol.scriptHash, valid_contract: true, spends_input: null,
          input: { redeemer: { purpose: "mint", datum: { hash: mintHash, value: { constructor: 1 } } } } }],
    }] as T[];
    const hashes = body!._tx_hashes as string[];
    requests.push(hashes);
    return payments.filter(t => hashes.includes(t.tx_hash)) as T[];
  };
  return { receipt: await readPreprodClosure(protocol, id, reader), hashes: payments.map(t => t.tx_hash), requests };
}

describe("milestone payment proofs", () => {
  it("follows the three preceding payments and reads final evidence from the closing spend", async () => {
    const { receipt, hashes, requests } = await paymentHistory();
    expect(receipt?.payments).toEqual([
      { milestone: 1, txHash: hashes[0], evidence: "v1", developer: 98_000_000n, protocolFee: 2_000_000n, verifiedApprovers: 2 },
      { milestone: 2, txHash: hashes[1], evidence: "v2", developer: 20_000_000n, protocolFee: 0n, verifiedApprovers: 2 },
      { milestone: 3, txHash: hashes[2], evidence: "v3", developer: 196_000_000n, protocolFee: 4_000_000n, verifiedApprovers: 2 },
      { milestone: 4, txHash: hashes[3], evidence: "v4", developer: 30_000_000n, protocolFee: 0n, verifiedApprovers: 2 },
    ]);
    expect(requests).toEqual([[hashes[2], hashes[3]], [hashes[1]], [hashes[0]]]);
  });
  it("reuses the parent payment when a refund closes the campaign", async () => {
    const { receipt, hashes, requests } = await paymentHistory("refund");
    expect(receipt?.payments).toEqual([
      { milestone: 1, txHash: hashes[0], evidence: "v1", developer: 98_000_000n, protocolFee: 2_000_000n, verifiedApprovers: 2 },
    ]);
    expect(receipt?.outputs[1]).toMatchObject({ role: "Contributor refund", amount: 250_000_000n });
    expect(requests).toEqual([hashes]);
  });
  it.each(faults)("rejects a mismatched %s", async fault => {
    await expect(paymentHistory(fault)).rejects.toThrow(/payment|campaign|approver|evidence/i);
  });
  it("allows reserve and contributor top-ups on an early refund", async () => {
    const { receipt } = await paymentHistory("refund", "top-ups");
    expect(receipt?.outputs.map(o => o.amount)).toEqual([6_000_000n, 251_000_000n]);
  });
  it("requires signatures but no approver quorum from the first due slot", async () => {
    const { receipt } = await paymentHistory("refund", "public");
    expect(receipt?.reason).toContain("Milestone 2");
    await expect(paymentHistory("refund", "unsigned public")).rejects.toThrow(/signature/i);
  });
  it.each([
    ["quorum", /approval|quorum/i], ["missing signer", /signature/i], ["payout datum", /payout/i],
    ["refund fields", /refund|spend/i], ["refund hash", /refund|spend/i],
    ["burn", /burn|close/i], ["mint redeemer", /burn|mint/i],
  ] as const)("rejects a refund with an invalid %s", async (fault, error) => {
    await expect(paymentHistory("refund", fault)).rejects.toThrow(error);
  });
});
