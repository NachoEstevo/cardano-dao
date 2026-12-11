// Read-only replay of the four-wallet Preprod demonstration.
import assert from "node:assert/strict";
import { core, deserializeAddress } from "@meshsdk/core";
import { getDeployment, resolveCampaignProtocol, settingsRefFor } from "../dist/index.js";
import { fetchReceiptRows, readPreprodClosure } from "../../frontend/src/chain/campaignClosure.ts";

const id = process.argv[2] ?? "";
assert.match(id, /^[a-f0-9]{64}$/);
const deployment = getDeployment("preprod")!;
const protocol = resolveCampaignProtocol({ settings: settingsRefFor(deployment.settings, 0), networkId: 0 });
assert.equal(protocol.scriptHash, deployment.scriptHash);
const receipt = await readPreprodClosure(protocol, id);
assert.ok(receipt && receipt.action === "refund", "Expected a confirmed refund");
const { terms, positions, evidence } = receipt.live.campaign;
assert.equal(evidence.length, 0);
assert.equal(positions.length, 2);
assert.equal(receipt.outputs.length, 3);
assert.match(receipt.reason, /Milestone 1 was still unpaid/);
const api = "https://preprod.koios.rest/api/v1";
const key = (address: string) => deserializeAddress(address).pubKeyHash;
type Entry = { tx_hash: string; tx_index: number; value: string; payment_addr: { bech32: string; cred: string };
  asset_list: { policy_id: string; asset_name: string; quantity: string }[] };
type Tx = { tx_hash: string; block_hash: string; block_height: number; fee: string; inputs: Entry[]; outputs: Entry[] };
const holdsCampaign = (row: Entry) => row.asset_list.some(a => a.policy_id === protocol.policyId && a.asset_name === id && a.quantity === "1");

async function transaction(hash: string) {
  const [[tx], [record]] = await Promise.all([
    fetchReceiptRows<Tx>(api, "/tx_info", { _tx_hashes: [hash], _inputs: true, _assets: true }),
    fetchReceiptRows<{ tx_hash: string; cbor: string; block_hash: string }>(api, "/tx_cbor", { _tx_hashes: [hash] }),
  ]);
  assert.equal(tx.tx_hash, hash);
  assert.equal(record.tx_hash, hash);
  assert.equal(record.block_hash, tx.block_hash);
  assert.match(tx.block_hash, /^[a-f0-9]{64}$/);
  const raw = core.TxCBOR(record.cbor);
  assert.equal(core.blake2b.hash(core.HexBlob.fromBytes(core.readTransactionItems(raw).top.items[0]!), 32).toString(), hash);
  const decoded = core.Transaction.fromCbor(raw);
  assert.ok(decoded.isValid());
  const signatures = decoded.witnessSet().vkeys()?.values() ?? [];
  assert.equal(signatures.length, 1, "Each demo transaction has exactly one payment signer");
  const witness = signatures[0]!;
  const pub = core.Ed25519PublicKey.fromHex(witness.vkey());
  assert.ok(pub.verify(core.Ed25519Signature.fromHex(witness.signature()), core.HexBlob(hash)));
  return { tx, signer: pub.hash().hex() };
}

await core.Crypto.ready();
const closed = await transaction(receipt.closed);
const paidBy = closed.tx.inputs.filter(i => i.payment_addr.cred === closed.signer);
assert.ok(paidBy.length > 0);
const net = (items: Entry[], credential: string) => items.filter(i => i.payment_addr.cred === credential)
  .reduce((sum, row) => sum + BigInt(row.value), 0n);
assert.equal(net(closed.tx.inputs, closed.signer) - net(closed.tx.outputs, closed.signer), receipt.fee);
assert.equal(BigInt(closed.tx.fee), receipt.fee);
const roles = new Set([key(terms.sponsor), ...positions.map(p => key(p.refundTo)), closed.signer]);
assert.equal(roles.size, 4);
assert.ok(!terms.approvers.includes(closed.signer));
assert.notEqual(key(terms.developer), closed.signer);
assert.equal(net(closed.tx.outputs, key(terms.sponsor)), terms.reserve);

let parent = closed.tx.inputs.find(holdsCampaign);
const contributions = [];
for (let i = 0; i < 2; i++) {
  assert.ok(parent);
  const record = await transaction(parent.tx_hash);
  const prev = record.tx.inputs.filter(holdsCampaign);
  assert.equal(prev.length, 1);
  const next = record.tx.outputs.find(holdsCampaign)!;
  assert.equal(next.tx_index, parent.tx_index);
  const lovelace = BigInt(next.value) - BigInt(prev[0]!.value);
  const position = positions.find(p => key(p.refundTo) === record.signer);
  assert.ok(position, "The contribution signer must own a refund address");
  const returned = net(closed.tx.outputs, record.signer) - net(closed.tx.inputs, record.signer);
  assert.equal(returned, lovelace);
  assert.ok(record.tx.inputs.some(p => p.payment_addr.cred === record.signer));
  contributions.unshift({ address: position.refundTo, lovelace: String(lovelace), tx: record.tx.tx_hash });
  parent = prev[0];
}
assert.equal(new Set(contributions.map(c => c.address)).size, 2);
assert.deepEqual(contributions.map(c => c.lovelace), ["4000000", "6000000"]);
assert.equal(parent?.tx_hash, receipt.created);
assert.equal((await transaction(receipt.created)).signer, key(terms.sponsor));
console.log(JSON.stringify({ id, created: receipt.created, sponsor: terms.sponsor, reserve: String(terms.reserve),
  contributions, activatedBy: paidBy[0]!.payment_addr.bech32, fee: String(receipt.fee),
  closed: receipt.closed, block: closed.tx.block_height, at: new Date(receipt.at).toISOString() }, null, 2));
