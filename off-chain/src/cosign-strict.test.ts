import {
  core, DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V3_COST_MODEL_LIST, mConStr1, mConStr2,
  networkConfig, pubKeyAddress, resolveScriptHash, scriptAddress, serializeAddressObj, serializeData, slotAt,
  type Asset, type Data, type UTxO,
} from "@meshsdk/core";
import { expect, it } from "vitest";
import { encodeCampaignDatum, type Campaign } from "./campaign.js";
import { inspectCosignTxStrict, type StrictCosignContext as CosignContext } from "./cosign-strict.js";
import { fields, parseDatum, utf8ToHex } from "./datum.js";

const ADA = 1_000_000n;
const now = 1_750_000_000_000;
const hour = 3_600_000;
const script = "49480100002221200101"; // A small V3 fixture; never submitted.
const policy = resolveScriptHash(script, "V3");
const token = "ab".repeat(32);
const unit = policy + token;
const badge = "ee".repeat(28) + "12";
const campaignAddress = serializeAddressObj(scriptAddress(policy), 0);
const addr = (k: string, stake?: string) => serializeAddressObj(pubKeyAddress(k, stake, false), 0);
const developer = addr("11".repeat(28), "12".repeat(28)), sponsor = addr("22".repeat(28));
const ana = addr("33".repeat(28)), bruno = addr("44".repeat(28)), protocol = addr("55".repeat(28));
await core.Crypto.ready();
function person(seed: number) {
  const sk = core.Ed25519PrivateKey.fromNormalBytes(new Uint8Array(32).fill(seed));
  return { sk, key: sk.toPublic().hash().hex(), address: addr(sk.toPublic().hash().hex()) };
}
const payer = person(1), me = person(2), third = person(3), stranger = person(4);
const hash = (cbor: string) => core.blake2b.hash(core.HexBlob(cbor), 32).toString();
const int = (n: bigint | number) => new core.CborWriter().writeInt(n).encodeAsHex();
const blob = (h: string) => new core.CborWriter().writeByteString(core.hexToBytes(h)).encodeAsHex();
const array = (items: string[]) => new core.CborWriter().writeStartArray(items.length).encodeAsHex() + items.join("");
const asset = (unit: string, n: bigint) => ({ unit, quantity: String(n) });
const ada = (n: bigint) => asset("lovelace", n * ADA);
type Entries = Map<number, string>;
function map(entries: Iterable<[number, string]>) {
  const pairs = [...entries];
  return new core.CborWriter().writeStartMap(pairs.length).encodeAsHex() + pairs.map(([k, v]) => int(k) + v).join("");
}
function out(address: string, assets: Asset[], datum?: string) {
  const txo = new core.TransactionOutput(core.toAddress(address), core.toValue(assets));
  if (datum) txo.setDatum(core.Serialization.Datum.newInlineData(core.PlutusData.fromCbor(core.HexBlob(datum))));
  return txo.toCbor();
}
const input = (hash: string, index: number) => array([blob(hash), int(index)]);
const at = (ms: number) => int(slotAt("preprod", ms));
const burn = "a1581c" + policy + "a15820" + token + "20";
const data = (d: Data) => serializeData(d);
const delivery = utf8ToHex("Delivery 1");
const budget = array([int(500_000), int(100_000_000)]);
const instruction = (tag: number, index: number, action: string) => array([int(tag), int(index), action, budget]);
const pay = (note: string) => data(mConStr1([note]));
const close = instruction(1, 0, data(mConStr1([])));
const models = new core.Costmdls();
models.insert(core.CostModel.newPlutusV3([...DEFAULT_V3_COST_MODEL_LIST]));
const commitment = (rs: string) => core.hashScriptData(models, core.Redeemers.fromCbor(core.HexBlob(rs)))!;
function signature(k: typeof me, body: string) {
  return array([blob(k.sk.toPublic().hex()), blob(k.sk.sign(core.HexBlob(hash(body))).hex())]);
}
const reply = (sigs: string[]) => map([[0, "d90102" + array(sigs)]]);

type Kind = "pay" | "final" | "refund" | "funding" | "empty";
function fixture(kind: Kind = "pay", note = delivery, rate = 200) {
  const paying = kind === "pay" || kind === "final";
  const closes = kind !== "pay";
  const campaign: Campaign = {
    terms: { title: "Epoch reports", brief: "Publish the two reports.", developer, sponsor, reserve: 5n * ADA,
      approvers: [payer.key, me.key, third.key], quorum: 2, goal: 100, minimum: 5, fundingDeadline: now + 2 * hour,
      milestones: [{ unitPrice: 3n * ADA, deadline: now + 3 * hour }, { unitPrice: 7n * ADA, deadline: now + 4 * hour }],
      fee: rate, feeTo: protocol },
    positions: kind === "empty" ? [] : [{ refundTo: ana, units: 25 }, { refundTo: bruno, units: kind === "funding" ? 74 : 75 }],
    evidence: kind === "final" || kind === "refund" ? ["Earlier delivery"] : [],
  };
  const liveCoins = { pay: 1005n, final: 705n, refund: 705n, funding: 995n, empty: 5n }[kind];
  const rawDatum = encodeCampaignDatum(campaign);
  const liveValue = [ada(liveCoins), asset(unit, 1n)];
  const parentOutputs = Array<string>(11).fill(out(payer.address, [ada(5n)]));
  parentOutputs[2] = out(payer.address, [ada(50n), asset(badge, 3n)]);
  parentOutputs[3] = out(payer.address, [ada(5n), asset(badge, 2n)]);
  parentOutputs[10] = out(campaignAddress, liveValue, rawDatum);
  const reference = new core.TransactionOutput(core.toAddress(campaignAddress), core.toValue([ada(10n)]));
  reference.setScriptRef(core.toScriptRef({ code: script, version: "V3" }));
  parentOutputs[5] = reference.toCbor();
  const parent = map([[0, array([])], [1, array(parentOutputs)], [2, int(0)]]);
  const id = hash(parent);
  const live: UTxO = { input: { txHash: id, outputIndex: 10 }, output: { address: campaignAddress, amount: liveValue, plutusData: rawDatum } };
  const ctx: CosignContext = {
    network: "preprod", now, expiresBy: now + 2 * hour, campaign: live, unit,
    payer: { changeAddress: payer.address, paymentKeys: [payer.key] },
    wallet: { signer: me.key, paymentKeys: [me.key, third.key], inputs: [] },
    maxFee: 2n * ADA, maxCollateral: 3n * ADA, params: { ...DEFAULT_PROTOCOL_PARAMETERS }, v3CostModel: DEFAULT_V3_COST_MODEL_LIST,
    readUnspent: async ref => ref.txHash === id ? parent : null,
    evaluateTx: async () => [
      { tag: "SPEND", index: 1, budget: { mem: 100, steps: 200 } },
      ...(closes ? [{ tag: "MINT" as const, index: 0, budget: { mem: 100, steps: 200 } }] : []),
    ],
  };
  const action = paying ? pay(note) : data(mConStr2([]));
  const rs = [instruction(0, 1, action), ...(closes ? [close] : [])];
  const [terms, positions] = fields(parseDatum(rawDatum), 3);
  const next = core.fromJsonToPlutusData({ constructor: 0, fields: [terms, positions, { list: [{ bytes: note }] }] }).toCbor();
  const outputs = [closes ? out(sponsor, [ada(5n)]) : out(campaignAddress, [ada(705n), asset(unit, 1n)], next)];
  if (paying) {
    const gross = kind === "pay" ? 300n : 700n;
    const fee = rate === 200 ? gross / 50n : 0n;
    outputs.push(out(developer, [ada(gross - fee)]));
    if (fee) outputs.push(out(protocol, [ada(fee)]));
  } else {
    for (const p of campaign.positions) outputs.push(out(p.refundTo, [ada(BigInt(p.units) * (kind === "refund" ? 7n : 10n))]));
  }
  outputs.push(out(payer.address, [ada(49n), asset(badge, 3n)]));
  const body: Entries = new Map([[2, int(ADA)], [0, array([input(id, 10), input(id, 2)])], [1, array(outputs)],
    [3, at(now + hour)], [11, blob(commitment(array(rs)))], [13, array([input(id, 3)])],
    [14, array([blob(payer.key), blob(me.key)])], [16, out(payer.address, [asset("lovelace", 3_500_000n), asset(badge, 2n)])],
    [17, int(1_500_000)]]);
  if (closes) body.set(9, burn);
  const witnesses: Entries = new Map([[5, array(rs)], [7, array([script])]]);
  return { ctx, body, witnesses, outputs, rs, id, parent, parentOutputs, campaign, next };
}

type Fixture = ReturnType<typeof fixture>;
function updateParent(f: Fixture) {
  const live = f.ctx.campaign.output;
  f.parentOutputs[10] = out(live.address, live.amount, live.plutusData);
  f.parent = map([[0, array([])], [1, array(f.parentOutputs)], [2, int(0)]]);
  f.id = hash(f.parent);
  f.ctx.campaign.input.txHash = f.id;
  f.ctx.readUnspent = async r => r.txHash === f.id ? f.parent : null;
  f.body.set(0, array([input(f.id, 10), input(f.id, 2)]));
  f.body.set(13, array([input(f.id, 3)]));
}
function tx(f: Fixture, body = map(f.body), sigs = [signature(payer, body)]) {
  const ws = new Map(f.witnesses);
  if (sigs.length) ws.set(0, array(sigs));
  return array([body, map(ws), "f5", "f6"]);
}
function payOutput(f: Fixture, index: number, value: string) {
  f.outputs[index] = value;
  f.body.set(1, array(f.outputs));
}
function withInline(f: Fixture, option: string | undefined) {
  const value = core.toValue([ada(705n), asset(unit, 1n)]).toCbor();
  const parts: Entries = new Map([[0, blob(core.toAddress(campaignAddress).toBytes())], [1, value]]);
  if (option) parts.set(2, option);
  payOutput(f, 0, map(parts));
}
function instructions(f: Fixture, rs: string[]) {
  f.witnesses.set(5, array(rs));
  f.body.set(11, blob(commitment(array(rs))));
}
function referenceMode(f: Fixture, index = 5) {
  f.witnesses.delete(7);
  f.body.set(18, array([input(f.id, index)]));
}
async function accepted(f: Fixture, text = tx(f)) {
  const result = await inspectCosignTxStrict(text, f.ctx);
  if (!result.ok) throw Error(result.reason);
  return result;
}
type Change = (f: Fixture) => unknown;
function rejects(name: string, change: Change, reason: string, kind: Kind = "pay") {
  it(name, async () => {
    const f = fixture(kind);
    const changed = change(f);
    const result = await inspectCosignTxStrict(typeof changed === "string" ? changed : tx(f), f.ctx);
    expect(result).toEqual({ ok: false, reason: expect.stringContaining(reason) });
  });
}

it("shows the next milestone and keeps every previously signed byte", async () => {
  const f = fixture();
  const reviewed = await accepted(f, "  " + tx(f).toUpperCase() + "\n");
  expect(reviewed).toMatchObject({ action: "pay", milestone: 1, locked: 705n * ADA,
    payouts: [{ role: "developer", address: developer, lovelace: 294n * ADA }, { role: "protocol", address: protocol, lovelace: 6n * ADA }],
    evidence: { text: "Delivery 1", hex: delivery }, networkFee: ADA, collateralAtRisk: 1_500_000n,
    signed: [payer.key], missing: [me.key], cbor: tx(f), txHash: hash(map(f.body)), validUntil: now + hour });
  const w = signature(me, map(f.body));
  const merged = await reviewed.mergeWitness(reply([w, signature(third, map(f.body))]));
  expect(merged).toMatchObject({ ok: true, signed: [payer.key, me.key], missing: [] });
  if (!merged.ok) throw Error(merged.reason);
  expect(core.withoutKeyWitnesses(merged.cbor)).toBe(core.withoutKeyWitnesses(tx(f)));
  const again = await accepted(f, merged.cbor);
  expect(again.signed).toEqual([payer.key, me.key]);
  expect(await again.mergeWitness(reply([w]))).toEqual(merged);
});

it("requests the wallet signature for the exact reviewed bytes", async () => {
  const f = fixture();
  const reviewed = await accepted(f);
  const wallet = async (cbor: string, key: string) => {
    expect(cbor).toBe(tx(f));
    expect(key).toBe(me.key);
    return reply([signature(me, map(f.body))]);
  };
  const completed = await reviewed.signWith(wallet);
  expect(completed.missing).toEqual([]);
  const signed = await accepted(f, completed.cbor);
  signed.missing.push(me.key);
  let repeated = false;
  await expect(signed.signWith(async () => { repeated = true; return ""; })).rejects.toThrow(/no missing approver/);
  expect(repeated).toBe(false);
  f.ctx.wallet = { signer: null, paymentKeys: [], inputs: [] };
  const readOnly = await accepted(f);
  let prompted = false;
  await expect(readOnly.signWith(async () => { prompted = true; return ""; })).rejects.toThrow(/no missing approver/);
  expect(prompted).toBe(false);
});

it("shows the last delivery, including its leading byte-order mark", async () => {
  const r = await accepted(fixture("final", "efbbbf61"));
  expect(r).toMatchObject({ action: "pay", milestone: 2, evidence: { text: "\uFEFFa", hex: "efbbbf61" }, locked: 0n,
    payouts: [{ role: "sponsor", lovelace: 5n * ADA }, { role: "developer", lovelace: 686n * ADA }, { role: "protocol", lovelace: 14n * ADA }] });
});
it("preserves non-text delivery evidence as bytes", async () => {
  expect((await accepted(fixture("pay", "ff00"))).evidence).toEqual({ text: null, hex: "ff00" });
});
it("shows no protocol payout when the fee is waived", async () => {
  expect((await accepted(fixture("pay", delivery, 1))).payouts).toEqual([{ role: "developer", address: developer, lovelace: 300n * ADA }]);
});
it.each([["refund", 175n, 525n], ["funding", 250n, 740n]] as const)("shows the complete early %s", async (kind, a, b) => {
  expect(await accepted(fixture(kind))).toMatchObject({ action: "early-refund", locked: 0n, evidence: null,
    payouts: [{ address: sponsor, lovelace: 5n * ADA }, { address: ana, lovelace: a * ADA }, { address: bruno, lovelace: b * ADA }] });
});
it("returns just the reserve if nobody contributed", async () => {
  expect((await accepted(fixture("empty"))).payouts).toEqual([{ role: "sponsor", address: sponsor, lovelace: 5n * ADA }]);
});
it("accepts the independently resolved reference script", async () => {
  const f = fixture(); referenceMode(f);
  expect((await accepted(f)).action).toBe("pay");
});
it("signs the original noncanonical body and preserves its transaction ID", async () => {
  const f = fixture();
  // The fixture deliberately encodes the fee (key 2) ahead of the inputs (key 0).
  const original = map(f.body);
  const canonical = core.TransactionBody.fromCore(core.TransactionBody.fromCbor(core.HexBlob(original)).toCore()).toCbor();
  expect(canonical).not.toBe(original);
  const first = await accepted(f);
  const completed = await first.signWith(async bytes => {
    expect(core.HexBlob.fromBytes(core.readTransactionItems(bytes).top.items[0]!)).toBe(original);
    return reply([signature(me, original)]);
  });
  expect(core.HexBlob.fromBytes(core.readTransactionItems(completed.cbor).top.items[0]!)).toBe(original);
  const final = await accepted(f, completed.cbor);
  expect(final.txHash).toBe(hash(original));
  expect(final.signed).toEqual([payer.key, me.key]);
});

it("keeps an alternative encoding of the signed burn", async () => {
  const f = fixture("final");
  f.body.set(9, burn.slice(0, -2) + "3800"); // Another encoding of -1.
  expect((await accepted(f)).cbor).toBe(tx(f));
});
it("compares the contents of the continuing datum across encodings", async () => {
  const f = fixture();
  const generalConstructor = "d8668200" + f.next.slice(4);
  withInline(f, array([int(1), "d818" + blob(generalConstructor)]));
  expect((await accepted(f)).locked).toBe(705n * ADA);
});
it("allows change split between two outputs to the same payer", async () => {
  const f = fixture();
  f.outputs.splice(-1, 1, out(payer.address, [ada(40n), asset(badge, 2n)]), out(payer.address, [ada(9n), asset(badge, 1n)]));
  f.body.set(1, array(f.outputs));
  expect((await accepted(f)).change).toHaveLength(2);
});
it("accounts for a payer input used on both possible outcomes", async () => {
  const f = fixture();
  f.body.set(13, array([input(f.id, 2)]));
  f.body.set(16, out(payer.address, [asset("lovelace", 48_500_000n), asset(badge, 3n)]));
  expect((await accepted(f)).collateralAtRisk).toBe(1_500_000n);
});
it("joins independently returned copies of the same reviewed body", async () => {
  const f = fixture();
  f.campaign.terms.quorum = 3;
  f.ctx.campaign.output.plutusData = encodeCampaignDatum(f.campaign);
  updateParent(f);
  const next = encodeCampaignDatum({ ...f.campaign, evidence: ["Delivery 1"] });
  payOutput(f, 0, out(campaignAddress, [ada(705n), asset(unit, 1n)], next));
  f.body.set(14, array([payer, me, third].map(p => blob(p.key))));
  const ours = tx(f, map(f.body), [payer, me].map(p => signature(p, map(f.body))));
  const theirs = tx(f, map(f.body), [payer, third].map(p => signature(p, map(f.body))));
  const merged = await (await accepted(f, ours)).combine(theirs);
  expect(merged).toMatchObject({ ok: true, signed: [payer.key, me.key, third.key], missing: [] });
  if (!merged.ok) throw Error(merged.reason);
  expect((await accepted(f, merged.cbor)).missing).toEqual([]);
});
it.each(["body", "flag", "evidence"] as const)("refuses a parallel copy with different %s", async change => {
  const f = fixture(), review = await accepted(f);
  if (change === "body") f.body.set(8, at(now));
  if (change === "evidence") f.witnesses.set(5, array([instruction(0, 1, pay("62"))]));
  const other = change === "flag" ? tx(f).slice(0, -4) + "f4f6" : tx(f);
  expect(await review.combine(other)).toEqual({ ok: false, reason: expect.stringContaining("different transaction") });
});
it("uses the chain and wallet snapshot taken at the beginning of inspection", async () => {
  const f = fixture(), lookup = f.ctx.readUnspent;
  f.ctx.readUnspent = ref => { f.ctx.payer.changeAddress = stranger.address; return lookup(ref); };
  expect((await accepted(f)).payer).toBe(payer.address);
});
it("can refund a campaign whose historical text is not valid UTF-8", async () => {
  const f = fixture("refund");
  f.ctx.campaign.output.plutusData = f.ctx.campaign.output.plutusData!.replace(utf8ToHex("Earlier delivery"), "ff".repeat(16));
  updateParent(f);
  expect((await accepted(f)).payouts[1]).toEqual({ role: "refund", address: ana, lovelace: 175n * ADA });
});
it("records the signature of a separate collateral owner", async () => {
  const f = fixture();
  f.parentOutputs[3] = out(stranger.address, [ada(5n), asset(badge, 2n)]);
  updateParent(f);
  f.ctx.payer.paymentKeys = [payer.key, stranger.key];
  const unsigned = map(f.body);
  expect(await inspectCosignTxStrict(tx(f), f.ctx)).toEqual({ ok: false, reason: expect.stringContaining("must sign") });
  const reviewed = await accepted(f, tx(f, unsigned, [signature(payer, unsigned), signature(stranger, unsigned)]));
  expect(reviewed.signed).toEqual([payer.key, stranger.key]);
  expect(reviewed.missing).toEqual([me.key]);
});

for (const key of [4, 5, 6, 7, 19, 20, 21, 22, 99]) {
  rejects("refuses body field " + key + " even when empty", f => f.body.set(key, "80"), "cannot approve");
}
for (const key of [0, 1, 2, 3, 11, 13, 14, 17]) {
  rejects("requires body field " + key, f => f.body.delete(key), "is missing");
}
for (const key of [1, 2, 3, 4, 6, 8]) {
  rejects("refuses extra witness field " + key, f => f.witnesses.set(key, "80"), "cannot approve");
}
rejects("rejects duplicate body fields", f => tx(f, map([...f.body, [2, int(ADA)]])), "two values");
rejects("rejects duplicate witness fields", f => array([map(f.body), map([...f.witnesses, [5, array(f.rs)]]), "f5", "f6"]), "two values");
rejects("rejects an attached message", f => tx(f).slice(0, -2) + "a0", "four parts");
rejects("rejects a legacy envelope", f => "83" + tx(f).slice(2, -2), "four parts");
rejects("rejects a false validity flag", f => tx(f).slice(0, -4) + "f4f6", "marked as failing");
rejects("requires a literal validity flag", f => tx(f).slice(0, -4) + "01f6", "marked as failing");
rejects("rejects trailing bytes", f => tx(f) + "00", "could not verify");
rejects("rejects the wrong network", f => f.body.set(15, int(1)), "different network");
rejects("requires a working network clock", f => {
  const network = networkConfig("preprod");
  f.ctx.network = { ...network, slotConfig: { ...network.slotConfig, slotLength: 0 } };
}, "clock");
rejects("rejects an unrelated deployment", f => { f.ctx.unit = "00" + unit.slice(2); }, "deployment");
rejects("rejects a short token name", f => { f.ctx.unit = unit.slice(0, -2); }, "deployment");
rejects("rejects a campaign at the wrong address", f => { f.ctx.campaign.output.address = sponsor; }, "deployment");
rejects("rejects a script attached to the live campaign", f => { f.ctx.campaign.output.scriptRef = script; }, "deployment");
rejects("requires exact campaign backing", f => { f.ctx.campaign.output.amount[0] = ada(1004n); }, "hold exactly");
rejects("requires the campaign token", f => { f.ctx.campaign.output.amount.pop(); }, "money and token");
rejects("authenticates the campaign datum independently of the app's snapshot", f => {
  f.ctx.campaign.output.plutusData = f.ctx.campaign.output.plutusData!.replace(utf8ToHex("Epoch"), utf8ToHex("Other"));
}, "original payment on this chain");
rejects("rejects a different live outpoint", f => { f.ctx.campaign.input.outputIndex++; }, "selected campaign");
rejects("rejects an invalid output index", f => f.body.set(13, array([input(f.id, 65536)])), "valid previous payment");
rejects("rejects a repeated input", f => f.body.set(0, array([input(f.id, 10), input(f.id, 2), input(f.id, 2)])), "listed twice");
rejects("requires collateral", f => f.body.set(13, array([])), "number of collateral");
rejects("respects the network's collateral count", f => { f.ctx.params.maxCollateralInputs = 0; }, "number of collateral");
rejects("rejects a reference that is also spent", f => { referenceMode(f, 2); }, "also being spent");
rejects("rejects an extra reference", f => f.body.set(18, array([input(f.id, 5)])), "one copy");
rejects("requires a script", f => f.witnesses.delete(7), "one copy");
rejects("requires the actual published reference", f => { referenceMode(f, 1); }, "published campaign");
rejects("requires the pinned attached script", f => f.witnesses.set(7, array([blob("abcd")])), "selected campaign contract");
rejects("rejects a second attached script", f => f.witnesses.set(7, array([script, script])), "selected campaign contract");
for (const index of [2, 3]) {
  rejects("protects wallet outpoint " + index, f => { f.ctx.wallet.inputs = [{ txHash: f.id, outputIndex: index }]; }, "from your wallet");
}
rejects("protects another key of the same wallet", f => { f.ctx.wallet.paymentKeys = [me.key, payer.key]; }, "key from your wallet");
rejects("requires a confirmed payer address", f => { f.ctx.payer.changeAddress = stranger.address; }, "change address");
rejects("requires every funding key to belong to the payer", f => { f.ctx.payer = { changeAddress: stranger.address, paymentKeys: [stranger.key] }; }, "belong to the fee payer");
rejects("refuses a missing chain lookup", f => { f.ctx.readUnspent = async () => null; }, "original transaction");
rejects("rejects a provider that relabels the input", f => { f.ctx.readUnspent = async () => f.parent.replace(core.toAddress(payer.address).toBytes(), core.toAddress(me.address).toBytes()); }, "original transaction");
rejects("requires an existing previous output", f => f.body.set(13, array([input(f.id, 99)])), "does not exist");
rejects("requires the payer's signature first", f => tx(f, map(f.body), []), "must sign");
rejects("rejects a signature for different bytes", f => tx(f, map(f.body), [signature(payer, "a0")]), "does not match");
rejects("rejects an unrelated signature", f => tx(f, map(f.body), [signature(payer, map(f.body)), signature(stranger, map(f.body))]), "unrelated key");
rejects("rejects a repeated signature", f => tx(f, map(f.body), Array(2).fill(signature(payer, map(f.body)))), "signature is listed twice");
for (const keys of [[me], [payer, me, third], [payer, stranger], [me, me]]) {
  rejects("requires an exact campaign quorum " + keys.map(k => k.key.slice(0, 2)).join(" "), f => f.body.set(14, array(keys.map(k => blob(k.key)))), "exact quorum");
}
rejects("requires the person inspecting to be selected", f => { f.ctx.wallet.signer = third.key; }, "requested approvers");
rejects("requires the selected key to belong to this wallet", f => { f.ctx.wallet.paymentKeys = [third.key]; }, "requested approvers");
rejects("checks the commitment even on the last delivery", f => f.witnesses.set(5, array([instruction(0, 1, pay("62")), close])), "does not commit", "final");
rejects("checks the spending input's sorted index", f => instructions(f, [instruction(0, 0, pay(delivery))]), "different input");
rejects("rejects contributions", f => instructions(f, [instruction(0, 1, "d87980")]), "does not pay a milestone");
rejects("rejects a refund with extra instructions", f => instructions(f, [instruction(0, 1, data(mConStr2(["aa"]))), close]), "does not pay", "refund");
rejects("requires all units sold before paying", f => instructions(f, [instruction(0, 1, pay(delivery)), close]), "not ready", "funding");
for (const note of ["", "ff".repeat(129), utf8ToHex("Earlier delivery")]) {
  rejects("requires new evidence of the allowed length " + note.length, f => instructions(f, [instruction(0, 1, pay(note)), close]), "evidence must be new", "final");
}
rejects("rejects minting during a continuing payment", f => f.body.set(9, burn), "kept or burned");
rejects("requires the burn on close", f => f.body.delete(9), "kept or burned", "refund");
rejects("rejects a different burn", f => f.body.set(9, burn.replace(token, "cd".repeat(32))), "kept or burned", "final");
rejects("requires the close instruction", f => instructions(f, [f.rs[0]]), "additional contract", "final");
rejects("requires the correct close purpose", f => instructions(f, [f.rs[0], instruction(1, 0, "d87980")]), "additional contract", "refund");
rejects("rejects another spending instruction", f => instructions(f, [...f.rs, f.rs[0]]), "additional contract");
rejects("rejects a future start", f => f.body.set(8, at(now + 1000)), "signing window");
rejects("rejects an exclusive end equal to now", f => f.body.set(3, at(now)), "signing window");
rejects("rejects a non-finite clock", f => { f.ctx.now = NaN; }, "signing window");
rejects("respects the chosen expiry", f => { f.ctx.expiresBy = now + hour - 1; }, "chosen expiry");
rejects("caps an early refund at its funding deadline", f => { f.ctx.expiresBy = now + 5 * hour; f.body.set(3, at(now + 2 * hour + 1000)); }, "campaign deadline", "funding");
rejects("caps a payment at its milestone deadline", f => { f.ctx.expiresBy = now + 5 * hour; f.body.set(3, at(now + 3 * hour + 1000)); }, "campaign deadline");

rejects("requires the original terms in the continuation", f => payOutput(f, 0, out(campaignAddress, [ada(705n), asset(unit, 1n)], f.next.replace(utf8ToHex("Epoch"), utf8ToHex("Other")))), "continuing campaign");
rejects("requires the datum inline", f => withInline(f, undefined), "continuing campaign");
rejects("requires the inline datum selector", f => withInline(f, array([int(0), "d818" + blob(f.next)])), "continuing campaign");
rejects("requires the inline datum wrapper", f => withInline(f, array([int(1), "d819" + blob(f.next)])), "continuing campaign");
rejects("rejects an extra inline datum option", f => withInline(f, array([int(1), "d818" + blob(f.next), int(0)])), "continuing campaign");
rejects("rejects a trailing item inside the inline datum", f => withInline(f, array([int(1), "d818" + blob(f.next + "00")])), "continuing campaign");
rejects("requires the updated continuing balance", f => payOutput(f, 0, out(campaignAddress, [ada(704n), asset(unit, 1n)], f.next)), "continuing campaign");
rejects("requires the original stake credential", f => payOutput(f, 1, out(addr("11".repeat(28)), [ada(294n)])), "campaign payout");
rejects("requires a plain payout", f => payOutput(f, 1, out(developer, [ada(294n)], "01")), "campaign payout");
rejects("rejects an extra asset in a payout", f => payOutput(f, 1, out(developer, [ada(294n), asset(badge, 1n)])), "campaign payout");
rejects("requires the exact protocol fee", f => payOutput(f, 2, out(protocol, [ada(5n)])), "campaign payout");
rejects("rejects excess reserve", f => payOutput(f, 0, out(sponsor, [ada(6n)])), "campaign payout", "final");
rejects("rejects excess refund", f => payOutput(f, 1, out(ana, [ada(176n)])), "campaign payout", "refund");
rejects("checks the refund order", f => payOutput(f, 1, f.outputs[2]), "campaign payout", "refund");
rejects("rejects an extra legacy output item", f => payOutput(f, 1, "83" + f.outputs[1].slice(2) + blob("aa".repeat(32))), "unexpected information");
rejects("rejects an unknown output field", f => payOutput(f, 1, map([[0, blob(core.toAddress(developer).toBytes())], [1, int(294n * ADA)], [8, "80"]])), "cannot approve");
rejects("rejects a duplicate asset hidden in change", f => payOutput(f, 3, f.outputs[3].replace("a1411203", "a2411203411203")), "two values");
rejects("rejects an empty token policy", f => payOutput(f, 3, f.outputs[3].replace("a1411203", "a0")), "missing its policy");
rejects("rejects a token name longer than 32 bytes", f => payOutput(f, 3, f.outputs[3].replace("411203", blob("12".repeat(33)) + "03")), "too long");
rejects("rejects an extra item in an output value", f => payOutput(f, 3, array([blob(core.toAddress(payer.address).toBytes()), array([int(ADA), "a0", int(1)])])), "unambiguous amount");
rejects("rejects a zero token quantity", f => payOutput(f, 3, f.outputs[3].replace("411203", "411200")), "invalid amount");
rejects("requires the minimum balance for an output", f => { f.ctx.params.coinsPerUtxoSize = 1_000_000; }, "balance or asset-size");
rejects("checks the network asset-size limit", f => { f.ctx.params.maxValSize = 1; }, "balance or asset-size");
rejects("rejects change diverted to a third party", f => payOutput(f, 3, out(stranger.address, [ada(49n), asset(badge, 3n)])), "directly to the fee payer");
rejects("balances every token in change", f => payOutput(f, 3, out(payer.address, [ada(49n), asset(badge, 2n)])), "change does not account");
rejects("bounds the network fee", f => { f.ctx.maxFee = ADA - 1n; }, "agreed limit");
rejects("bounds the maximum collateral loss", f => { f.ctx.maxCollateral = 1_499_999n; }, "collateral charge");
rejects("requires the ledger's minimum collateral", f => f.body.set(17, int(1_499_999)), "collateral charge");
rejects("balances the failure branch", f => f.body.delete(16), "collateral return does not account");
rejects("returns collateral tokens", f => f.body.set(16, out(payer.address, [asset("lovelace", 3_500_000n)])), "collateral return does not account");
rejects("returns collateral to the payer", f => f.body.set(16, out(stranger.address, [ada(3n)])), "directly to the fee payer");
rejects("prices all remaining signatures", f => {
  Object.assign(f.ctx.params, { priceMem: 0, priceStep: 0, minFeeB: Number(ADA) - tx(f).length / 2 * f.ctx.params.minFeeA });
}, "fee will not cover");
rejects("checks the size with the final signature", f => { f.ctx.params.maxTxSize = tx(f).length / 2; }, "too large");
rejects("requires a successful independent evaluation", f => { f.ctx.evaluateTx = async () => []; }, "all campaign instructions");
rejects("bounds total execution units", f => { f.ctx.params.maxTxExMem = "100"; }, "execution limits");
rejects("rejects insufficient execution budgets", f => { f.ctx.evaluateTx = async () => [{ tag: "SPEND", index: 1, budget: { mem: 500_001, steps: 1 } }]; }, "their budgets");
rejects("fails closed if the chain cannot be reached", f => { f.ctx.evaluateTx = async () => { throw Error("provider details"); }; }, "could not verify");
for (const [description, raw] of [["odd-length text", "abc"], ["a chat claim", '{"action":"pay"}'], ["empty text", ""], ["invalid data", "ff"]] as const) {
  it("declines " + description + " with one sentence", async () => {
    expect(await inspectCosignTxStrict(raw, fixture().ctx)).toEqual({ ok: false, reason: expect.stringMatching(/^[^.!?]+\.$/) });
  });
}
it("bounds the pasted text before decoding", async () => {
  expect(await inspectCosignTxStrict("00".repeat(20_000), fixture().ctx)).toEqual({ ok: false, reason: expect.stringContaining("too long") });
});
it("refuses a sender's JSON even when it contains resolved inputs", async () => {
  const f = fixture();
  expect(await inspectCosignTxStrict(JSON.stringify({ cbor: tx(f), inputs: [] }), f.ctx))
    .toEqual({ ok: false, reason: expect.stringContaining("hexadecimal text") });
});
it.each(["no approval", "wrong body", "trailing byte", "extra field"] as const)("refuses a wallet response with %s", async problem => {
  const f = fixture(), reviewed = await accepted(f), sig = signature(me, map(f.body));
  const cases = {
    "no approval": [reply([signature(third, map(f.body))]), "requested approver"],
    "wrong body": [reply([signature(me, "a0")]), "does not match"],
    "trailing byte": [reply([sig]) + "00", "extra data"],
    "extra field": [map([[0, array([sig])], [5, "80"]]), "cannot approve"],
  };
  expect(await reviewed.mergeWitness(cases[problem][0])).toEqual({ ok: false, reason: expect.stringContaining(cases[problem][1]) });
});
