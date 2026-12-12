import {
  core, DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST, type IFetcher, pubKeyAddress, serializeAddressObj, TxBuilder,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";
import { hasBundledBlueprint } from "./blueprint.js";
import { type Campaign, campaignBalance, encodeCampaignDatum } from "./campaign.js";
import { parseLiveClub, resolveClubProtocol } from "./club-protocol.js";
import { type ClubRecord, readClubReceipt } from "./club-receipt.js";
import { buildClubTx, buildOpenClubTx } from "./club-transactions.js";
import { getDeployment } from "./deployments.js";
import { parseLiveCampaign, resolveCampaignProtocol } from "./protocol.js";
import { settingsRefFor } from "./settings.js";
import { buildPayTx, createMintRedeemer, payRedeemer } from "./transactions.js";

const ada = 1_000_000n;
const now = 1_800_000_000_000;
const faults = [
  ["missing purchase", /missing|ambiguous/i],
  ["duplicate vote record", /duplicate|ambiguous/i],
  ["invalid block hash", /confirmed|block/i],
  ["wrong body hash", /body|hash/i],
  ["missing approver signature", /signature/i],
  ["insufficient required approvers", /approval|quorum/i],
  ["missing Pay", /spend/i],
  ["different evidence", /evidence/i],
  ["unbounded Pay", /milestone/i],
  ["late Pay", /milestone/i],
  ["mint during Pay", /milestone/i],
  ["short protocol fee", /payment/i],
  ["missing open mint", /mint/i],
  ["different opening seed", /opening/i],
  ["missing burn redeemer", /mint|burn/i],
  ["short seller payment", /payout/i],
  ["wrong voter signature", /signature/i],
  ["empty validity interval", /interval/i],
  ["mainnet network ID", /network/i],
  ["incorrect reserve", /payout/i],
  ["incorrect member share", /payout/i],
] as const;

// Build once with the real offline transaction builders. The indexer and the
// wallet inputs are synthetic. No wallet, endpoint or chain tip is needed.
async function fixture() {
  await core.Crypto.ready();
  const [a, b, seller, buyer, reviewer] = [1, 2, 3, 4, 5].map(seed => {
    const key = core.Ed25519PrivateKey.fromNormalBytes(new Uint8Array(32).fill(seed));
    const hash = key.toPublic().hash().hex();
    return { key, hash, address: serializeAddressObj(pubKeyAddress(hash), 0) };
  });
  const campaign = resolveCampaignProtocol({
    networkId: 0, settings: settingsRefFor(getDeployment("preprod")!.settings, 0),
  });
  const protocol = resolveClubProtocol(campaign);
  const funded: Campaign = {
    terms: {
      title: "Reports", brief: "Reporting tool", sponsor: buyer.address, developer: seller.address,
      reserve: 12n * ada, approvers: [a.hash, b.hash], quorum: 2, goal: 100, minimum: 25,
      fundingDeadline: now - 120_000, fee: 200, feeTo: reviewer.address,
      milestones: [{ unitPrice: 3n * ada, deadline: now - 30_000 },
        { unitPrice: 7n * ada, deadline: now + 90_000 }],
    },
    positions: [{ refundTo: a.address, units: 25 }, { refundTo: b.address, units: 75 }],
    evidence: [],
  };
  const live = parseLiveCampaign({
    input: { txHash: "aa".repeat(32), outputIndex: 0 },
    output: { address: campaign.address, amount: [
      { unit: "lovelace", quantity: String(campaignBalance(funded)) },
      { unit: campaign.policyId + "cc".repeat(32), quantity: "1" },
    ], plutusData: encodeCampaignDatum(funded) },
  }, campaign)!;
  let nonce = 0;
  const context = (payer: typeof a, time: number) => ({
    network: "preprod" as const, protocol, now: time, provider: {} as IFetcher,
    referenceScriptUtxo: null,
    builder: new TxBuilder({
      network: "preprod", params: DEFAULT_PROTOCOL_PARAMETERS,
      costModels: [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST],
    }),
    payer: {
      changeAddress: payer.address,
      utxos: [500n, 10n].map((balance, i) => ({
        input: { txHash: (++nonce).toString(16).padStart(64, "0"), outputIndex: i },
        output: { address: payer.address, amount: [{ unit: "lovelace", quantity: String(balance * ada) }] },
      })),
    },
  });
  const payment = await buildPayTx({
    ...context(a, now - 60_000), protocol: campaign, live, approvers: [a.hash, b.hash], evidence: "v1",
  });
  const output = (tx: { cbor: string }) => core.getTransactionOutputs(core.TxCBOR(tx.cbor))[0]!;
  const source = parseLiveCampaign(output(payment), campaign)!;
  const terms = {
    offer: "Installation", proposal: "Compatibility report", beneficiary: reviewer.address,
    price: 100n * ada, perSale: 40n * ada, grant: 10n * ada,
    salesClose: now + 90_000, voteClose: now + 280_000,
  };
  const opened = await buildOpenClubTx({ ...context(seller, now), source, terms });
  const club = (tx: typeof opened) => parseLiveClub(output(tx), protocol)!;
  const sale = await buildClubTx({ ...context(buyer, now + 1_000), live: club(opened), action: "buy" });
  const vote = (tx: typeof opened, member: typeof a, approve: boolean) => buildClubTx({
    ...context(member, terms.salesClose), live: club(tx), action: "vote", voter: member.hash, approve,
  });
  const no = await vote(sale, a, false);
  const yes = await vote(no, b, true);
  const changed = await vote(yes, a, true);
  const close = await buildClubTx({ ...context(buyer, terms.voteClose), live: club(changed), action: "settle" });
  const history = [
    [payment, [a, b]], [opened, [seller]], [sale, [buyer]], [no, [a]],
    [yes, [b]], [changed, [a]], [close, [buyer]],
  ] as const;
  const id = opened.summary.clubId;

  function replay(fault?: typeof faults[number][0]) {
    // Re-link and sign descendants so a changed payment can be inspected
    // through the updated reference in the opening transaction.
    const hashes = new Map<string, core.Cardano.TransactionId>();
    const records: ClubRecord[] = [];
    for (const [step, signers] of history) {
      const tx = core.Transaction.fromCbor(core.TxCBOR(step.cbor));
      const body = tx.body().toCore();
      for (const input of [...body.inputs, ...(body.referenceInputs ?? [])]) {
        input.txId = hashes.get(input.txId) ?? input.txId;
      }
      const witnesses = tx.witnessSet();
      let redeemers = [...witnesses.redeemers()!.values()];
      let signing = [...signers];
      if (step === payment) {
        if (fault === "missing approver signature") signing = [a];
        if (fault === "insufficient required approvers") body.requiredExtraSignatures = [a.hash];
        if (fault === "missing Pay") redeemers = [];
        if (fault === "different evidence") redeemers[0].setData(core.toPlutusData(payRedeemer("v2")));
        if (fault === "unbounded Pay") body.validityInterval = undefined;
        if (fault === "late Pay") body.validityInterval!.invalidHereafter = core.Cardano.Slot(
          Number(body.validityInterval!.invalidHereafter) + 1,
        );
        if (fault === "mint during Pay") body.mint = new Map([[core.AssetId(live.unit), 1n]]);
        if (fault === "short protocol fee") body.outputs[2].value.coins--;
      }
      if ((step === opened && fault === "missing open mint") || (step === close && fault === "missing burn redeemer")) {
        redeemers = redeemers.filter(r => r.tag() !== core.RedeemerTag.Mint);
      }
      if (step === opened && fault === "different opening seed") {
        redeemers[0].setData(core.toPlutusData(createMintRedeemer({ txHash: "fa".repeat(32), outputIndex: 0 })));
      }
      if (step === sale && fault === "short seller payment") body.outputs[1].value.coins--;
      if (step === changed && fault === "wrong voter signature") signing = [b];
      if (step === close) {
        if (fault === "mainnet network ID") body.networkId = 1;
        if (fault === "empty validity interval") body.validityInterval!.invalidHereafter = body.validityInterval!.invalidBefore;
        if (fault === "incorrect reserve") body.outputs[0].value.coins++;
        if (fault === "incorrect member share") body.outputs[3].value.coins--;
      }
      const signedBody = core.TransactionBody.fromCore(body);
      const hash = signedBody.hash();
      hashes.set(step.txHash, hash);
      witnesses.setRedeemers(core.Redeemers.fromCore(redeemers.map(r => r.toCore())));
      const keys = signing.map(({ key }) =>
        new core.VkeyWitness(key.toPublic().hex(), key.sign(core.HexBlob(hash)).hex()).toCore());
      witnesses.setVkeys(core.CborSet.fromCore(keys, core.VkeyWitness.fromCore));
      if (step === sale && fault === "missing purchase") continue;
      if (step === sale && fault === "wrong body hash") signedBody.setFee(1n);
      records.push({
        tx_hash: hash, block_hash: step === sale && fault === "invalid block hash" ? "" : "dd".repeat(32),
        cbor: new core.Transaction(signedBody, witnesses).toCbor(),
      });
      if (step === yes && fault === "duplicate vote record") records.push(records.at(-1)!);
    }
    return readClubReceipt(protocol, id, async <T>(path: string) => {
      if (path === "/tx_cbor") return records as T[];
      if (!path.startsWith("/asset_history?")) throw new Error("Unexpected request.");
      return [{ policy_id: protocol.policyId, asset_name: id, minting_txs: [
        { tx_hash: hashes.get(opened.txHash), quantity: "1" },
        { tx_hash: hashes.get(close.txHash), quantity: "-1" },
      ] }] as T[];
    });
  }
  return { replay, a, b, payment, opened, close };
}

describe.skipIf(!hasBundledBlueprint())("signed Preprod club receipt", () => {
  let round: Awaited<ReturnType<typeof fixture>>;
  beforeAll(async () => { round = await fixture(); }, 30_000);

  it("follows the paid project, sale, replacement vote and exact distribution", async () => {
    const { replay, a, b, payment, opened, close } = round;
    const receipt = await replay();
    expect(receipt).toMatchObject({
      projectTx: payment.txHash, opened: opened.txHash, settled: close.txHash,
      club: { sales: 1, terms: { price: 100n * ada } },
      decision: {
        treasury: 40n * ada, approved: true, yesKeys: 2, yesUnits: 100, grant: 10n * ada,
        shares: [{ address: a.address, amount: 7_500_000n }, { address: b.address, amount: 22_500_000n }],
      },
      events: [
        { action: "open" }, { action: "buy" }, { action: "vote", voter: a.hash, approve: false },
        { action: "vote", voter: b.hash, approve: true }, { action: "vote", voter: a.hash, approve: true },
        { action: "settle", fee: close.summary.fee },
      ],
    });
  });

  it.each(faults)("rejects %s", async (fault, reason) => {
    await expect(round.replay(fault)).rejects.toThrow(reason);
  });
});
