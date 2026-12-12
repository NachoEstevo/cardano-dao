import type { CampaignProtocol, LiveCampaign } from "cardao-build-off-chain";
import { loadMeshCore, loadOffChainLibrary } from "../lib/offchain";

// Public history is independent of the connected browser wallet and its API keys.
const API = "https://preprod.koios.rest/api/v1";
const HASH = /^[0-9a-f]{64}$/;
type Mint = { tx_hash: string; quantity: string };
type Point = { tx_hash: string; tx_index: number };
type ScriptExecution = {
  script_hash: string; valid_contract: boolean; spends_input: Point | null;
  input: { redeemer: { purpose: string; datum: { hash: string; value: { constructor: number } } } };
};
type OutputReceipt = { role: string; address: string; amount: bigint };
type ConfirmedRow = { tx_hash: string; block_hash: string; cbor: string };
export interface MilestonePayment {
  milestone: number;
  txHash: string;
  evidence: string;
  developer: bigint;
  protocolFee: bigint;
  verifiedApprovers: number;
}
export interface CampaignClosure {
  live: LiveCampaign;
  action: "refund" | "pay";
  reason: string;
  created: string;
  closed: string;
  at: number;
  fee: bigint;
  outputs: OutputReceipt[];
  payments: MilestonePayment[];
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
  const [{ core, deserializeAddress, signedKeyHashes }, lib, records] = await Promise.all([
    loadMeshCore(), loadOffChainLibrary(),
    rows<ConfirmedRow>("/tx_cbor", { _tx_hashes: [spent.tx_hash, burn] }),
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
    return { hash, raw, body: tx.body().toCore(), witnesses: tx.witnessSet() };
  }
  type Transaction = ReturnType<typeof confirmed>;
  function continuing(tx: Transaction) {
    const first = core.getTransactionOutputs(tx.raw).find(u => u.input.outputIndex === 0);
    const state = first && lib.parseLiveCampaign(first, protocol);
    if (!state || state.id !== id) throw new Error("Unexpected campaign in the payment history.");
    return state;
  }
  // Only the campaign can be a script input. Spend indices follow ledger input order.
  function campaignSpend(tx: Transaction) {
    const spends = tx.witnesses.redeemers()?.values().filter(r => r.tag() === core.RedeemerTag.Spend) ?? [];
    const redeemer = spends[0];
    const data = redeemer?.data().asConstrPlutusData();
    const inputs = [...tx.body.inputs].sort((a, b) => a.txId.localeCompare(b.txId) || a.index - b.index);
    const input = redeemer && inputs[Number(redeemer.index())];
    if (spends.length !== 1 || !redeemer || !data || input?.index !== 0) throw new Error("Invalid campaign spend.");
    return { parentHash: input.txId, data, redeemerHash: redeemer.data().hash() };
  }
  const parent = confirmed(spent.tx_hash);
  const live = continuing(parent);
  const closing = confirmed(burn);
  const { body } = closing;
  const closingSpend = campaignSpend(closing);
  if (spent.tx_index !== 0 || closingSpend.parentHash !== spent.tx_hash || closingSpend.data.getAlternative() !== BigInt(action) ||
      body.mint?.get(live.unit) !== -1n) {
    throw new Error("The receipt does not spend and close this campaign.");
  }
  // The final delivery is in the spend redeemer, with no continuing datum to compare.
  if (action === 1 && closingSpend.redeemerHash !== execution?.input.redeemer.datum.hash) {
    throw new Error("Closing payment evidence differs from the confirmed spend.");
  }
  const { campaign } = live;
  const { terms, evidence, evidenceHex } = campaign;
  const payments: MilestonePayment[] = [];
  if (terms.milestones.length > lib.MAX_MILESTONES || evidence.length >= terms.milestones.length) {
    throw new Error("Unexpected campaign milestone count.");
  }
  const notes = evidenceHex ?? evidence.map(note => core.HexBlob.fromBytes(new TextEncoder().encode(note)));
  async function payment(tx: Transaction, milestone: number, spend: ReturnType<typeof campaignSpend>) {
    const fields = spend.data.getData();
    const bytes = fields.getLength() === 1 && fields.get(0).asBoundedBytes();
    if (spend.data.getAlternative() !== 1n || !bytes || !bytes.length || bytes.length > lib.MAX_EVIDENCE_BYTES) {
      throw new Error("Missing payment evidence.");
    }
    const hex = core.HexBlob.fromBytes(bytes);
    if ((milestone <= notes.length && notes[milestone - 1] !== hex) || notes.slice(0, milestone - 1).includes(hex)) {
      throw new Error("Payment evidence does not match the campaign history.");
    }
    const split = lib.paymentSplit({ ...campaign, evidence: evidence.slice(0, milestone - 1) });
    const pays = (i: number, address: string, amount: bigint) => {
      const out = tx.body.outputs[i];
      return out?.address === address && out.value.coins === amount && !out.value.assets?.size &&
        !out.datum && !out.datumHash && !out.scriptReference;
    };
    if (!split || lib.unitsLeft(campaign) !== 0 || !pays(1, terms.developer, split.developer) ||
        (split.fee && !pays(2, terms.feeTo, split.fee))) throw new Error("Unexpected milestone payment.");
    const required = new Set<string>(tx.body.requiredExtraSignatures ?? []);
    const verified = new Set(await signedKeyHashes(tx.raw));
    const verifiedApprovers = [...required].filter(k => terms.approvers.includes(k) && verified.has(k)).length;
    if (verifiedApprovers < terms.quorum || [...required].some(k => !verified.has(k))) {
      throw new Error("Missing or invalid payment approval.");
    }
    let note: string;
    try { note = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { note = `0x${hex}`; }
    return { milestone, txHash: tx.hash, evidence: note, developer: split.developer, protocolFee: split.fee, verifiedApprovers };
  }

  // The last continuing output contains every earlier note. Fetch only its preceding
  // campaign payments (at most two), never unrelated fee or collateral transactions.
  let cursor = parent;
  for (let n = evidence.length; n > 0; n--) {
    const spend = campaignSpend(cursor);
    payments.unshift(await payment(cursor, n, spend));
    if (n === 1) break;
    if (!records.some(r => r.tx_hash === spend.parentHash)) {
      records.push(...await rows<ConfirmedRow>("/tx_cbor", { _tx_hashes: [spend.parentHash] }));
    }
    cursor = confirmed(spend.parentHash);
    const previous = continuing(cursor);
    const prior = { ...campaign, evidence: evidence.slice(0, n - 1), evidenceHex: notes.slice(0, n - 1) };
    if (lib.encodeCampaignDatum(previous.campaign) !== lib.encodeCampaignDatum(prior)) {
      throw new Error("Inconsistent campaign payment history.");
    }
  }
  const expected = [{ role: "Sponsor reserve", address: campaign.terms.sponsor, amount: campaign.terms.reserve }];
  if (action === 2) {
    for (const p of lib.refundAmounts(campaign)) expected.push({ role: "Contributor refund", address: p.refundTo, amount: p.lovelace });
  } else {
    if (evidence.length + 1 !== terms.milestones.length) throw new Error("Missing final milestone payment.");
    const last = await payment(closing, evidence.length + 1, closingSpend);
    payments.push(last);
    expected.push({ role: "Developer payment", address: terms.developer, amount: last.developer });
    if (last.protocolFee) expected.push({ role: "Protocol fee", address: terms.feeTo, amount: last.protocolFee });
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
  const witnesses = closing.witnesses.vkeys()?.values() ?? [];
  let soleSigner = null;
  if (witnesses.length === 1) {
    await core.Crypto.ready();
    const witness = witnesses[0]!;
    const key = core.Ed25519PublicKey.fromHex(witness.vkey());
    if (!key.verify(core.Ed25519Signature.fromHex(witness.signature()), core.HexBlob(burn))) throw new Error("Invalid closing signature.");
    const paymentKeyHash = key.hash().hex();
    const actors = [terms.sponsor, terms.developer, terms.feeTo, ...campaign.positions.map(p => p.refundTo)];
    const signsForCampaign = campaign.terms.approvers.includes(paymentKeyHash) ||
      actors.some(address => deserializeAddress(address).pubKeyHash === paymentKeyHash);
    soleSigner = { paymentKeyHash, independentRefund: action === 2 && publicRefund && !signsForCampaign };
  }
  return { live, action: action === 2 ? "refund" : "pay", reason, created: mint, closed: burn,
    at: close.tx_timestamp * 1000, fee: body.fee, outputs, payments, soleSigner };
}
