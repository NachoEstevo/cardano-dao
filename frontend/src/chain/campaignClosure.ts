import type { CampaignProtocol, LiveCampaign } from "cardao-build-off-chain";
import { loadMeshCore, loadOffChainLibrary } from "../lib/offchain";

// Public history is independent of the connected browser wallet and its API keys.
const API = "https://preprod.koios.rest/api/v1";
const HASH = /^[0-9a-f]{64}$/;
type Mint = { tx_hash: string; quantity: string };
type Point = { tx_hash: string; tx_index: number };
type ScriptExecution = {
  script_hash: string; valid_contract: boolean; spends_input: Point | null;
  input: { redeemer: { purpose: string; datum: { value: { constructor: number } } } };
};
type OutputReceipt = { role: string; address: string; amount: bigint };
export interface CampaignClosure {
  live: LiveCampaign;
  action: "refund" | "pay";
  reason: string;
  created: string;
  closed: string;
  at: number;
  fee: bigint;
  outputs: OutputReceipt[];
  soleSigner: { paymentKeyHash: string; independentRefund: boolean } | null;
}

export type ReceiptReader = <T>(resource: string, body?: Record<string, unknown>) => Promise<T[]>;

export async function fetchReceiptRows<T>(base: string, resource: string, body?: Record<string, unknown>): Promise<T[]> {
  const response = await fetch(base + resource, {
    signal: AbortSignal.timeout(15_000),
    ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`Campaign history returned HTTP ${response.status}. Please retry.`);
  const result = await response.json();
  if (!Array.isArray(result)) throw new Error("Invalid campaign history response.");
  return result;
}

export async function readPreprodClosure(protocol: CampaignProtocol, id: string, rows: ReceiptReader = (path, body) => fetchReceiptRows(API, path, body)): Promise<CampaignClosure | null> {
  if (!HASH.test(id) || !/^[0-9a-f]{56}$/.test(protocol.policyId) || protocol.networkId !== 0) return null;
  const events = await rows<{ policy_id: string; asset_name: string; minting_txs: Mint[] }>(
    `/asset_history?_asset_policy=${protocol.policyId}&_asset_name=${id}`,
  );
  const mints = events.find(e => e.policy_id === protocol.policyId && e.asset_name === id)?.minting_txs ?? [];
  const burn = mints.find(e => e.quantity === "-1")?.tx_hash;
  if (!burn) return null;
  const mint = mints.find(e => e.quantity === "1")?.tx_hash;
  if (!mint || !HASH.test(burn) || !HASH.test(mint)) throw new Error("Incomplete campaign mint history.");
  const [close] = await rows<{
    tx_hash: string; tx_timestamp: number; plutus_contracts: ScriptExecution[];
    inputs: (Point & { asset_list: { policy_id: string; asset_name: string; quantity: string }[] })[];
  }>("/tx_info", { _tx_hashes: [burn], _scripts: true, _inputs: true, _assets: true });
  const spent = close?.inputs.find(i => i.asset_list?.some(a =>
    a.policy_id === protocol.policyId && a.asset_name === id && a.quantity === "1"));
  const execution = close?.plutus_contracts.find(s => spent && s.script_hash === protocol.scriptHash &&
    s.spends_input?.tx_hash === spent.tx_hash && s.spends_input.tx_index === spent.tx_index &&
    s.valid_contract && s.input.redeemer.purpose === "spend");
  const action = execution?.input.redeemer.datum.value.constructor;
  if (close?.tx_hash !== burn || !spent || !HASH.test(spent.tx_hash) || (action !== 1 && action !== 2)) {
    throw new Error("Could not verify the campaign's closing spend.");
  }
  const [{ core, deserializeAddress }, lib, records] = await Promise.all([
    loadMeshCore(), loadOffChainLibrary(),
    rows<{ tx_hash: string; block_hash: string; cbor: string }>("/tx_cbor", { _tx_hashes: [spent.tx_hash, burn] }),
  ]);
  function confirmed(hash: string) {
    const record = records.find(r => r.tx_hash === hash);
    if (!record || !HASH.test(record.block_hash)) throw new Error("Missing confirmed campaign transaction.");
    const raw = core.TxCBOR(record.cbor);
    const tx = core.Transaction.fromCbor(raw);
    const bytes = core.readTransactionItems(raw).top.items[0];
    if (!bytes || !tx.isValid() || core.blake2b.hash(core.HexBlob.fromBytes(bytes), 32).toString() !== hash) {
      throw new Error("Campaign transaction verification failed.");
    }
    return { raw, body: tx.body().toCore() };
  }
  const parent = core.getTransactionOutputs(confirmed(spent.tx_hash).raw).find(u => u.input.outputIndex === spent.tx_index);
  const live = parent && lib.parseLiveCampaign(parent, protocol);
  const { body, raw } = confirmed(burn);
  if (!live || live.id !== id || body.mint?.get(live.unit) !== -1n ||
      !body.inputs.some(i => i.txId === spent.tx_hash && i.index === spent.tx_index)) {
    throw new Error("The receipt does not spend and close this campaign.");
  }
  const { campaign } = live;
  const expected = [{ role: "Sponsor reserve", address: campaign.terms.sponsor, amount: campaign.terms.reserve }];
  if (action === 2) {
    for (const p of lib.refundAmounts(campaign)) expected.push({ role: "Contributor refund", address: p.refundTo, amount: p.lovelace });
  } else {
    const split = lib.paymentSplit(campaign);
    if (!split) throw new Error("Missing final milestone payment.");
    expected.push({ role: "Developer payment", address: campaign.terms.developer, amount: split.developer });
    if (split.fee) expected.push({ role: "Protocol fee", address: campaign.terms.feeTo, amount: split.fee });
  }
  const outputs = expected.map((p, i) => {
    const out = body.outputs[i];
    if (!out || out.address !== p.address || out.value.coins < p.amount) throw new Error("Unexpected closing payout.");
    return { ...p, amount: out.value.coins };
  });
  const dueAt = lib.refundDueAt(campaign);
  const dueSlot = dueAt === null ? undefined : lib.roundValidityInward({ from: dueAt }, "preprod").invalidBefore;
  const publicRefund = dueSlot !== undefined && Number(body.validityInterval?.invalidBefore ?? -1) >= dueSlot;
  const reason = action === 1 ? "The final milestone was paid." : !publicRefund
    ? "The approvers authorized an early refund."
    : lib.unitsLeft(campaign) > 0 ? "Funding closed before the campaign reached its goal."
    : `Milestone ${campaign.evidence.length + 1} was still unpaid at its deadline.`;
  const witnesses = core.Transaction.fromCbor(raw).witnessSet().vkeys()?.values() ?? [];
  let soleSigner = null;
  if (witnesses.length === 1) {
    await core.Crypto.ready();
    const witness = witnesses[0]!;
    const key = core.Ed25519PublicKey.fromHex(witness.vkey());
    if (!key.verify(core.Ed25519Signature.fromHex(witness.signature()), core.HexBlob(burn))) throw new Error("Invalid closing signature.");
    const paymentKeyHash = key.hash().hex();
    const actors = [campaign.terms.sponsor, campaign.terms.developer, ...campaign.positions.map(p => p.refundTo)];
    const signsForCampaign = campaign.terms.approvers.includes(paymentKeyHash) ||
      actors.some(address => deserializeAddress(address).pubKeyHash === paymentKeyHash);
    soleSigner = { paymentKeyHash, independentRefund: action === 2 && publicRefund && !signsForCampaign };
  }
  return { live, action: action === 2 ? "refund" : "pay", reason, created: mint, closed: burn,
    at: close.tx_timestamp * 1000, fee: body.fee, outputs, soleSigner };
}
