// Read-only replay of the 1,000 tADA worked example. Run after building off-chain.
// npx tsx scripts/verify-milestone-refund.mts <campaign-id> [exact-delivery-text]
import assert from "node:assert/strict";
import { core, deserializeAddress, timeAt, type Data } from "@meshsdk/core";
import {
  campaignTokenName, closeMintRedeemer, contributeRedeemer, createMintRedeemer, getDeployment,
  parseLiveCampaign, payRedeemer, refundRedeemer, resolveCampaignProtocol, settingsRefFor,
} from "../dist/index.js";

const [id = "", expectedEvidence] = process.argv.slice(2);
const hash = /^[0-9a-f]{64}$/;
assert.match(id, hash, "Expected a Preprod campaign ID.");
const deployment = getDeployment("preprod")!;
const protocol = resolveCampaignProtocol({ settings: settingsRefFor(deployment.settings, 0), networkId: 0 });
assert.equal(protocol.scriptHash, deployment.scriptHash);
const unit = protocol.policyId + id;
const ADA = 1_000_000n;
function key(address: string) {
  const { pubKeyHash } = deserializeAddress(address);
  assert.match(pubKeyHash, /^[0-9a-f]{56}$/, "Expected a payment key address.");
  return pubKeyHash;
}
const iso = (ms: number) => new Date(ms).toISOString();

type RecordOnChain = {
  tx_hash: string; block_hash: string; block_height: number; absolute_slot: number; tx_timestamp: number; cbor: string;
};
async function rows<T>(path: string, hashes?: string[]): Promise<T[]> {
  const response = await fetch("https://preprod.koios.rest/api/v1/" + path, {
    signal: AbortSignal.timeout(15_000),
    ...(hashes && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ _tx_hashes: hashes }) }),
  });
  assert.ok(response.ok, `Koios ${path} returned HTTP ${response.status}`);
  const result = await response.json();
  assert.ok(Array.isArray(result), "Unexpected Koios response.");
  return result;
}

// Koios supplies inclusion and block times. Hash the original body, never a re-encoding.
async function transactions(hashes: string[]) {
  for (const h of hashes) assert.match(h, hash);
  const records = await rows<RecordOnChain>("tx_cbor", hashes);
  return hashes.map(h => {
    const record = records.find(r => r.tx_hash === h);
    assert.ok(record, `Missing confirmed transaction ${h}`);
    assert.match(record.block_hash, hash);
    const raw = core.TxCBOR(record.cbor);
    const bytes = core.readTransactionItems(raw).top.items[0]!;
    assert.equal(core.blake2b.hash(core.HexBlob.fromBytes(bytes), 32).toString(), h);
    const tx = core.Transaction.fromCbor(raw);
    assert.ok(tx.isValid(), `Invalid transaction ${h}`);
    const at = timeAt("preprod", record.absolute_slot);
    assert.equal(at, record.tx_timestamp * 1000);
    return { hash: h, block: record.block_height, at, raw, body: tx.body().toCore(), witness: tx.witnessSet() };
  });
}
type Tx = Awaited<ReturnType<typeof transactions>>[number];

function instruction(tx: Tx, tag: core.RedeemerTag, index: number, data: Data) {
  const r = tx.witness.redeemers()?.values().find(r => r.tag() === tag && r.index() === BigInt(index));
  assert.ok(r?.data().equals(core.toPlutusData(data)), `Unexpected redeemer in ${tx.hash}`);
}
function campaign(tx: Tx) {
  const live = parseLiveCampaign(core.getTransactionOutputs(tx.raw)[0]!, protocol);
  assert.ok(live && live.id === id, `Expected this campaign at ${tx.hash}#0`);
  return live;
}
function payout(tx: Tx, index: number, address: string, coins: bigint) {
  const output = tx.body.outputs[index]!;
  assert.equal(output.address, address);
  assert.equal(output.value.coins, coins);
  assert.ok(!output.value.assets?.size && !output.datum && !output.datumHash && !output.scriptReference,
    `Expected a plain ADA payout at ${tx.hash}#${index}`);
  return { address, amount: String(output.value.coins) };
}

await core.Crypto.ready();
const history = await rows<{ tx_hash: string }>(`asset_txs?_asset_policy=${protocol.policyId}&_asset_name=${id}&_history=true`);
assert.equal(history.length, 5, "Expected creation, two contributions, one paid milestone and a refund.");
const all = await transactions(history.map(r => r.tx_hash));
const created = all.find(t => t.body.mint?.get(unit) === 1n);
assert.ok(created, "Missing campaign mint.");
const chain = [created];
// Follow actual spends of output zero, even when two actions share a block.
while (chain.length < 5) {
  const last = chain.at(-1)!;
  const next = all.filter(t => t.body.inputs.some(i => i.txId === last.hash && i.index === 0));
  assert.equal(next.length, 1, `Expected exactly one spend of ${last.hash}#0`);
  assert.ok(next[0]!.at >= last.at, "Campaign history goes backwards in time.");
  chain.push(next[0]!);
}
const [, , , pay, refund] = chain;
const paid = campaign(pay);
const { terms, positions, evidence, evidenceHex } = paid.campaign;
const { reserve, sponsor, developer, feeTo, milestones, fundingDeadline } = terms;
assert.equal(terms.goal, 100);
assert.equal(terms.fee, 200);
assert.equal(terms.quorum, 2);
assert.deepEqual(milestones.map(m => m.unitPrice), [3n * ADA, 7n * ADA]);
assert.deepEqual(positions.map(p => p.units), [25, 75]);
assert.equal(evidence.length, 1);
assert.ok(!evidenceHex && evidence[0]!.trim() && Buffer.byteLength(evidence[0]!) <= 128, "Expected a short UTF-8 delivery note.");
if (expectedEvidence !== undefined) assert.equal(evidence[0], expectedEvidence);
const [a, b] = positions.map(p => p.refundTo);
assert.deepEqual([...terms.approvers].sort(), [key(a), key(b), key(sponsor)].sort());
const [m1, m2] = milestones.map(m => m.deadline);
assert.ok(fundingDeadline < m1 && m1 < m2, "Expected increasing deadlines.");

for (const [i, balance] of [0n, 250n, 1000n, 700n].entries()) {
  const live = campaign(chain[i]!);
  assert.equal(live.lovelace, reserve + balance * ADA);
  assert.deepEqual(live.campaign.terms, terms);
  assert.deepEqual(live.campaign.positions, positions.slice(0, i));
  assert.deepEqual(live.campaign.evidence, i === 3 ? evidence : []);
}
const seed = created.body.inputs.map(i => ({ txHash: i.txId, outputIndex: i.index })).find(i => campaignTokenName(i) === id);
assert.ok(seed, "The campaign name does not match any seed input.");
instruction(created, core.RedeemerTag.Mint, 0, createMintRedeemer(seed));
instruction(refund, core.RedeemerTag.Mint, 0, closeMintRedeemer());
const developerPayment = payout(pay, 1, developer, 294n * ADA);
const protocolFee = payout(pay, 2, feeTo, 6n * ADA);
const reserveReturn = payout(refund, 0, sponsor, reserve);
const refunds = [payout(refund, 1, a, 175n * ADA), payout(refund, 2, b, 525n * ADA)];

// Resolve fee inputs from their original transactions, including change reused across steps.
const parents = new Map<string, Tx>(chain.map(t => [t.hash, t]));
const missing = new Set(chain.flatMap(t => t.body.inputs.map(i => i.txId)).filter(h => !parents.has(h)));
for (const t of await transactions([...missing])) parents.set(t.hash, t);
const steps = [
  { action: "create", signers: [key(sponsor)], deposit: reserve, deadline: fundingDeadline - 1 },
  { action: "contribute A", signers: [key(a)], deposit: 250n * ADA, deadline: fundingDeadline, spend: contributeRedeemer(a, 25) },
  { action: "contribute B", signers: [key(b)], deposit: 750n * ADA, deadline: fundingDeadline, spend: contributeRedeemer(b, 75) },
  { action: "pay", signers: [key(a), key(b)], deposit: 0n, deadline: m1, spend: payRedeemer(evidence[0]!) },
  { action: "refund", signers: [], deposit: 0n, deadline: null, spend: refundRedeemer() },
];
const result = steps.map(({ action, signers, deposit, deadline, spend }, i) => {
  const tx = chain[i]!;
  const { inputs, outputs, mint, fee, validityInterval: window } = tx.body;
  assert.deepEqual([...(mint ?? [])], tx === created ? [[unit, 1n]] : tx === refund ? [[unit, -1n]] : []);
  assert.equal(tx.witness.redeemers()?.size(), tx === refund ? 2 : 1);
  const index = inputs.findIndex(p => p.txId === chain[i - 1]?.hash && p.index === 0);
  if (spend) instruction(tx, core.RedeemerTag.Spend, index, spend);
  assert.ok(window?.invalidHereafter && tx.at < timeAt("preprod", window.invalidHereafter), `Expired ${action}`);
  if (window.invalidBefore !== undefined) assert.ok(timeAt("preprod", window.invalidBefore) <= tx.at, `Premature ${action}`);
  if (deadline !== null) assert.ok(timeAt("preprod", window.invalidHereafter) <= deadline, `Late ${action}`);
  else assert.ok(window.invalidBefore && timeAt("preprod", window.invalidBefore) >= m2, "Refund must start at or after milestone 2 expiry.");

  const signed = (tx.witness.vkeys()?.values() ?? []).map(w => {
    const pub = core.Ed25519PublicKey.fromHex(w.vkey());
    assert.ok(pub.verify(core.Ed25519Signature.fromHex(w.signature()), core.HexBlob(tx.hash)), `Invalid signature on ${action}`);
    return pub.hash().hex();
  });
  assert.deepEqual([...(tx.body.requiredExtraSignatures ?? [])].sort(), signers.sort());
  if (tx === refund) {
    assert.equal(signed.length, 1);
    assert.equal(new Set([key(sponsor), key(developer), key(feeTo), key(a), key(b), signed[0]]).size, 6);
  } else assert.deepEqual(signed.sort(), signers);

  const funding = inputs.filter((_, j) => j !== index).map(p => parents.get(p.txId)!.body.outputs[p.index]!);
  const payer = key(funding[0]!.address);
  const change = outputs.slice(tx === pay || tx === refund ? 3 : 1);
  assert.ok(signed.includes(payer) && [...funding, ...change].every(o => key(o.address) === payer), `Unexpected payer or change on ${action}`);
  const total = (outs: typeof outputs) => outs.reduce((sum, o) => sum + o.value.coins, 0n);
  assert.ok(fee > 0n, `Missing network fee on ${action}`);
  assert.equal(total(funding) - total(change), deposit + fee, `Wrong net cost for ${action}`);
  return { action, tx: tx.hash, block: tx.block, at: iso(tx.at), signed, payer, networkFee: String(fee),
    deposit: String(deposit), escrowAfter: String(tx === refund ? 0n : outputs[0]!.value.coins) };
});

console.log(JSON.stringify({ id, unit, evidence: evidence[0], amounts: "lovelace", developerPayment, protocolFee,
  missedDeadline: iso(m2), reserveReturn, refunds, transactions: result }, null, 2));
