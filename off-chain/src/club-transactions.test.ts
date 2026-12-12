import {
  core, DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST, type IFetcher, minCoin, output, pubKeyAddress,
  serializeAddressObj, TxBuilder, type UTxO,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import { hasBundledBlueprint } from "./blueprint.js";
import { type Campaign, campaignBalance, encodeCampaignDatum } from "./campaign.js";
import { clubDatum, CLUB_RESERVE } from "./club.js";
import { getClub, listClubs, parseLiveClub, resolveClubProtocol } from "./club-protocol.js";
import { buildClubTx, buildOpenClubTx, type BuiltClubTx } from "./club-transactions.js";
import { getDeployment } from "./deployments.js";
import { parseLiveCampaign, resolveCampaignProtocol } from "./protocol.js";
import { settingsRefFor } from "./settings.js";
import { buildPublishScriptTx } from "./transactions.js";

const ada = 1_000_000n;
const key = (i: number) => i.toString(16).padStart(56, "0");
const address = (i: number) => serializeAddressObj(pubKeyAddress(key(i), key(i + 100)), 0);
const now = 1_800_000_000_000;
const offer = {
  offer: "Install the shared tooling", proposal: "Fund compatibility testing",
  price: 100n * ada, perSale: 40n * ada, grant: 10n * ada, beneficiary: address(10),
  salesClose: now + 90_000, voteClose: now + 280_000,
};

function fixture(members = [1, 3]) {
  const deployment = getDeployment("preprod")!;
  const campaign = resolveCampaignProtocol({
    networkId: 0, settings: settingsRefFor(deployment.settings, 0),
  });
  const protocol = resolveClubProtocol(campaign);
  const state: Campaign = {
    terms: {
      title: "Shared reporting", brief: "Report and export", sponsor: address(11),
      developer: address(9), reserve: 12n * ada, approvers: [key(1), key(2)],
      quorum: 2, goal: members.reduce((a, b) => a + b), minimum: Math.min(...members),
      fundingDeadline: now - 90_000, fee: 200, feeTo: address(12),
      milestones: [{ unitPrice: 3n * ada, deadline: now - 30_000 },
        { unitPrice: 7n * ada, deadline: now + 90_000 }],
    },
    positions: members.map((units, i) => ({ refundTo: address(i + 1), units })),
    evidence: ["Report"],
  };
  const source = parseLiveCampaign({
    input: { txHash: "aa".repeat(32), outputIndex: 0 },
    output: { address: campaign.address, amount: [
      { unit: "lovelace", quantity: String(campaignBalance(state)) },
      { unit: campaign.policyId + "cc".repeat(32), quantity: "1" },
    ], plutusData: encodeCampaignDatum(state) },
  }, campaign)!;
  const context = (actor: number, time: number) => ({
    network: "preprod" as const, protocol, now: time, provider: {} as IFetcher,
    referenceScriptUtxo: null,
    builder: new TxBuilder({
      network: "preprod", params: DEFAULT_PROTOCOL_PARAMETERS,
      costModels: [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST],
    }),
    payer: {
      changeAddress: address(actor),
      utxos: [500n, 10n].map((balance, i) => ({
        input: { txHash: actor.toString(16).padStart(64, "0"), outputIndex: i },
        output: { address: address(actor), amount: [{ unit: "lovelace", quantity: String(balance * ada) }] },
      })),
    },
  });
  const read = (tx: BuiltClubTx) => {
    const outputs = core.getTransactionOutputs(core.TxCBOR(tx.cbor));
    const parsed = parseLiveClub(outputs[0]!, protocol);
    expect(parsed?.id).toBe(tx.summary.clubId);
    expect(parsed?.club).toEqual(tx.summary.nextClub);
    return parsed!;
  };
  return { protocol, source, context, read };
}

describe.skipIf(!hasBundledBlueprint())("Backer clubs with the compiled validators", () => {
  it("takes a reference to the live campaign, buys, votes and burns the separate club token", async () => {
    const { protocol, source, context, read } = fixture();
    expect(protocol.campaign.policyId).toBe(getDeployment("preprod")!.scriptHash);
    expect(protocol.policyId).toBe(getDeployment("preprod")!.club!.scriptHash);
    expect(protocol.policyId).not.toBe(protocol.campaign.policyId);
    const opened = await buildOpenClubTx({ ...context(9, now), source, terms: offer });
    const input = core.Transaction.fromCbor(core.TxCBOR(opened.cbor)).body().toCore();
    expect(input.referenceInputs).toContainEqual({ txId: source.utxo.input.txHash, index: 0 });
    expect(input.inputs.some(i => i.txId === source.utxo.input.txHash)).toBe(false);
    expect(input.requiredExtraSignatures).toContain(key(9));
    expect(opened.summary.validUntil).toBe(offer.salesClose - 1_000);

    const first = read(opened);
    expect(first.lovelace).toBe(CLUB_RESERVE);
    const sale = await buildClubTx({ ...context(12, now), live: first, action: "buy" });
    const sold = read(sale);
    expect(sold.lovelace).toBe(50n * ada);
    expect(sale.built.outputs[1]).toMatchObject({ address: address(9), value: { lovelace: 60n * ada } });
    const vote = await buildClubTx({ ...context(2, offer.salesClose), live: sold,
      action: "vote", voter: key(2), approve: true });
    const majority = read(vote);
    expect(vote.built.signers.keyHashes).toContain(key(2));
    const settle = async (live: typeof first) => buildClubTx({
      ...context(13, offer.voteClose), live, action: "settle",
    });
    expect((await settle(majority)).summary.recipients.map(r => r.lovelace)).toEqual(
      [10n * ada, 10n * ada, 30n * ada],
    );
    const final = read(await buildClubTx({ ...context(1, offer.salesClose), live: majority,
      action: "vote", voter: key(1), approve: true }));
    const close = await settle(final);
    const body = core.Transaction.fromCbor(core.TxCBOR(close.cbor)).body().toCore();
    expect(body.mint?.get(first.unit as core.AssetId)).toBe(-1n);
    expect(body.outputs.slice(0, 4).map(o => [o.address, o.value.coins])).toEqual([
      [address(9), 10n * ada], [address(10), 10n * ada],
      [address(1), 7_500_000n], [address(2), 22_500_000n],
    ]);
    expect(close.summary.closed).toBe(true);
    expect(close.summary.nextClub).toBeNull();
  }, 30_000);

  it("rejects network drift, redirected local data and actions outside their window before signing", async () => {
    const { source, context, read } = fixture();
    const open = { ...context(9, now), source, terms: offer };
    for (const network of ["mainnet", "preview"] as const) {
      await expect(buildOpenClubTx({ ...open, network })).rejects.toThrow(/preprod/i);
      await expect(buildPublishScriptTx({ ...open, network })).rejects.toThrow(/preprod/i);
    }
    const wrongBuilder = new TxBuilder({ network: "preview" });
    await expect(buildPublishScriptTx({ ...open, builder: wrongBuilder })).rejects.toThrow(/different network/);
    await expect(buildOpenClubTx({ ...open, builder: wrongBuilder })).rejects.toThrow(/different network/);
    await expect(buildOpenClubTx({ ...open, source: { ...source, id: "fa".repeat(32) } }))
      .rejects.toThrow(/original output/);
    const live = read(await buildOpenClubTx(open));
    await expect(buildClubTx({ ...context(12, offer.salesClose), action: "buy", live })).rejects.toThrow();
    await expect(buildClubTx({ ...context(12, offer.voteClose - 1), action: "settle", live })).rejects.toThrow();
    live.club.terms.beneficiary = address(13);
    await expect(buildClubTx({ ...context(12, now), action: "buy", live })).rejects.toThrow(/original output/);
  });

  it("checks authenticated balances and differentiates an absent token from an inconsistent provider", async () => {
    const { protocol, source, context, read } = fixture();
    const live = read(await buildOpenClubTx({ ...context(9, now), source, terms: offer }));
    const provider = (...utxos: UTxO[]) => ({ fetchAddressUTxOs: async () => utxos }) as unknown as IFetcher;
    expect(await getClub(provider(live.utxo), protocol, live.id)).toEqual(live);
    await expect(listClubs(provider(live.utxo, live.utxo), protocol)).rejects.toThrow(/duplicate/i);
    const copy = structuredClone(live.utxo);
    copy.input.outputIndex = 2;
    await expect(getClub(provider(live.utxo, copy), protocol, live.id)).rejects.toThrow(/multiple/i);
    copy.output.amount.find(a => a.unit === "lovelace")!.quantity = "10000001";
    await expect(listClubs(provider(copy), protocol)).rejects.toThrow(/unverifiable/i);
    copy.output.amount = [{ unit: "lovelace", quantity: "10000001" }];
    expect(await listClubs(provider(copy), protocol)).toEqual([]);
  });

  it("covers a full eight-member, maximum-text output and transaction size headroom", async () => {
    const { protocol, source, context, read } = fixture(Array(8).fill(125_000_000));
    const live = read(await buildOpenClubTx({ ...context(9, now), source, terms: {
      ...offer, offer: "a".repeat(128), proposal: "b".repeat(160), grant: 10n * ada,
    } }));
    const sold = read(await buildClubTx({ ...context(12, now), action: "buy", live }));
    let voted = sold;
    for (let i = 1; i <= 8; i++) {
      voted = read(await buildClubTx({ ...context(i, offer.salesClose), action: "vote",
        voter: key(i), approve: true, live: voted }));
    }
    const quote = minCoin(output({ address: protocol.address, value: { [voted.unit]: 1n },
      datum: { type: "inline", data: clubDatum(voted.club) } }), DEFAULT_PROTOCOL_PARAMETERS);
    expect(quote).toBeLessThan(CLUB_RESERVE);
    const close = await buildClubTx({ ...context(13, offer.voteClose), action: "settle", live: voted });
    expect(close.summary.recipients).toHaveLength(10);
    // Allow space for additional vkey witnesses without counting them as actual signatures.
    expect(close.cbor.length / 2 + 500).toBeLessThan(11_468);
  }, 60_000);
});
