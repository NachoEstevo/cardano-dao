import {
  core, minFee, networkConfig, timeAt, type Asset, type IEvaluator,
  type NetworkInput, type Protocol, type UTxO,
} from "@meshsdk/core";
import { campaignBalance, decodeCampaignDatum, paymentSplit, refundAmounts, refundDueAt, unitsLeft } from "./campaign.js";
import { bytes, fields, list, parseAddress, parseDatum, utf8ToHex, type PlutusJson } from "./datum.js";

type Ref = UTxO["input"];
export type CosignContext = {
  campaign: UTxO;             // The selected, currently unspent campaign on this chain.
  unit: string;               // The selected deployment's policy and 32-byte token name.
  network: NetworkInput;
  now: number;                // Trusted chain time and latest acceptable expiry, in ms.
  expiresBy: number;
  maxFee: bigint;
  maxCollateral: bigint;
  payer: { changeAddress: string; paymentKeys: readonly string[] };
  wallet: { signer: string | null; paymentKeys: readonly string[]; inputs: readonly Ref[] }; // Include collateral and HD keys.
  params: Protocol;
  v3CostModel: readonly number[];
  /** On this chain, return the original creating body only for a currently unspent outpoint. */
  readUnspent: (ref: Ref) => Promise<string | null>;
  evaluateTx: IEvaluator["evaluateTx"];
};

type FundedContext = Omit<CosignContext, "campaign">;
export type ReviewContext = Omit<FundedContext, "payer" | "unit">;
type Result<T> = { ok: true } & T | { ok: false; reason: string };
type Payout = { role: "developer" | "protocol" | "sponsor" | "refund"; address: string; lovelace: bigint };
type Signatures = { cbor: string; signed: string[]; missing: string[] };
const refusal = Symbol();
const hex = core.HexBlob.fromBytes;
const hash = (body: core.HexBlob) => core.blake2b.hash(body, 32).toString();
const refId = (ref: Ref) => ref.txHash.toLowerCase() + "#" + ref.outputIndex;
const state = core.Serialization.CborReaderState;

export function check(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason, { cause: refusal });
}

export async function result<T>(work: () => Promise<T>): Promise<Result<T>> {
  try { return { ok: true, ...await work() }; }
  catch (error) {
    return { ok: false, reason: error instanceof Error && error.cause === refusal
      ? error.message : "The app could not verify this transaction with the information available." };
  }
}

function pasted(text: unknown, maxBytes: number) {
  check(typeof text === "string" && text.length <= maxBytes * 2 + 128, "The pasted text is missing or too long.");
  const cbor = text.trim();
  check(cbor.length <= maxBytes * 2 && /^(?:[0-9a-f]{2})+$/i.test(cbor), "Paste the complete transaction or signature as hexadecimal text.");
  return core.HexBlob(cbor.toLowerCase());
}

// Read keys before a decoder can discard a repeated entry.
function readMap<K>(raw: core.HexBlob, readKey: (reader: core.CborReader) => K) {
  const reader = new core.CborReader(raw);
  const found = new Map<K, core.HexBlob>();
  reader.readStartMap();
  while (reader.peekState() !== state.EndMap) {
    const key = readKey(reader);
    check(!found.has(key), "This transaction gives two values for the same field.");
    found.set(key, hex(reader.readEncodedValue()));
  }
  reader.readEndMap();
  check(reader.getBytesRemaining() === 0, "There is extra data after the expected information.");
  return found;
}

function fieldMap(raw: core.HexBlob, required: number[], optional: number[]) {
  const found = readMap(raw, r => Number(r.readUInt()));
  check([...found.keys()].every(k => required.includes(k) || optional.includes(k)), "This transaction includes an action or field the app cannot approve.");
  check(required.every(k => found.has(k)), "Information needed to approve this transaction is missing.");
  return found;
}

function array(raw: core.HexBlob) {
  const reader = new core.CborReader(raw);
  const items: core.HexBlob[] = [];
  reader.readStartArray();
  while (reader.peekState() !== state.EndArray) items.push(hex(reader.readEncodedValue()));
  reader.readEndArray();
  return items;
}

const unsigned = (raw: core.HexBlob) => new core.CborReader(raw).readUInt();
function tokens(raw: core.HexBlob) {
  const assets: Asset[] = [];
  const keyBytes = (r: core.CborReader) => hex(r.readByteString());
  for (const [policy, bundle] of readMap(raw, keyBytes)) {
    const names = readMap(bundle, keyBytes);
    check(policy.length === 56 && names.size > 0, "A group of tokens is missing its policy or its assets.");
    for (const [name, amount] of names) {
      check(name.length <= 64, "A token name is too long to be a Cardano asset.");
      assets.push({ unit: policy + name, quantity: String(new core.CborReader(amount).readInt()) });
    }
  }
  return assets;
}

function output(raw: core.HexBlob, params: Protocol) {
  const modern = new core.CborReader(raw).peekState() === state.StartMap;
  const parts = modern ? fieldMap(raw, [0, 1], [2]) : new Map(array(raw).entries());
  check(modern || parts.size === 2, "A payment contains unexpected information.");
  const address = hex(new core.CborReader(parts.get(0)!).readByteString());
  const value = parts.get(1)!;
  const multi = new core.CborReader(value).peekState() === state.StartArray;
  const amounts = multi ? array(value) : [value];
  check(!multi || amounts.length === 2, "A payment does not give an unambiguous amount.");
  const coin = unsigned(amounts[0]);
  const assets = [{ unit: "lovelace", quantity: String(coin) }, ...(multi ? tokens(amounts[1]) : [])];
  check(assets.every(a => BigInt(a.quantity) > 0n), "An output contains an invalid amount.");
  check(coin >= BigInt(160 + raw.length / 2) * BigInt(params.coinsPerUtxoSize) && value.length / 2 <= params.maxValSize,
    "An output falls outside the network’s balance or asset-size limits.");
  return { address, assets, datum: parts.get(2) };
}

export function matchesValue(assets: Asset[], coin: bigint, unit?: string) {
  return assets.length === (unit ? 2 : 1) &&
    assets.some(a => a.unit === "lovelace" && BigInt(a.quantity) === coin) &&
    (!unit || assets.some(a => a.unit === unit && a.quantity === "1"));
}

function balanced(inputs: Asset[][], returns: Asset[][], charge: bigint) {
  const sums = new Map([["lovelace", -charge]]);
  function add(assets: Asset[], sign: bigint) {
    for (const a of assets) sums.set(a.unit, (sums.get(a.unit) ?? 0n) + sign * BigInt(a.quantity));
  }
  for (const assets of inputs) add(assets, 1n);
  for (const assets of returns) add(assets, -1n);
  return [...sums.values()].every(q => q === 0n);
}

function refs(raw?: core.HexBlob) {
  const items = raw ? core.CborSet.fromCbor(raw, core.TransactionInput.fromCbor).values() : [];
  const refs = items.map(item => ({ txHash: String(item.transactionId()), outputIndex: Number(item.index()) }));
  check(refs.every(r => r.txHash.length === 64 && r.outputIndex >= 0 && r.outputIndex <= 65535), "An input does not identify a valid previous payment.");
  check(new Set(refs.map(refId)).size === refs.length, "The same input is listed twice.");
  return refs.sort((a, b) => a.txHash.localeCompare(b.txHash) || a.outputIndex - b.outputIndex);
}

async function previous(ref: Ref, ctx: ReviewContext) {
  const raw = await ctx.readUnspent(ref);
  check(raw && hash(core.HexBlob(raw)) === ref.txHash, "The app could not confirm an unspent input against its original transaction.");
  const body = core.TransactionBody.fromCbor(core.HexBlob(raw));
  const outputs = body.outputs();
  const out = ref.outputIndex === outputs.length ? body.collateralReturn() : outputs[ref.outputIndex];
  check(out, "An input points to a payment that does not exist.");
  const input = new core.TransactionInput(core.deserializeTxHash(ref.txHash), BigInt(ref.outputIndex));
  return core.fromTxUnspentOutput(new core.TransactionUnspentOutput(input, out));
}

const record = (children: readonly object[]) => ({ constructor: 0n, fields: children });
function campaignState(ctx: CosignContext, networkId: 0 | 1) {
  const { output: live } = ctx.campaign;
  const address = core.scriptHashToBech32(ctx.unit.slice(0, 56), undefined, networkId) as string;
  check(/^[0-9a-f]{120}$/.test(ctx.unit) && live.address === address && !live.scriptRef && !live.scriptHash,
    "The selected campaign does not match this deployment and network.");
  const [terms, positions, history] = fields(parseDatum(live.plutusData!), 3);
  const termsFields = fields(terms, 13);
  const past = list(history).map(bytes);
  // Only these three byte-string fields are opaque to the money model. Use lossless hex
  // as its text view, and retain the original Plutus fields for the continuing output.
  const readable = (data: PlutusJson) => ({ bytes: utf8ToHex(bytes(data)) });
  const modelTerms = record([...termsFields.slice(0, 2).map(readable), ...termsFields.slice(2)]);
  const modelData = record([modelTerms, positions, { list: list(history).map(readable) }]);
  const model = decodeCampaignDatum(core.fromJsonToPlutusData(modelData).toCbor(), networkId);
  check(matchesValue(live.amount, campaignBalance(model), ctx.unit), "The campaign does not hold exactly the money and token recorded for it.");
  return { model, past, continued: (evidence: string) =>
    core.fromJsonToPlutusData(record([terms, positions, { list: [...list(history), { bytes: evidence }] }])).toCbor() };
}

function transition(live: ReturnType<typeof campaignState>, spend: core.Redeemer) {
  const { model, past } = live;
  const data = parseDatum(spend.data().toCbor());
  const payouts: Payout[] = [];
  const pay = data.constructor === 1n;
  let evidence: { hex: string; text: string | null } | null = null;
  let datum: core.HexBlob | undefined;
  let locked = 0n;
  if (pay) {
    const split = paymentSplit(model);
    check(split && unitsLeft(model) === 0, "This campaign is not ready to pay a milestone.");
    const note = bytes(fields(data, 1, 1n)[0]);
    check(note.length >= 2 && note.length <= 256 && !past.includes(note), "The delivery evidence must be new and between 1 and 128 bytes long.");
    let text = null;
    try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(core.hexToBytes(note)); } catch { /* Non-text evidence is displayed as hex. */ }
    evidence = { hex: note, text };
    payouts.push({ role: "developer", address: model.terms.developer, lovelace: split.developer });
    if (split.fee) payouts.push({ role: "protocol", address: model.terms.feeTo, lovelace: split.fee });
    if (past.length + 1 < model.terms.milestones.length) {
      locked = campaignBalance(model) - split.total;
      datum = live.continued(note);
    }
  } else {
    check(data.constructor === 2n && data.fields?.length === 0, "This transaction does not pay a milestone or refund the campaign early.");
    for (const p of refundAmounts(model)) payouts.push({ role: "refund", address: p.refundTo, lovelace: p.lovelace });
  }
  if (!datum) payouts.unshift({ role: "sponsor", address: model.terms.sponsor, lovelace: model.terms.reserve });
  return { action: pay ? "pay" as const : "early-refund" as const, milestone: pay ? past.length + 1 : null, evidence, payouts, locked, datum };
}

type Anchor = { campaign: UTxO; index: number } | { settings: UTxO; published?: Ref; reserve: bigint };

export async function fundingSources(ctx: FundedContext, tx: StrictRequest, anchor: Anchor) {
  const { body, witness, inputs, signer, network: { networkId } } = tx;
  check(signer === null || (tx.requiredSigners.includes(signer) && ctx.wallet.paymentKeys.some(k => k.toLowerCase() === signer)),
    "Your wallet is not one of the requested approvers.");
  const collateral = refs(body.get(13));
  let reference = refs(body.get(18));
  check(collateral.length > 0 && collateral.length <= ctx.params.maxCollateralInputs, "The transaction must provide an allowed number of collateral inputs.");
  const funding = "campaign" in anchor ? inputs.filter((_, i) => i !== anchor.index) : inputs;
  const spent = [...inputs, ...collateral].map(refId);
  check(!reference.some(r => spent.includes(refId(r))), "A reference input is also being spent or pledged as collateral.");
  const attached = witness.has(7);
  if ("settings" in anchor) {
    const settings = refId(anchor.settings.input);
    check(reference.some(r => refId(r) === settings), "The transaction must reference the current Settings.");
    reference = reference.filter(r => refId(r) !== settings);
    if (!attached && tx.network.name === "preprod") {
      check(anchor.published && reference.length === 1 && refId(reference[0]) === refId(anchor.published),
        "The campaign reference is not the registered deployment.");
    }
  }
  check(attached ? !reference.length && ("settings" in anchor || !body.has(18)) : reference.length === 1,
    "The transaction must use exactly one copy of the campaign contract.");
  const script = attached ? [...core.CborSet.fromCbor(witness.get(7)!, core.PlutusV3Script.fromCbor).values()] : [];
  const state = "campaign" in anchor ? anchor.campaign : anchor.settings;
  const confirmed = await previous(state.input, ctx);
  const live = state.output;
  check(confirmed.output.address === live.address && !confirmed.output.scriptRef &&
    confirmed.output.plutusData === live.plutusData?.toLowerCase() &&
    core.toValue(confirmed.output.amount).toCbor() === core.toValue(live.amount).toCbor(),
    "campaign" in anchor ? "The selected campaign does not match its original payment on this chain."
      : "The current Settings do not match their original payment on this chain.");
  const known = [confirmed];
  if (!attached) {
    const liveAddress = core.scriptHashToBech32(ctx.unit.slice(0, 56), undefined, networkId);
    const utxo = await previous(reference[0], ctx);
    check(utxo.output.address === liveAddress && utxo.output.amount.every(a => a.unit === "lovelace"),
      "The reference input is not the published campaign contract.");
    const refScript = utxo.output.scriptRef && core.deserializeScriptRef(utxo.output.scriptRef).asPlutusV3();
    if (refScript) script.push(refScript);
    known.push(utxo);
  }
  check(script.length === 1 && script[0].hash() === ctx.unit.slice(0, 56), "The script does not match the selected campaign contract.");

  const walletKeys = ctx.wallet.paymentKeys.map(k => k.toLowerCase());
  const walletRefs = new Set(ctx.wallet.inputs.map(refId));
  check(!spent.some(r => walletRefs.has(r)), "This transaction spends or pledges money from your wallet.");
  const payerKeys = new Set(ctx.payer.paymentKeys.map(k => k.toLowerCase()));
  const change = parseAddress(ctx.payer.changeAddress);
  check(change?.networkId === networkId && change.payment.kind === "key" && payerKeys.has(change.payment.hash), "The fee payer’s change address could not be confirmed.");
  const usedKeys = new Set<string>();
  const resolved = new Map<string, Asset[]>();
  for (const ref of [...funding, ...collateral]) {
    if (resolved.has(refId(ref))) continue;
    const utxo = await previous(ref, ctx);
    const addr = parseAddress(utxo.output.address);
    check(addr?.networkId === networkId && addr.payment.kind === "key" && payerKeys.has(addr.payment.hash) && !utxo.output.scriptRef,
      "Every funding and collateral input must belong to the fee payer.");
    check(!walletKeys.includes(addr.payment.hash), "A funding or collateral input uses a key from your wallet.");
    usedKeys.add(addr.payment.hash);
    resolved.set(refId(ref), utxo.output.amount);
    known.push(utxo);
  }
  const amounts = (rs: Ref[]) => rs.map(r => resolved.get(refId(r))!);
  const reserve = "settings" in anchor ? anchor.reserve : 0n;
  return { funding: amounts(funding), collateral: amounts(collateral), usedKeys, known, reserve };
}

export function inlineDatum(option?: core.HexBlob) {
  if (!option) return;
  const parts = array(option);
  if (parts.length !== 2 || unsigned(parts[0]) !== 1n) return;
  const wrapper = new core.CborReader(parts[1]);
  if (wrapper.readTag() !== 24) return;
  const raw = hex(wrapper.readByteString());
  const contents = new core.CborReader(raw);
  contents.skipValue();
  return contents.getBytesRemaining() ? undefined : raw;
}

function checkPayouts(ctx: CosignContext, outputs: StrictRequest["outputs"], action: ReturnType<typeof transition>) {
  const { datum, locked, payouts } = action;
  let index = 0;
  if (datum) {
    const first = outputs[index++];
    const raw = inlineDatum(first?.datum);
    check(first && first.address === core.toAddress(ctx.campaign.output.address).toBytes() &&
      matchesValue(first.assets, locked, ctx.unit) && raw && core.PlutusData.fromCbor(raw).equals(core.PlutusData.fromCbor(datum)),
      "The continuing campaign has the wrong address, balance, token or record of delivery.");
  }
  for (const p of payouts) {
    const out = outputs[index++];
    check(out && out.address === core.toAddress(p.address).toBytes() && matchesValue(out.assets, p.lovelace) && !out.datum,
      "A campaign payout has the wrong recipient, amount or contents.");
  }
  return outputs.slice(index);
}

type Sources = Awaited<ReturnType<typeof fundingSources>>;
function checkChange(ctx: FundedContext, body: StrictRequest["body"], outputs: StrictRequest["outputs"], sources: Sources) {
  const returned = body.has(16) ? [output(body.get(16)!, ctx.params)] : [];
  check([...outputs, ...returned].every(o => o.address === core.toAddress(ctx.payer.changeAddress).toBytes() && !o.datum),
    "All change and returned collateral must go directly to the fee payer.");
  const fee = new core.CborReader(body.get(2)!).readUInt();
  const loss = new core.CborReader(body.get(17)!).readUInt();
  check(fee <= ctx.maxFee, "The network fee exceeds the agreed limit.");
  check(loss <= ctx.maxCollateral && loss * 100n >= fee * BigInt(ctx.params.collateralPercent), "The collateral charge is outside the agreed or network limits.");
  check(balanced(sources.funding, outputs.map(o => o.assets), fee + sources.reserve), "The fee payer’s change does not account for all their money and tokens.");
  check(balanced(sources.collateral, returned.map(o => o.assets), loss), "The collateral return does not account for all the fee payer’s money and tokens.");
  return { networkFee: fee, collateralAtRisk: loss, change: outputs.map(o => o.assets), collateralReturn: returned.map(o => o.assets) };
}

function signatures(raw: core.HexBlob | undefined, txHash: string) {
  const signed = new Map<string, core.VkeyWitness>();
  const witnesses = raw && core.CborSet.fromCbor(raw, core.VkeyWitness.fromCbor).values();
  for (const w of witnesses || []) {
    const pub = core.Ed25519PublicKey.fromHex(w.vkey());
    const key = pub.hash().hex();
    check(pub.verify(core.Ed25519Signature.fromHex(w.signature()), core.HexBlob(txHash)), "A signature does not match this transaction.");
    check(!signed.has(key), "The same person’s signature is listed twice.");
    signed.set(key, w);
  }
  return signed;
}

/** Parse the original bytes before any decoder can discard duplicate fields or alter their order. */
export function strictRequest(text: unknown, ctx: ReviewContext) {
  const cbor = pasted(text, ctx.params.maxTxSize);
  const items = core.readTransactionItems(cbor);
  const [bodyRaw, witnesses, flag, aux] = items.top.items.map(hex);
  check(items.top.items.length === 4 && aux === "f6", "The transaction must have four parts and carry no extra message.");
  check(flag === "f5", "The transaction is marked as failing its contract.");
  // Required: inputs, outputs, fee, expiry, script-data hash, collateral, required signers, total collateral.
  // Optional: start, mint, network, collateral return, reference inputs.
  const body = fieldMap(bodyRaw, [0, 1, 2, 3, 11, 13, 14, 17], [8, 9, 15, 16, 18]);
  const witness = fieldMap(witnesses, [5], [0, 7]);
  const network = networkConfig(ctx.network);
  const uint = (key: number) => unsigned(body.get(key)!);
  check(Number.isSafeInteger(network.slotConfig.slotLength) && network.slotConfig.slotLength > 0, "The app cannot confirm the clock for this network.");
  check(!body.has(15) || uint(15) === BigInt(network.networkId), "This transaction names a different network.");
  const inputs = refs(body.get(0));
  const requiredSigners = core.CborSet.fromCbor(body.get(14)!, core.Hash.fromCbor).values().map(k => k.value());
  const signer = ctx.wallet.signer?.toLowerCase() ?? null;
  const redeemers = core.Redeemers.fromCbor(witness.get(5)!);
  const models = new core.Costmdls();
  models.insert(core.CostModel.newPlutusV3([...ctx.v3CostModel]));
  const commitment = hex(new core.CborReader(body.get(11)!).readByteString());
  check(core.hashScriptData(models, redeemers) === commitment, "The signed transaction does not commit to these instructions and delivery evidence.");
  const mint = body.has(9) ? tokens(body.get(9)!) : undefined;
  const validFrom = body.has(8) ? timeAt(network, Number(uint(8))) : null;
  const validUntil = timeAt(network, Number(uint(3)));
  check(Number.isSafeInteger(ctx.now) && Number.isSafeInteger(validUntil) && (validFrom === null || Number.isSafeInteger(validFrom) && validFrom <= ctx.now) && ctx.now < validUntil,
    "This transaction is outside its signing window.");
  check(validUntil <= ctx.expiresBy, "This approval would last beyond the campaign deadline or your chosen expiry.");
  const outputs = array(body.get(1)!).map(raw => output(raw, ctx.params));
  return { cbor, items, bodyRaw, body, witness, inputs, outputs, mint, network, requiredSigners, signer, redeemers, validFrom, validUntil };
}

type StrictRequest = ReturnType<typeof strictRequest>;

/** Account for the payer's funds on both outcomes before offering to sign the original bytes. */
export async function finishReview(ctx: FundedContext, tx: StrictRequest, sources: Sources, change: StrictRequest["outputs"]) {
  const { cbor, items, bodyRaw, witness, network, signer, redeemers, validFrom, validUntil } = tx;
  const money = checkChange(ctx, tx.body, change, sources);
  await core.Crypto.ready();
  const txHash = hash(bodyRaw);
  const required = [...new Set([...tx.requiredSigners, ...sources.usedKeys])];
  function verified(entry?: core.HexBlob) {
    const keys = signatures(entry, txHash);
    check([...keys.keys()].every(k => required.includes(k)), "The transaction contains a signature from an unrelated key.");
    return keys;
  }
  const signed = verified(witness.get(0));
  check([...sources.usedKeys].every(k => signed.has(k)), "The fee payer must sign for every funding and collateral input first.");
  const status = (tx: string, keys: Set<string>): Signatures => ({
    cbor: tx, signed: required.filter(k => keys.has(k)), missing: required.filter(k => !keys.has(k)),
  });
  const initial = status(cbor, new Set(signed.keys()));
  // Size the original envelope with one 101-byte [public key, signature] for each missing key.
  const finalSize = core.withKeyWitnesses(items, { vkeys: initial.missing.map(() => new Uint8Array(101)) }).length / 2;
  check(finalSize <= ctx.params.maxTxSize, "The completed transaction would be too large for the network.");
  const fixedFee = minFee(core.transactionPrototypeFromHex(cbor), { params: { ...ctx.params, minFeeA: 0 }, vkeyWitnesses: required.length, inputs: sources.known });
  check(money.networkFee >= fixedFee + BigInt(finalSize) * BigInt(ctx.params.minFeeA), "The network fee will not cover the completed transaction.");
  const budgets = redeemers.values().map(r => r.exUnits());
  check(budgets.reduce((sum, b) => sum + b.mem(), 0n) <= BigInt(ctx.params.maxTxExMem) &&
    budgets.reduce((sum, b) => sum + b.steps(), 0n) <= BigInt(ctx.params.maxTxExSteps), "The contract instructions exceed the network’s execution limits.");
  const actual = await ctx.evaluateTx(cbor, sources.known);
  check(actual.length === redeemers.size() && redeemers.values().every(r => actual.some(a =>
    a.tag === (r.tag() === core.RedeemerTag.Spend ? "SPEND" : "MINT") && BigInt(a.index) === r.index() &&
    a.budget.mem >= 0 && a.budget.steps >= 0 && BigInt(a.budget.mem) <= r.exUnits().mem() && BigInt(a.budget.steps) <= r.exUnits().steps())),
    "The network could not confirm that all campaign instructions will succeed within their budgets.");

  function join(additions: Map<string, core.VkeyWitness>) {
    const fresh = [...additions.values()].map(w => core.VkeyWitness.fromCore(w.toCore()));
    const merged = core.addVKeyWitnessesToTransaction(cbor, fresh);
    return status(merged, new Set([...signed.keys(), ...additions.keys()]));
  }
  const mergeWitness = (reply: unknown) => result(async () => {
    check(signer !== null, "Connect a requested approver wallet before signing.");
    const incoming = fieldMap(pasted(reply, ctx.params.maxTxSize), [0], []);
    const w = signatures(incoming.get(0), txHash).get(signer);
    check(w, "The wallet did not return the requested approver’s signature.");
    return join(new Map([[signer, w]]));
  });
  const maySign = signer !== null && initial.missing.includes(signer);
  const signWith = async (sign: (reviewedCbor: string, key: string) => Promise<string>) => {
    if (signer === null || !maySign) {
      throw new Error("This wallet has no missing approver signature to add.");
    }
    const merged = await mergeWitness(await sign(cbor, signer));
    if (!merged.ok) throw new Error(merged.reason);
    return merged;
  };
  const combine = (copy: unknown) => result(async () => {
    const other = core.readTransactionItems(pasted(copy, ctx.params.maxTxSize));
    const ws = fieldMap(hex(other.top.items[1]), [5], [0, 7]);
    check(core.withoutKeyWitnesses(other) === core.withoutKeyWitnesses(items), "The other approver signed a different transaction.");
    return join(verified(ws.get(0)));
  });
  return { ...money, ...initial, txHash, unit: ctx.unit, network: network.name,
    signer, payer: ctx.payer.changeAddress, validFrom, validUntil, mergeWitness, signWith, combine };
}

/** Inspect the exact transaction from chat before showing its effects and requesting a partial signature. */
export function inspectCosignTxStrict(text: unknown, context: CosignContext) {
  return result(async () => {
    const { readUnspent, evaluateTx, ...settings } = context;
    const ctx = { ...structuredClone(settings), readUnspent, evaluateTx };
    const tx = strictRequest(text, ctx);
    const { network, inputs, requiredSigners: approvers, redeemers, mint, validUntil } = tx;
    const live = campaignState(ctx, network.networkId);
    const index = inputs.findIndex(r => refId(r) === refId(ctx.campaign.input));
    check(index >= 0, "This transaction does not spend the selected campaign.");
    const { terms } = live.model;
    check(approvers.length === terms.quorum && new Set(approvers).size === approvers.length && approvers.every(k => terms.approvers.includes(k)),
      "The requested signatures do not form an exact quorum of this campaign’s approvers.");
    const spend = redeemers.values().find(r => r.tag() === core.RedeemerTag.Spend && r.index() === BigInt(index));
    check(spend, "The campaign instructions refer to a different input.");
    const action = transition(live, spend);
    const { datum, ...summary } = action;
    const close = redeemers.values().find(r => r.tag() === core.RedeemerTag.Mint && r.index() === 0n);
    check(datum ? !mint : mint?.length === 1 && mint[0].unit === ctx.unit && mint[0].quantity === "-1",
      "The campaign token is not kept or burned exactly as this action requires.");
    check(redeemers.size() === (datum ? 1 : 2) && (datum || close?.data().equals(core.toPlutusData({ alternative: 1, fields: [] }))),
      "The transaction contains missing or additional contract instructions.");
    const due = refundDueAt(live.model);
    check(due !== null && validUntil <= due, "This approval would last beyond the campaign deadline or your chosen expiry.");

    const sources = await fundingSources(ctx, tx, { campaign: ctx.campaign, index });
    const change = checkPayouts(ctx, tx.outputs, action);
    const review = await finishReview(ctx, tx, sources, change);
    return { ...summary, ...review, campaignInput: { ...ctx.campaign.input }, approvers };
  });
}

export type StrictCosignContext = CosignContext;

export type StrictCosignReview = Extract<Awaited<ReturnType<typeof inspectCosignTxStrict>>, { ok: true }>;
