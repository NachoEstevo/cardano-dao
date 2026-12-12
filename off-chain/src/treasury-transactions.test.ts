import {
  core, DEFAULT_PROTOCOL_PARAMETERS as params, DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST, type IFetcher, mConStr0,
  mConStr1, minCoin, networkConfig, OfflineEvaluator, output, pubKeyAddress, serializeAddressObj,
  serializeData, timeAt, TxBuilder, type UTxO,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import { hasBundledBlueprint } from "./blueprint.js";
import { getDeployment } from "./deployments.js";
import { protocolSettingsData, settingsRefFor } from "./settings.js";
import { buildPublishScriptTx } from "./transactions.js";
import { treasuryDatum, type TreasuryTerms } from "./treasury.js";
import {
  getTreasury, type LiveTreasury, listTreasuries, parseLiveTreasury, resolveTreasuryProtocol,
} from "./treasury-protocol.js";
import {
  buildOpenTreasuryTx, buildTreasuryTx, type BuiltTreasuryTx, type TreasuryAction,
} from "./treasury-transactions.js";

const ada = 1_000_000n;
const key = (i: number) => i.toString(16).padStart(56, "0");
const address = (i: number) => serializeAddressObj(pubKeyAddress(key(i), key(i + 100), i === 2), 0);
const start = 1_800_000_000_000;
const terms: TreasuryTerms = {
  name: "Integration DAO", purpose: "Maintain our integration", offer: "Installation",
  members: [{ refundTo: address(1), units: 25 }, { refundTo: address(2), units: 75 }],
  unitPrice: ada, price: 20n * ada, maxInvoice: 15n * ada, spendLimit: 25n * ada,
  fundingDeadline: start + 300_000, voteWindow: 120_000, closesAt: start + 3_600_000,
};
const review = {
  proposer: key(1), recipient: address(10), title: "Review", evidence: "Report", amount: 10n * ada,
};
const costModels = [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST];
const provider = (...utxos: UTxO[]) => ({ fetchAddressUTxOs: async () => utxos }) as unknown as IFetcher;
const evaluator = new OfflineEvaluator(provider(), "preprod", undefined, costModels);

// Run the final serialized transaction again with its actual inputs, independent of
// the builder's provisional evaluation and the amounts reported in the summary.
async function verify(tx: BuiltTreasuryTx, payer: UTxO[], refs: UTxO[], live?: LiveTreasury) {
  const decoded = core.Transaction.fromCbor(core.TxCBOR(tx.cbor));
  const body = decoded.body().toCore();
  const inputs = live ? [...payer, live.utxo] : payer;
  const outpoint = (u: UTxO) => ({ txId: u.input.txHash, index: u.input.outputIndex });
  const config = networkConfig("preprod");
  expect(timeAt(config, body.validityInterval!.invalidBefore!)).toBe(tx.summary.validFrom);
  expect(timeAt(config, body.validityInterval!.invalidHereafter!)).toBe(tx.summary.validUntil);
  expect(tx.summary.validFrom).toBeLessThan(tx.summary.validUntil);
  expect(body.collaterals?.length).toBeGreaterThan(0);
  for (const collateral of body.collaterals!) expect(payer.map(outpoint)).toContainEqual(collateral);
  expect(body.referenceInputs).toHaveLength(refs.length);
  for (const ref of refs) expect(body.referenceInputs).toContainEqual(outpoint(ref));
  if (live) expect(body.inputs).toContainEqual(outpoint(live.utxo));
  const incoming = body.inputs.map(({ txId, index }) => {
    const input = inputs.find(u => u.input.txHash === txId && u.input.outputIndex === index);
    return BigInt(input!.output.amount.find(a => a.unit === "lovelace")!.quantity);
  });
  expect(body.fee).toBe(tx.summary.fee);
  expect(incoming.reduce((a, b) => a + b)).toBe(body.outputs.reduce((n, o) => n + o.value.coins, body.fee));
  expect(body.outputs.slice(0, tx.summary.recipients.length).map(o => [o.address, o.value.coins]))
    .toEqual(tx.summary.recipients.map(r => [r.address, r.lovelace]));
  const closing = tx.summary.action === "settle";
  expect(tx.summary.closed).toBe(closing);
  for (const o of body.outputs.slice(closing ? 0 : 1)) {
    expect(o.value.assets?.size ?? 0).toBe(0);
    expect(o.datum ?? o.datumHash ?? o.scriptReference).toBeUndefined();
  }
  for (const change of body.outputs.slice(tx.summary.recipients.length)) {
    expect(change.address).toBe(payer[0].output.address);
  }

  const declared = decoded.witnessSet().redeemers()!.values();
  const actual = await evaluator.evaluateTx(tx.cbor, [...inputs, ...refs]);
  expect(actual.map(a => a.tag).sort()).toEqual(closing ? ["MINT", "SPEND"] : [live ? "SPEND" : "MINT"]);
  expect(declared).toHaveLength(actual.length);
  for (const { tag, index, budget } of actual) {
    const purpose = tag === "SPEND" ? core.RedeemerTag.Spend : core.RedeemerTag.Mint;
    const limit = declared.find(r => r.tag() === purpose && r.index() === BigInt(index))!.exUnits();
    expect(budget.mem).toBeGreaterThan(0);
    expect(budget.steps).toBeGreaterThan(0);
    expect(BigInt(budget.mem)).toBeLessThanOrEqual(limit.mem());
    expect(BigInt(budget.steps)).toBeLessThanOrEqual(limit.steps());
  }
  expect(declared.reduce((n, r) => n + r.exUnits().mem(), 0n)).toBeLessThanOrEqual(BigInt(params.maxTxExMem));
  expect(declared.reduce((n, r) => n + r.exUnits().steps(), 0n)).toBeLessThanOrEqual(BigInt(params.maxTxExSteps));
  // Each fixture transaction needs only the payer's key. Leave room for its witness.
  expect(tx.cbor.length / 2 + 128).toBeLessThanOrEqual(params.maxTxSize);
  return body;
}

async function fixture() {
  const settings = settingsRefFor(getDeployment("preprod")!.settings, 0);
  const protocol = resolveTreasuryProtocol(settings);
  const settingsBox = (open: boolean): UTxO => ({
    input: { txHash: "ee".repeat(32), outputIndex: 0 },
    output: {
      address: settings.address, amount: [
        { unit: "lovelace", quantity: "3000000" },
        { unit: settings.policyId + settings.tokenName, quantity: "1" },
      ],
      plutusData: serializeData(mConStr0([
        protocolSettingsData({ open, minQuorum: 2, maxContributors: 1, fee: 200, feeTo: address(15) }),
        mConStr1([]), mConStr1([]),
      ])),
    },
  });
  const settingsUtxo = settingsBox(true);
  let sequence = 0;
  function wallet(actor: number, now = start) {
    const txHash = (++sequence).toString(16).padStart(64, "0");
    return {
      now, network: "preprod" as const, protocol, provider: provider(),
      builder: new TxBuilder({ network: "preprod", params, costModels }),
      payer: {
        changeAddress: address(actor),
        utxos: [500n, 10n].map((amount, outputIndex) => ({
          input: { txHash, outputIndex },
          output: { address: address(actor), amount: [{ unit: "lovelace", quantity: String(amount * ada) }] },
        })),
      },
    };
  }
  const publication = await buildPublishScriptTx(wallet(13));
  const reference = core.getTransactionOutputs(core.TxCBOR(publication.cbor))[0];
  const context = (actor: number, now = start) => ({ ...wallet(actor, now), referenceScriptUtxo: reference });
  function read(tx: BuiltTreasuryTx) {
    const box = core.getTransactionOutputs(core.TxCBOR(tx.cbor))[0];
    const live = parseLiveTreasury(box, protocol);
    expect(live?.id).toBe(tx.summary.treasuryId);
    expect(live?.treasury).toEqual(tx.summary.nextTreasury);
    return live!;
  }
  async function open(input = terms) {
    const ctx = context(1);
    const tx = await buildOpenTreasuryTx({ ...ctx, terms: input, settingsUtxo });
    const body = await verify(tx, ctx.payer.utxos, [reference, settingsUtxo]);
    const live = read(tx);
    expect([...body.mint!]).toEqual([[live.unit, 1n]]);
    expect(body.requiredExtraSignatures).toEqual([key(1)]);
    expect(tx.summary.validUntil).toBeLessThan(input.fundingDeadline);
    return live;
  }
  async function advance(
    live: LiveTreasury, actor: number, now: number, action: Exclude<TreasuryAction, { action: "settle" }>,
  ) {
    const ctx = context(actor, now);
    const tx = await buildTreasuryTx({ ...ctx, live, ...action });
    const body = await verify(tx, ctx.payer.utxos, [reference], live);
    expect(body.mint?.size ?? 0).toBe(0);
    const next = read(tx);
    expect(next.unit).toBe(live.unit);
    if (action.action === "propose") {
      expect(tx.summary.validUntil - tx.summary.validFrom).toBeLessThanOrEqual(120_000);
      expect(next.treasury.pending?.voteClose).toBe(tx.summary.validUntil + live.treasury.terms.voteWindow);
    }
    if (action.action === "join" || action.action === "propose" || action.action === "vote") {
      expect(body.requiredExtraSignatures).toEqual([key(actor)]);
    } else {
      expect(body.requiredExtraSignatures ?? []).toEqual([]);
    }
    return { live: next, payments: body.outputs.slice(1).map(o => [o.address, o.value.coins]) };
  }
  async function settle(live: LiveTreasury, now: number) {
    const ctx = context(13, now);
    const tx = await buildTreasuryTx({ ...ctx, live, action: "settle" });
    const body = await verify(tx, ctx.payer.utxos, [reference], live);
    expect([...body.mint!]).toEqual([[live.unit, -1n]]);
    expect(tx.summary.nextTreasury).toBeNull();
    expect(body.requiredExtraSignatures ?? []).toEqual([]);
    return body.outputs.slice(0, tx.summary.recipients.length).map(o => [o.address, o.value.coins]);
  }
  return { protocol, context, open, advance, settle, settingsBox, settingsUtxo, reference };
}

describe.skipIf(!hasBundledBlueprint())("Treasury transactions with the compiled validator", () => {
  it("pays the two-key invoice, rejects a 75% single-key vote and returns the balance at expiry", async () => {
    const { open, advance, settle, context } = await fixture();
    const initial = await open();
    expect(initial.lovelace).toBe(40n * ada);
    const { live: funded } = await advance(initial, 2, start, { action: "join", member: key(2) });
    expect(funded.lovelace).toBe(115n * ada);
    const { live: proposed } = await advance(funded, 1, start, { action: "propose", invoice: review });
    const { live: first } = await advance(proposed, 1, start, { action: "vote", voter: key(1), approve: true });
    const { live: both } = await advance(first, 2, start, { action: "vote", voter: key(2), approve: true });
    const due = both.treasury.pending!.voteClose;
    await expect(buildTreasuryTx({ ...context(13, due - 1), live: both, action: "resolve" })).rejects.toThrow();
    // Compare two possible histories from the same unspent output.
    const noSale = await advance(both, 13, due, { action: "resolve" });
    expect(await settle(noSale.live, terms.closesAt)).toEqual([
      [address(1), 15n * ada], [address(1), 22_500_000n], [address(2), 67_500_000n],
    ]);
    const { live: sold } = await advance(both, 11, start, { action: "buy" });
    expect(sold.lovelace).toBe(135n * ada);
    expect(sold.treasury.pending).toEqual(both.treasury.pending);
    const paid = await advance(sold, 13, due, { action: "resolve" });
    expect(paid.payments[0]).toEqual([review.recipient, 10n * ada]);
    expect(paid.live.lovelace).toBe(125n * ada);
    const { live: second } = await advance(paid.live, 2, due, {
      action: "propose", invoice: { ...review, proposer: key(2), amount: 15n * ada },
    });
    const { live: majority } = await advance(second, 2, due, { action: "vote", voter: key(2), approve: true });
    await expect(buildTreasuryTx({ ...context(13, terms.closesAt), live: majority, action: "settle" })).rejects.toThrow();
    const rejected = await advance(majority, 13, terms.closesAt, { action: "resolve" });
    expect(rejected.payments.map(([to]) => to)).not.toContain(review.recipient);
    expect(rejected.live.treasury).toMatchObject({ spent: 10n * ada, pending: null, proposers: [key(2), key(1)] });
    expect(await settle(rejected.live, terms.closesAt)).toEqual([
      [address(1), 15n * ada], [address(1), 27_500_000n], [address(2), 82_500_000n],
    ]);
  }, 30_000);

  it("refunds only the founder and reserve at the funding deadline if B never joins", async () => {
    const { open, settle, context } = await fixture();
    const live = await open();
    await expect(buildTreasuryTx({ ...context(13), live, action: "buy" })).rejects.toThrow();
    await expect(buildTreasuryTx({ ...context(13, terms.fundingDeadline - 1), live, action: "settle" })).rejects.toThrow();
    expect(await settle(live, terms.fundingDeadline)).toEqual([[address(1), 15n * ada], [address(1), 25n * ada]]);
  });

  it("keeps a full eight-key state spendable with maximum text, votes and proposal history", async () => {
    const { protocol, open, advance, settle } = await fixture();
    const members = Array.from({ length: 8 }, (_, i) => ({ refundTo: address(i + 1), units: 125_000_000 }));
    let live = await open({
      ...terms, name: "n".repeat(64), purpose: "p".repeat(256), offer: "o".repeat(128),
      members, unitPrice: 1n, price: 20_000_001n,
    });
    for (let i = 2; i <= 8; i++) {
      live = (await advance(live, i, start, { action: "join", member: key(i) })).live;
    }
    let now = start;
    for (let i = 1; i <= 8; i++) {
      live = (await advance(live, i, now, {
        action: "propose", invoice: { ...review, proposer: key(i), title: "t".repeat(128), evidence: "e".repeat(128) },
      })).live;
      if (i < 8) {
        now = live.treasury.pending!.voteClose;
        live = (await advance(live, 13, now, { action: "resolve" })).live;
      }
    }
    for (let i = 1; i <= 8; i++) {
      live = (await advance(live, i, now, { action: "vote", voter: key(i), approve: i !== 1 })).live;
    }
    live = (await advance(live, 1, now, { action: "vote", voter: key(1), approve: true })).live;
    expect(live.treasury.pending!.ballots[0]).toEqual({ voter: key(1), approve: true });
    live = (await advance(live, 11, now, { action: "buy" })).live;
    expect(live.treasury.proposers).toHaveLength(8);
    expect(live.treasury.pending!.ballots).toHaveLength(8);
    const required = minCoin(output({
      address: protocol.address, value: { [live.unit]: 1n },
      datum: { type: "inline", data: treasuryDatum(live.treasury) },
    }), params);
    expect(required).toBeLessThan(15n * ada);
    const paid = await advance(live, 13, live.treasury.pending!.voteClose, { action: "resolve" });
    expect(paid.payments[0]).toEqual([review.recipient, 10n * ada]);
    expect(await settle(paid.live, terms.closesAt)).toEqual([
      [address(1), 15n * ada],
      ...members.map(({ refundTo }, i) => [refundTo, i === 7 ? 126_250_001n : 126_250_000n]),
    ]);
  }, 60_000);

  it("distinguishes a missing treasury from a malformed balance, duplicate outpoint or repeated token", async () => {
    const { protocol, open, reference } = await fixture();
    const live = await open();
    expect(await listTreasuries(provider(reference, live.utxo), protocol)).toEqual([live]);
    expect(await getTreasury(provider(live.utxo), protocol, live.id)).toEqual(live);
    expect(await getTreasury(provider(), protocol, live.id)).toBeNull();
    await expect(listTreasuries(provider(live.utxo, live.utxo), protocol)).rejects.toThrow();
    const copy = structuredClone(live.utxo);
    copy.input.txHash = "cc".repeat(32);
    await expect(getTreasury(provider(live.utxo, copy), protocol, live.id)).rejects.toThrow();
    copy.output.amount.find(a => a.unit === "lovelace")!.quantity = "40000001";
    expect(parseLiveTreasury(copy, protocol)).toBeNull();
    await expect(getTreasury(provider(copy), protocol, live.id)).rejects.toThrow();
  });

  it("requires open authenticated Settings, matching networks and unmodified live data before signing", async () => {
    const { context, open, settingsUtxo, settingsBox, protocol } = await fixture();
    const input = { ...context(1), terms, settingsUtxo };
    const live = await open();
    for (const network of ["mainnet", "preview"] as const) {
      await expect(buildPublishScriptTx({ ...input, network })).rejects.toThrow(/preprod/i);
      await expect(buildOpenTreasuryTx({ ...input, network })).rejects.toThrow(/preprod/i);
      await expect(buildTreasuryTx({ ...context(2), network, live, action: "join", member: key(2) }))
        .rejects.toThrow(/preprod/i);
    }
    const builder = new TxBuilder({ network: "preview" });
    await expect(buildOpenTreasuryTx({ ...input, builder })).rejects.toThrow(/network/i);
    await expect(buildPublishScriptTx({ ...input, builder })).rejects.toThrow(/network/i);
    const wrong = { ...protocol, policyId: key(9) };
    await expect(buildOpenTreasuryTx({ ...input, protocol: wrong })).rejects.toThrow();
    await expect(buildOpenTreasuryTx({ ...input, settingsUtxo: settingsBox(false) })).rejects.toThrow();
    const tokenless = settingsBox(true);
    tokenless.output.amount.pop();
    await expect(buildOpenTreasuryTx({ ...input, settingsUtxo: tokenless })).rejects.toThrow();
    live.treasury.terms.price += ada;
    await expect(buildTreasuryTx({ ...context(2), live, action: "join", member: key(2) })).rejects.toThrow();
  });
});
