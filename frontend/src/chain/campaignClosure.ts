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
  if (!mint || mints.length !== 2 || mint === burn || !HASH.test(burn) || !HASH.test(mint)) {
    throw new Error("Incomplete campaign mint history.");
  }
  const [close] = await rows<{
    tx_hash: string; block_hash: string; tx_timestamp: number; plutus_contracts: ScriptExecution[];
    assets_minted: { policy_id: string; asset_name: string; quantity: string }[];
    inputs: (Point & { asset_list: { policy_id: string; asset_name: string; quantity: string }[] })[];
  }>("/tx_info", { _tx_hashes: [burn], _scripts: true, _inputs: true, _assets: true });
  const spent = close?.inputs.find(i => i.asset_list?.some(a =>
    a.policy_id === protocol.policyId && a.asset_name === id && a.quantity === "1"));
  const execution = close?.plutus_contracts.find(s => spent && s.script_hash === protocol.scriptHash &&
    s.spends_input?.tx_hash === spent.tx_hash && s.spends_input.tx_index === spent.tx_index &&
    s.valid_contract && s.input.redeemer.purpose === "spend");
  const action = execution?.input.redeemer.datum.value.constructor;
  if (close?.tx_hash !== burn || !spent || !HASH.test(spent.tx_hash) || (action !== 1 && action !== 2) ||
      !Number.isSafeInteger(close.tx_timestamp) || close.tx_timestamp <= 0 || close.tx_timestamp > 8_640_000_000_000) {
    throw new Error("Could not verify the campaign's closing spend.");
  }
  const [{ core, deserializeAddress, signedKeyHashes }, lib, records] = await Promise.all([
    loadMeshCore(), loadOffChainLibrary(),
    rows<ConfirmedRow>("/tx_cbor", { _tx_hashes: [spent.tx_hash, burn] }),
  ]);
  async function confirmed(hash: string) {
    const matching = records.filter(r => r.tx_hash === hash);
    const record = matching[0];
    if (!record || matching.length !== 1 || !HASH.test(record.block_hash) || record.cbor.length > 65_536 ||
        (hash === burn && record.block_hash !== close!.block_hash)) throw new Error("Missing confirmed campaign transaction.");
    const raw = core.TxCBOR(record.cbor);
    const tx = core.Transaction.fromCbor(raw);
    const bytes = core.readTransactionItems(raw).top.items[0];
    if (!bytes || !tx.isValid() || core.blake2b.hash(core.HexBlob.fromBytes(bytes), 32).toString() !== hash) {
      throw new Error("Campaign transaction verification failed.");
    }
    const body = tx.body().toCore();
    const { invalidBefore, invalidHereafter } = body.validityInterval ?? {};
    if ((body.networkId !== undefined && body.networkId !== 0) ||
        (invalidBefore !== undefined && invalidHereafter !== undefined && invalidBefore >= invalidHereafter)) {
      throw new Error("Unexpected campaign transaction network or interval.");
    }
    const witnesses = tx.witnessSet();
    const required = new Set<string>(body.requiredExtraSignatures ?? []);
    // Mesh returns only distinct keys whose signatures verify against the body.
    const signed = new Set(await signedKeyHashes(raw));
    if (!signed.size || signed.size !== witnesses.vkeys()?.values().length || [...required].some(k => !signed.has(k))) {
      throw new Error("Missing or invalid campaign transaction signature.");
    }
    return { hash, raw, body, witnesses, required, signed };
  }
  type Transaction = Awaited<ReturnType<typeof confirmed>>;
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
  const [parent, closing] = await Promise.all([confirmed(spent.tx_hash), confirmed(burn)]);
  const live = continuing(parent);
  const { body } = closing;
  const closingSpend = campaignSpend(closing);
  if (spent.tx_index !== 0 || closingSpend.parentHash !== spent.tx_hash || closingSpend.data.getAlternative() !== BigInt(action) ||
      body.mint?.size !== 1 || body.mint.get(live.unit) !== -1n) {
    throw new Error("The receipt does not spend and close this campaign.");
  }
  const burns = closing.witnesses.redeemers()?.values().filter(r => r.tag() === core.RedeemerTag.Mint) ?? [];
  const redeemer = burns[0];
  const closeData = redeemer?.data().asConstrPlutusData();
  const burnExecution = close.plutus_contracts.find(s => s.valid_contract && s.script_hash === protocol.scriptHash &&
    s.input.redeemer.purpose === "mint");
  const asset = close.assets_minted?.[0];
  if (!asset || close.assets_minted.length !== 1 || asset.policy_id !== protocol.policyId || asset.asset_name !== id ||
      asset.quantity !== "-1" || burns.length !== 1 || !redeemer || redeemer.index() !== 0n ||
      closeData?.getAlternative() !== 1n || closeData.getData().getLength() !== 0 ||
      burnExecution?.input.redeemer.datum.hash !== redeemer.data().hash()) {
    throw new Error("Inconsistent campaign token burn.");
  }
  // No continuing datum exists at close. Check the spend against the execution record.
  if (closingSpend.redeemerHash !== execution?.input.redeemer.datum.hash ||
      (action === 2 && closingSpend.data.getData().getLength() !== 0)) {
    throw new Error("Closing payment or refund differs from the confirmed spend.");
  }
  const { campaign } = live;
  const { terms, evidence, evidenceHex } = campaign;
  const payments: MilestonePayment[] = [];
  if (terms.milestones.length > lib.MAX_MILESTONES || evidence.length >= terms.milestones.length) {
    throw new Error("Unexpected campaign milestone count.");
  }
  const notes = evidenceHex ?? evidence.map(note => core.HexBlob.fromBytes(new TextEncoder().encode(note)));
  function payment(tx: Transaction, milestone: number, spend: ReturnType<typeof campaignSpend>) {
    const until = lib.roundValidityInward({ until: terms.milestones[milestone - 1]!.deadline }, "preprod").invalidHereafter;
    const expiry = tx.body.validityInterval?.invalidHereafter;
    if (until === undefined || expiry === undefined || Number(expiry) > until || (tx.hash !== burn && tx.body.mint?.size)) {
      throw new Error("Unexpected milestone payment interval or mint.");
    }
    const fields = spend.data.getData();
    const bytes = fields.getLength() === 1 && fields.get(0).asBoundedBytes();
    if (spend.data.getAlternative() !== 1n || !bytes || !bytes.length || bytes.length > lib.MAX_EVIDENCE_BYTES) {
      throw new Error("Missing payment evidence.");
    }
    const hex = core.HexBlob.fromBytes(bytes);
    const payment = lib.verifyPaymentProof(campaign, milestone, hex, tx.body, tx.signed);
    let note: string;
    try { note = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { note = `0x${hex}`; }
    return { milestone, txHash: tx.hash, evidence: note, ...payment };
  }

  // The last continuing output contains every earlier note. Fetch only its preceding
  // campaign payments (at most two), never unrelated fee or collateral transactions.
  let cursor = parent;
  for (let n = evidence.length; n > 0; n--) {
    const spend = campaignSpend(cursor);
    payments.unshift(payment(cursor, n, spend));
    if (n === 1) break;
    if (!records.some(r => r.tx_hash === spend.parentHash)) {
      records.push(...await rows<ConfirmedRow>("/tx_cbor", { _tx_hashes: [spend.parentHash] }));
    }
    cursor = await confirmed(spend.parentHash);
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
    const last = payment(closing, evidence.length + 1, closingSpend);
    payments.push(last);
    expected.push({ role: "Developer payment", address: terms.developer, amount: last.developer });
    if (last.protocolFee) expected.push({ role: "Protocol fee", address: terms.feeTo, amount: last.protocolFee });
  }
  const outputs = expected.map((p, i) => {
    const out = body.outputs[i];
    if (!out || !lib.isAdaPayout(out, p.address) || out.value.coins < p.amount) throw new Error("Unexpected closing payout.");
    return { ...p, amount: out.value.coins };
  });
  const dueAt = lib.refundDueAt(campaign);
  const dueSlot = dueAt === null ? undefined : lib.roundValidityInward({ from: dueAt }, "preprod").invalidBefore;
  const publicRefund = dueSlot !== undefined && Number(body.validityInterval?.invalidBefore ?? -1) >= dueSlot;
  if (action === 2 && !publicRefund && [...closing.required].filter(k => terms.approvers.includes(k)).length < terms.quorum) {
    throw new Error("Insufficient approvals for an early refund.");
  }
  const reason = action === 1 ? "The final milestone was paid." : !publicRefund
    ? "The approvers authorized an early refund."
    : lib.unitsLeft(campaign) > 0 ? "Funding closed before the campaign reached its goal."
    : `Milestone ${campaign.evidence.length + 1} was still unpaid at its deadline.`;
  let soleSigner = null;
  if (closing.signed.size === 1 && !closing.witnesses.bootstraps()?.values().length) {
    const [paymentKeyHash] = [...closing.signed];
    if (!paymentKeyHash) throw new Error("Missing closing signature.");
    const actors = [terms.sponsor, terms.developer, terms.feeTo, ...campaign.positions.map(p => p.refundTo)];
    const signsForCampaign = campaign.terms.approvers.includes(paymentKeyHash) ||
      actors.some(address => deserializeAddress(address).pubKeyHash === paymentKeyHash);
    soleSigner = { paymentKeyHash, independentRefund: action === 2 && publicRefund && !signsForCampaign };
  }
  return { live, action: action === 2 ? "refund" : "pay", reason, created: mint, closed: burn,
    at: close.tx_timestamp * 1000, fee: body.fee, outputs, payments, soleSigner };
}
