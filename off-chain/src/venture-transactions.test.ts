import {
  core, DEFAULT_PROTOCOL_PARAMETERS as params, DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST, type IFetcher, keySigner,
  mConStr0, mConStr1, minCoin, minFee, networkConfig, OfflineEvaluator, output,
  pubKeyAddress, serializeAddressObj, serializeData, signedKeyHashes, timeAt, TxBuilder, type UTxO,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import { hasBundledBlueprint } from "./blueprint.js";
import { getDeployment } from "./deployments.js";
import { campaignTokenName } from "./protocol.js";
import { protocolSettingsData, settingsRefFor } from "./settings.js";
import { buildPublishScriptTx } from "./transactions.js";
import { ventureDatum, type VentureTerms } from "./venture.js";
import {
  getVenture, type LiveVenture, listVentures, parseLiveVenture, resolveVentureProtocol,
} from "./venture-protocol.js";
import {
  buildOpenVentureTx, buildVentureTx, type BuiltVentureTx, type VentureAction,
} from "./venture-transactions.js";

const ada = 1_000_000n;
const start = 1_800_000_000_000;
const costModels = [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST];
const config = networkConfig("preprod");
const provider = (...utxos: UTxO[]) => ({
  fetchAddressUTxOs: async (address: string) => utxos.filter(u => u.output.address === address),
}) as unknown as IFetcher;
const evaluator = new OfflineEvaluator(provider(), "preprod", undefined, costModels);

// Synthetic Ed25519 identities with full testnet base addresses, including script staking.
function actor(seed: number) {
  const key = core.Ed25519PrivateKey.fromNormalBytes(new Uint8Array(32).fill(seed));
  const hash = key.toPublic().hash().hex();
  const stake = seed.toString(16).padStart(56, "a");
  const address = serializeAddressObj(pubKeyAddress(hash, stake, seed === 2), 0);
  return { hash, address, signer: keySigner(key.hex()) };
}
type Actor = ReturnType<typeof actor>;

// Execute the final signed bytes against the actual funding and reference outputs.
// An incorrect change, extra signer or script budget can pass a datum-only test.
async function verify(tx: BuiltVentureTx, payer: Actor, funds: UTxO[], refs: UTxO[], live?: LiveVenture) {
  const { built, summary } = tx;
  await built.sign({ signers: [payer.signer], partial: false });
  const signed = built.signedTx!;
  const decoded = core.Transaction.fromCbor(core.TxCBOR(signed));
  const body = decoded.body().toCore();
  expect(decoded.body().hash()).toBe(tx.txHash);
  expect(core.withoutKeyWitnesses(signed)).toBe(core.withoutKeyWitnesses(tx.cbor));
  expect(await signedKeyHashes(signed)).toEqual([payer.hash]);
  const publicAction = summary.action === "resolve" || summary.action === "settle";
  expect(body.requiredExtraSignatures ?? []).toEqual(publicAction ? [] : [payer.hash]);
  expect(timeAt(config, body.validityInterval!.invalidBefore!)).toBe(summary.validFrom);
  expect(timeAt(config, body.validityInterval!.invalidHereafter!)).toBe(summary.validUntil);
  expect(summary.validFrom).toBeGreaterThan(0);
  expect(summary.validUntil).toBeGreaterThan(summary.validFrom);
  expect(summary.validUntil - summary.validFrom).toBeLessThanOrEqual(6 * 3_600_000);

  const point = (u: UTxO) => ({ txId: u.input.txHash, index: u.input.outputIndex });
  expect(body.referenceInputs ?? []).toHaveLength(refs.length);
  for (const ref of refs) expect(body.referenceInputs).toContainEqual(point(ref));
  expect(body.collaterals?.length).toBeGreaterThan(0);
  for (const input of body.collaterals!) expect(funds.map(point)).toContainEqual(input);
  const inputs: UTxO[] = live ? [live.utxo, ...funds] : funds;
  expect(body.inputs).toContainEqual(point(live?.utxo ?? funds[0]));
  const incoming = body.inputs.reduce((sum, { txId, index }) => {
    const u = inputs.find(u => u.input.txHash === txId && u.input.outputIndex === index)!;
    return sum + BigInt(u.output.amount.find(a => a.unit === "lovelace")!.quantity);
  }, 0n);
  expect(incoming).toBe(body.outputs.reduce((sum, o) => sum + o.value.coins, body.fee));
  expect(body.outputs.slice(0, summary.recipients.length).map(o => [o.address, o.value.coins]))
    .toEqual(summary.recipients.map(r => [r.address, r.lovelace]));
  for (const change of body.outputs.slice(summary.recipients.length)) expect(change.address).toBe(payer.address);
  expect(summary.closed).toBe(summary.nextVenture === null);
  for (const o of body.outputs.slice(summary.closed ? 0 : 1)) {
    expect(o.value.assets?.size ?? 0).toBe(0);
    expect(o.datum ?? o.datumHash ?? o.scriptReference).toBeUndefined();
  }
  if (live) {
    expect(summary.ventureId).toBe(live.id);
    expect([...(body.mint ?? [])]).toEqual(summary.closed ? [[live.unit, -1n]] : []);
  }

  const known = [...inputs, ...refs];
  expect(body.fee).toBe(summary.fee);
  expect(body.fee).toBe(minFee(built.prototype, { params, vkeyWitnesses: 1, inputs: known }));
  expect(signed.length / 2).toBeLessThanOrEqual(params.maxTxSize);
  const declared = decoded.witnessSet().redeemers()!.values();
  const actual = await evaluator.evaluateTx(signed, known);
  expect(actual.map(a => a.tag).sort()).toEqual(summary.closed ? ["MINT", "SPEND"] : [live ? "SPEND" : "MINT"]);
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
  return body;
}

async function fixture(script: "reference" | "inline" = "reference") {
  await core.Crypto.ready();
  const backers = Array.from({ length: 7 }, (_, i) => actor(i + 1));
  const [developer, buyer, outsider, feeTo] = [8, 9, 10, 11].map(actor);
  const terms: VentureTerms = {
    title: "Report tool", brief: "Build a report exporter.", offer: "Install the exporter",
    developer: developer.address, goal: 5, unitPrice: 25n * ada, minimumYes: 4, quorum: 2,
    fundingDeadline: start + 300_000, deliveryDeadline: start + 600_000, voteClose: start + 900_000,
    price: 100n * ada, perSale: 40n * ada, saleWindow: 600_000, fee: 200, feeTo: feeTo.address,
  };
  const settings = settingsRefFor(getDeployment("preprod")!.settings, 0);
  const protocol = resolveVentureProtocol(settings);
  const rules = { open: true, minQuorum: 2, maxContributors: 7, fee: 200, feeTo: feeTo.address };
  function settingsBox(overrides: Partial<typeof rules> = {}): UTxO {
    return {
      input: { txHash: "ee".repeat(32), outputIndex: 0 },
      output: {
        address: settings.address, amount: [
          { unit: "lovelace", quantity: "3000000" },
          { unit: settings.policyId + settings.tokenName, quantity: "1" },
        ],
        plutusData: serializeData(mConStr0([
          protocolSettingsData({ ...rules, ...overrides }), mConStr1([]), mConStr1([]),
        ])),
      },
    };
  }
  let sequence = 0;
  function wallet(payer: Actor, now = start) {
    const txHash = (++sequence).toString(16).padStart(64, "0");
    return {
      network: "preprod" as const, now, protocol, provider: provider(),
      builder: new TxBuilder({ network: "preprod", params, costModels }),
      payer: {
        changeAddress: payer.address,
        utxos: [500n, 10n].map((amount, outputIndex) => ({
          input: { txHash, outputIndex },
          output: { address: payer.address, amount: [{ unit: "lovelace", quantity: String(amount * ada) }] },
        })),
      },
    };
  }
  const references: UTxO[] = [];
  if (script === "reference") {
    const publication = await buildPublishScriptTx(wallet(outsider));
    await publication.built.sign({ signers: [outsider.signer], partial: false });
    expect(publication.built.signedTx!.length / 2).toBeLessThanOrEqual(params.maxTxSize);
    references.push(core.getTransactionOutputs(core.TxCBOR(publication.built.signedTx!))[0]);
  }
  const context = (payer: Actor, now = start) => ({
    ...wallet(payer, now), referenceScriptUtxo: references[0] ?? null,
  });

  function read(tx: BuiltVentureTx) {
    const box = core.getTransactionOutputs(core.TxCBOR(tx.built.signedTx!))[0];
    const live = parseLiveVenture(box, protocol);
    expect(live?.id).toBe(tx.summary.ventureId);
    expect(live?.venture).toEqual(tx.summary.nextVenture);
    return live!;
  }
  async function open(input = terms) {
    const settingsUtxo = settingsBox();
    const ctx = { ...wallet(developer), provider: provider(settingsUtxo, ...references) };
    const tx = await buildOpenVentureTx({ ...ctx, terms: input });
    const seed = ctx.payer.utxos[0].input;
    expect(tx.summary.ventureId).toBe(campaignTokenName(seed));
    expect(tx.summary.validUntil).toBeLessThan(input.fundingDeadline);
    const body = await verify(tx, developer, ctx.payer.utxos, [...references, settingsUtxo]);
    const live = read(tx);
    expect([...body.mint!]).toEqual([[live.unit, 1n]]);
    return live;
  }
  async function step(live: LiveVenture, actor: Actor, action: VentureAction, now = start) {
    const ctx = context(actor, now);
    const tx = await buildVentureTx({ ...ctx, live, ...action });
    expect(tx.summary.action).toBe(action.action);
    await verify(tx, actor, ctx.payer.utxos, references, live);
    return tx;
  }
  async function back(live: LiveVenture, payer: Actor, units = 1) {
    return read(await step(live, payer, { action: "back", refundTo: payer.address, units }));
  }
  async function vote(live: LiveVenture, payer: Actor, approve = true) {
    return read(await step(live, payer, { action: "vote", voter: payer.hash, approve }));
  }
  return {
    protocol, context, settingsBox, terms, open, backers, developer, buyer, outsider, feeTo,
    reference: references[0], step, read, back, vote,
  };
}

describe.skipIf(!hasBundledBlueprint())("Backer projects with the compiled validator", () => {
  it("pays only from yes deposits, refunds the abstention and shares a sale with the paying keys", async () => {
    const {
      open, back, vote, read, step, backers, buyer, outsider, developer, terms, feeTo, protocol, context,
    } = await fixture();
    const [a, b, c] = backers;
    const opened = await open();
    expect(opened.lovelace).toBe(15n * ada);
    const first = await back(opened, a);
    const second = await back(first, b, 3);
    const funded = await back(second, c);
    expect(funded.lovelace).toBe(140n * ada);
    const delivered = read(await step(funded, developer, { action: "deliver", evidence: "Release 1" }));
    await expect(buildVentureTx({
      ...context(outsider), live: delivered, action: "vote", voter: outsider.hash, approve: true,
    })).rejects.toThrow();
    await expect(buildVentureTx({
      ...context(a, terms.voteClose), live: delivered, action: "vote", voter: a.hash, approve: true,
    })).rejects.toThrow();
    const initial = await vote(delivered, a, false);
    const majority = await vote(initial, b);
    const approved = await vote(majority, a);
    expect(approved.venture.ballots).toEqual([{ voter: a.hash, approve: true }, { voter: b.hash, approve: true }]);
    await expect(buildVentureTx({
      ...context(outsider, terms.voteClose - 1), live: approved, action: "resolve",
    })).rejects.toThrow();

    const late = terms.voteClose + 18_000_123;
    const resolution = await step(approved, outsider, { action: "resolve" }, late);
    expect(resolution.summary.recipients).toEqual([
      { role: "venture", address: protocol.address, lovelace: 15n * ada },
      { role: "developer", address: developer.address, lovelace: 98n * ada },
      { role: "fee", address: feeTo.address, lovelace: 2n * ada },
      { role: "refund", address: c.address, lovelace: 25n * ada },
    ]);
    const selling = read(resolution);
    expect(resolution.summary.validUntil).toBeLessThanOrEqual(late + 180_000);
    const close = resolution.summary.validUntil + terms.saleWindow;
    expect(selling.venture).toEqual({ ...approved.venture, salesClose: close });
    await expect(buildVentureTx({
      ...context(buyer, late), live: selling, action: "buy", buyer: buyer.address,
    })).rejects.toThrow();
    const buy = { action: "buy" as const, buyer: buyer.hash.toUpperCase() };
    // A sponsor's input witness cannot substitute for the sole named buyer.
    const sponsored = await buildVentureTx({ ...context(outsider, late), live: selling, ...buy });
    expect(sponsored.summary.purchase).toEqual({ buyer: buyer.hash, price: 100n * ada });
    expect(resolution.summary.purchase).toBeUndefined();
    await sponsored.built.sign({ signers: [outsider.signer] });
    expect(sponsored.built.missing.map(k => k.keyHash)).toEqual([buyer.hash]);
    await sponsored.built.sign({ signers: [buyer.signer], partial: false });
    const signed = sponsored.built.signedTx!;
    expect((await signedKeyHashes(signed)).sort()).toEqual([outsider.hash, buyer.hash].sort());
    expect(core.Transaction.fromCbor(core.TxCBOR(signed)).body().toCore().requiredExtraSignatures)
      .toEqual([buyer.hash]);
    const sale = await step(selling, buyer, buy, late + 1_000);
    expect(sale.summary.validUntil).toBe(close);
    expect(sale.summary.recipients).toEqual([
      { role: "venture", address: protocol.address, lovelace: 55n * ada },
      { role: "developer", address: developer.address, lovelace: 60n * ada },
    ]);
    const sold = read(sale);
    expect(sold.venture).toEqual({ ...selling.venture, sales: 1 });
    await expect(buildVentureTx({ ...context(buyer, close), live: sold, ...buy })).rejects.toThrow();
    await expect(buildVentureTx({ ...context(outsider, close - 1), live: sold, action: "settle" })).rejects.toThrow();
    const settlement = await step(sold, outsider, { action: "settle" }, close);
    expect(settlement.summary.closed).toBe(true);
    expect(settlement.summary.recipients).toEqual([
      { role: "reserve", address: developer.address, lovelace: 15n * ada },
      { role: "share", address: a.address, lovelace: 10n * ada },
      { role: "share", address: b.address, lovelace: 30n * ada },
    ]);
  }, 30_000);

  it("burns and refunds from the right deadline for short funding, missing evidence or a single affirmative key", async () => {
    const { open, back, vote, read, step, backers, outsider, developer, terms, context } = await fixture();
    const [a, b] = backers;
    const partial = await back(await open(), a, 4);
    const full = await back(partial, b);
    const delivered = read(await step(full, developer, { action: "deliver", evidence: "Release" }));
    const single = await vote(delivered, a);
    const refunds = [
      { role: "reserve", address: developer.address, lovelace: 15n * ada },
      { role: "refund", address: a.address, lovelace: 100n * ada },
      { role: "refund", address: b.address, lovelace: 25n * ada },
    ];
    for (const [live, due, expected] of [
      [partial, terms.fundingDeadline, refunds.slice(0, 2)],
      [full, terms.deliveryDeadline, refunds],
      [delivered, terms.voteClose, refunds],
      [single, terms.voteClose, refunds],
    ] as const) {
      await expect(buildVentureTx({ ...context(outsider, due - 1), live, action: "resolve" })).rejects.toThrow();
      const tx = await step(live, outsider, { action: "resolve" }, due);
      expect(tx.summary.closed).toBe(true);
      expect(tx.summary.recipients).toEqual(expected);
    }
  }, 30_000);

  it("fits the inline validator, seven positions, maximum texts, mixed refunds and seven shares with a remainder", async () => {
    const {
      open, back, read, vote, step, backers, outsider, developer, terms, buyer, protocol,
    } = await fixture("inline");
    let live = await open({
      ...terms, goal: 7, title: "t".repeat(64), brief: "b".repeat(384), offer: "o".repeat(128),
      price: 16n * ada + 1n, perSale: 14n * ada + 1n,
    });
    for (const payer of backers) live = await back(live, payer);
    live = read(await step(live, developer, { action: "deliver", evidence: "é".repeat(64) }));
    for (const [i, payer] of backers.entries()) live = await vote(live, payer, i % 2 === 1);
    const resolve = (state: LiveVenture) => step(state, outsider, { action: "resolve" }, terms.voteClose);
    // Three alternatives from the same vote history, each evaluated against its own input.
    const rejected = await resolve(live);
    expect(rejected.summary.closed).toBe(true);
    expect(rejected.summary.recipients.slice(1)).toEqual(backers.map(({ address }) => ({
      role: "refund", address, lovelace: 25n * ada,
    })));
    live = await vote(live, backers[0]);
    const mixed = await resolve(live);
    expect(mixed.summary.recipients.map(p => p.role)).toEqual([
      "venture", "developer", "fee", "refund", "refund", "refund",
    ]);
    expect(mixed.summary.recipients.slice(3).map(p => p.address)).toEqual([2, 4, 6].map(i => backers[i].address));
    for (const i of [2, 4, 6]) live = await vote(live, backers[i]);
    const selling = read(await resolve(live));
    const sold = read(await step(selling, buyer, { action: "buy", buyer: buyer.hash }, terms.voteClose + 1_000));
    expect(sold.venture.ballots).toHaveLength(7);
    const minimum = minCoin(output({
      address: protocol.address, value: { [sold.unit]: 1n },
      datum: { type: "inline", data: ventureDatum(sold.venture) },
    }), params);
    expect(minimum).toBeLessThan(15n * ada);
    const settled = await step(sold, outsider, { action: "settle" }, sold.venture.salesClose!);
    expect(settled.summary.recipients).toEqual([
      { role: "reserve", address: developer.address, lovelace: 15n * ada },
      ...backers.map(({ address }, i) => ({ role: "share", address, lovelace: i === 6 ? 2_000_001n : 2n * ada })),
    ]);
  }, 60_000);

  it("rejects a tie, omits a sub-minimum fee on approval and returns only the reserve after zero sales", async () => {
    const { open, back, read, vote, step, backers, outsider, developer, terms } = await fixture();
    const [a, b, c] = backers;
    const opened = await open({ ...terms, goal: 4, minimumYes: 3, unitPrice: 2n * ada });
    const funded = await back(await back(await back(opened, a), b), c, 2);
    const delivered = read(await step(funded, developer, { action: "deliver", evidence: "Release" }));
    const tie = await vote(await vote(delivered, a), b);
    const refund = await step(tie, outsider, { action: "resolve" }, terms.voteClose);
    expect(refund.summary.closed).toBe(true);
    expect(refund.summary.recipients.map(p => p.lovelace)).toEqual([15n * ada, 2n * ada, 2n * ada, 4n * ada]);
    const approved = await vote(tie, c);
    const paid = await step(approved, outsider, { action: "resolve" }, terms.voteClose);
    expect(paid.summary.recipients.slice(1)).toEqual([{ role: "developer", address: developer.address, lovelace: 8n * ada }]);
    const selling = read(paid);
    const empty = await step(selling, outsider, { action: "settle" }, selling.venture.salesClose!);
    expect(empty.summary.closed).toBe(true);
    expect(empty.summary.recipients).toEqual([{ role: "reserve", address: developer.address, lovelace: 15n * ada }]);
  }, 30_000);

  it("refuses wrong networks, deployment drift, fake references and incompatible Settings before signing", async () => {
    const { protocol, developer, backers, terms, settingsBox, open, context, reference } = await fixture();
    const input = { ...context(developer), terms, settingsUtxo: settingsBox() };
    const live = await open();
    const back = { ...context(backers[0]), live, action: "back" as const, refundTo: backers[0].address, units: 1 };
    for (const network of ["mainnet", "preview"] as const) {
      await expect(buildPublishScriptTx({ ...input, network })).rejects.toThrow(/preprod/i);
      await expect(buildOpenVentureTx({ ...input, network })).rejects.toThrow(/preprod/i);
      await expect(buildVentureTx({ ...back, network })).rejects.toThrow(/preprod/i);
    }
    const builder = new TxBuilder({ network: "preview" });
    await expect(buildOpenVentureTx({ ...input, builder })).rejects.toThrow(/network/i);
    await expect(buildVentureTx({ ...back, builder })).rejects.toThrow(/network/i);
    const wrong = { ...protocol, policyId: developer.hash };
    await expect(buildOpenVentureTx({ ...input, protocol: wrong })).rejects.toThrow();
    const forged = structuredClone(reference);
    forged.output.scriptHash = protocol.scriptHash;
    delete forged.output.scriptRef;
    await expect(buildVentureTx({ ...back, referenceScriptUtxo: forged })).rejects.toThrow();
    const tokenless = settingsBox();
    tokenless.output.amount.pop();
    for (const settingsUtxo of [
      tokenless, settingsBox({ open: false }), settingsBox({ minQuorum: 3 }),
      settingsBox({ maxContributors: 4 }), settingsBox({ fee: 100 }), settingsBox({ feeTo: developer.address }),
    ]) {
      await expect(buildOpenVentureTx({ ...input, settingsUtxo })).rejects.toThrow();
    }
    await expect(buildOpenVentureTx({ ...input, now: terms.fundingDeadline - 1 })).rejects.toThrow();
  }, 15_000);

  it("authenticates the state token, output balance and decoded terms independently of the caller", async () => {
    const { open, protocol, reference, context, backers } = await fixture();
    const live = await open();
    expect(await getVenture(provider(), protocol, live.id)).toBeNull();
    expect(await listVentures(provider(reference, live.utxo), protocol)).toEqual([live]);
    await expect(listVentures(provider(live.utxo, live.utxo), protocol)).rejects.toThrow();
    const copy = structuredClone(live.utxo);
    copy.input.txHash = "ff".repeat(32);
    await expect(getVenture(provider(live.utxo, copy), protocol, live.id)).rejects.toThrow();
    copy.output.amount.find(a => a.unit === "lovelace")!.quantity = "15000001";
    expect(parseLiveVenture(copy, protocol)).toBeNull();
    await expect(getVenture(provider(copy), protocol, live.id)).rejects.toThrow();
    const back = { ...context(backers[0]), action: "back" as const, refundTo: backers[0].address, units: 1 };
    const redirected = structuredClone(live.venture);
    redirected.terms.developer = backers[2].address;
    for (const changed of [
      { id: "aa".repeat(32) }, { unit: live.unit + "ff" }, { lovelace: live.lovelace + 1n },
      { venture: redirected }, { utxo: copy },
    ]) {
      await expect(buildVentureTx({ ...back, live: { ...live, ...changed } })).rejects.toThrow(/original output/);
    }
  }, 15_000);

  it("binds a contribution to its refund key, and competing contributions to the exact state outpoint", async () => {
    const { open, back, context, backers, outsider, terms, developer, protocol } = await fixture();
    const [a, b] = backers;
    const live = await open();
    const action = { action: "back" as const, refundTo: a.address, units: 1 };
    const sponsored = await buildVentureTx({ ...context(outsider), live, ...action });
    await expect(sponsored.built.sign({ signers: [outsider.signer], partial: false }))
      .rejects.toMatchObject({ code: "MISSING_SIGNATURES" });
    expect(sponsored.built.missing.map(k => k.keyHash)).toEqual([a.hash]);
    expect(sponsored.built.signedTx).toBeUndefined();
    await expect(buildVentureTx({ ...context(a, terms.fundingDeadline), live, ...action })).rejects.toThrow();
    await expect(buildVentureTx({ ...context(a), live, ...action, units: 5 })).rejects.toThrow();
    await expect(buildVentureTx({ ...context(developer), live, action: "deliver", evidence: "Draft" })).rejects.toThrow();
    await expect(buildVentureTx({ ...context(a), live, action: "buy", buyer: a.hash })).rejects.toThrow();
    await expect(buildVentureTx({ ...context(outsider), live, action: "settle" })).rejects.toThrow();

    const first = await back(live, a);
    const competing = await buildVentureTx({ ...context(b), live, ...action, refundTo: b.address });
    const inputs = core.Transaction.fromCbor(core.TxCBOR(competing.cbor)).body().toCore().inputs;
    expect(inputs).toContainEqual({ txId: live.utxo.input.txHash, index: live.utxo.input.outputIndex });
    const current = await getVenture(provider(first.utxo), protocol, live.id);
    expect(inputs).not.toContainEqual({ txId: current!.utxo.input.txHash, index: current!.utxo.input.outputIndex });
    const rebuilt = await back(current!, b);
    expect(rebuilt.venture.positions).toEqual([{ refundTo: a.address, units: 1 }, { refundTo: b.address, units: 1 }]);
  }, 15_000);
});
