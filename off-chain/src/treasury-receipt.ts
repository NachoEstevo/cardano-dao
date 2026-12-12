import { serializeData } from "@meshsdk/core";
import { bool, decodeKeyAddress, decodeTextBytes, fields, hash, lovelace, type PlutusJson } from "./datum.js";
import { getDeployment } from "./deployments.js";
import { decodeSettings, holdsSettingsNft } from "./settings.js";
import { type Read, type RecordTx, type StateHistory, stateHistory, verifyBurn, verifyOpening } from "./state-receipt.js";
import {
  buyFromTreasury, type Invoice, joinTreasury, openTreasury, proposeInvoice, resolveInvoice,
  type Treasury, TREASURY_RESERVE, treasuryBalance, treasuryDatum, treasuryDecision, treasuryPayouts, voteOnInvoice,
} from "./treasury.js";
import {
  assertTreasuryDeployment, type LiveTreasury, parseLiveTreasury, type TreasuryProtocol,
} from "./treasury-protocol.js";

export type { StateRecord as TreasuryRecord } from "./state-receipt.js";

/** Amounts are nonnegative lovelace. Deposits exclude the reserve. The balance
 * includes it and represents the entire state output after this transaction. */
export type TreasuryEvent = {
  txHash: string;
  fee: bigint;
  balance: bigint;
} & (
  | { action: "open" | "join"; member: string; amount: bigint }
  | { action: "buy"; amount: bigint }
  | { action: "propose"; invoice: Invoice }
  | { action: "vote"; voter: string; approve: boolean }
  | { action: "resolve"; invoice: Invoice; decision: ReturnType<typeof treasuryDecision>; amount: bigint }
  | { action: "settle"; amount: bigint }
);

export type TreasuryHistory = {
  id: string;
  opened: string;
  /** The last verified state, immediately before the burn for a closed treasury. */
  treasury: Treasury;
  events: TreasuryEvent[];
};

export type TreasuryReceipt = TreasuryHistory & {
  settled: string;
  payouts: ReturnType<typeof treasuryPayouts>;
};

function stateOf(tx: RecordTx, protocol: TreasuryProtocol, id: string) {
  const out = tx.outputs[0];
  const state = out && parseLiveTreasury(out, protocol);
  if (!state || state.id !== id) throw new Error("Missing or invalid treasury state in transaction history.");
  return state.treasury;
}

function checkState(actual: Treasury, expected: Treasury) {
  if (serializeData(treasuryDatum(actual), "Mesh") !== serializeData(treasuryDatum(expected), "Mesh")) {
    throw new Error("Treasury terms, balances or votes differ from the signed action.");
  }
}

/** Read Settings at the exact outpoint referenced by Open, even if the
 * operator has paused new treasuries since then. */
async function verifySettings(
  tx: RecordTx, protocol: TreasuryProtocol, lookup: (hash: string) => Promise<RecordTx>,
) {
  const script = getDeployment("preprod")!.treasury?.referenceScript;
  const refs = (tx.body.referenceInputs ?? []).filter(r =>
    !(script && r.txId === script.txHash && r.index === script.outputIndex));
  if (refs.length > 8) throw new Error("Too many references to replay this opening.");
  for (const ref of refs) {
    const source = await lookup(ref.txId);
    const out = source.outputs[ref.index];
    if (!out?.output.plutusData || !holdsSettingsNft(out, protocol.settings)) continue;
    if (!decodeSettings(out.output.plutusData, 0).state.rules.open) throw new Error("Settings did not allow opening.");
    return;
  }
  throw new Error("Cannot authenticate the treasury's opening Settings reference.");
}

function authorized(tx: RecordTx, key: PlutusJson) {
  const member = hash(key);
  if (!tx.required.has(member)) throw new Error("The treasury action lacks the required member signature.");
  return member;
}

function verifyStep(tx: RecordTx, before: Treasury, after: Treasury): TreasuryEvent {
  const { data } = tx.spend();
  const event = { txHash: tx.id, fee: tx.body.fee, balance: treasuryBalance(after) };
  if (data.constructor === 4n) {
    fields(data, 0, 4n);
    const invoice = before.pending;
    if (!invoice || tx.start === undefined) throw new Error("Cannot verify the invoice resolution time.");
    const decision = treasuryDecision(before);
    checkState(after, resolveInvoice(before, tx.start));
    if (decision.approved) tx.payout(1, invoice.recipient, invoice.amount);
    return { ...event, action: "resolve", invoice, decision, amount: decision.approved ? invoice.amount : 0n };
  }
  if (tx.end === undefined) throw new Error("Missing treasury action deadline.");
  switch (data.constructor) {
    case 0n: {
      const member = authorized(tx, fields(data, 1)[0]);
      checkState(after, joinTreasury(before, member, tx.end));
      return { ...event, action: "join", member, amount: event.balance - treasuryBalance(before) };
    }
    case 1n:
      fields(data, 0, 1n);
      checkState(after, buyFromTreasury(before, tx.end));
      return { ...event, action: "buy", amount: before.terms.price };
    case 2n: {
      if (tx.start === undefined || !after.pending) throw new Error("Missing invoice or proposal start time.");
      const [key, recipient, rawTitle, rawEvidence, amount] = fields(data, 5, 2n);
      const title = decodeTextBytes(rawTitle);
      const evidence = decodeTextBytes(rawEvidence);
      checkState(after, proposeInvoice(before, {
        proposer: authorized(tx, key), recipient: decodeKeyAddress(recipient, 0), amount: lovelace(amount),
        title: title.text, titleHex: title.rawHex, evidence: evidence.text, evidenceHex: evidence.rawHex,
      }, tx.start, tx.end));
      return { ...event, action: "propose", invoice: after.pending };
    }
    case 3n: {
      const [key, choice] = fields(data, 2, 3n);
      const voter = authorized(tx, key);
      const approve = bool(choice);
      checkState(after, voteOnInvoice(before, voter, approve, tx.end));
      return { ...event, action: "vote", voter, approve };
    }
    default:
      throw new Error("Unexpected continuing treasury action.");
  }
}

async function replay(protocol: TreasuryProtocol, id: string, history: StateHistory): Promise<TreasuryHistory> {
  const { opened, states, lookup } = history;
  const [opening] = states;
  let treasury = stateOf(opening, protocol, id);
  const member = treasury.joined[0];
  const { start, end } = verifyOpening(opening, protocol.policyId, id, member);
  checkState(treasury, openTreasury(treasury.terms, start, end));
  await verifySettings(opening, protocol, lookup);
  const balance = treasuryBalance(treasury);
  const events: TreasuryEvent[] = [{
    txHash: opened, fee: opening.body.fee, action: "open", member, amount: balance - TREASURY_RESERVE, balance,
  }];
  for (const tx of states.slice(1)) {
    const next = stateOf(tx, protocol, id);
    events.push(verifyStep(tx, treasury, next));
    treasury = next;
  }
  return { id, opened, treasury, events };
}

/** The caller supplies an unspent output from its live provider. Verify its
 * history up to that exact outpoint without assuming it will remain unspent. */
export async function readActiveTreasuryHistory(
  protocol: TreasuryProtocol, live: LiveTreasury, read: Read,
): Promise<TreasuryHistory> {
  assertTreasuryDeployment(protocol, "preprod");
  const state = parseLiveTreasury(live.utxo, protocol);
  if (!state || state.id !== live.id || state.unit !== live.unit || state.lovelace !== live.lovelace ||
      live.utxo.input.outputIndex !== 0) throw new Error("Invalid live treasury output.");
  checkState(state.treasury, live.treasury);
  const history = await stateHistory(read, "treasury", protocol.policyId, live.id, live.utxo.input.txHash);
  if (!history) throw new Error("Missing treasury mint history.");
  const result = await replay(protocol, live.id, history);
  checkState(result.treasury, state.treasury);
  return result;
}

/** A missing burn is not a receipt. Missing evidence after a burn is an error. */
export async function readTreasuryReceipt(
  protocol: TreasuryProtocol, id: string, read: Read,
): Promise<TreasuryReceipt | null> {
  assertTreasuryDeployment(protocol, "preprod");
  const history = await stateHistory(read, "treasury", protocol.policyId, id);
  if (!history?.close) return null;
  const { close } = history;
  const start = verifyBurn(close, protocol.policyId + id, 5n);
  const result = await replay(protocol, id, history);
  const payouts = treasuryPayouts(result.treasury, start);
  for (const [i, { address, lovelace }] of payouts.entries()) close.payout(i, address, lovelace);
  result.events.push({
    txHash: close.id, fee: close.body.fee, action: "settle", amount: treasuryBalance(result.treasury), balance: 0n,
  });
  return { ...result, settled: close.id, payouts };
}
