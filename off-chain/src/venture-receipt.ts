import { bool, decodeKeyAddress, decodeTextBytes, fields, hash, parseAddress, positiveInt } from "./datum.js";
import { getDeployment } from "./deployments.js";
import {
  type Read, readMemberRules, type RecordTx, type StateHistory, stateHistory, verifyBurn, verifyOpening,
} from "./state-receipt.js";
import {
  backVenture, buyFromVenture, deliverVenture, encodeVentureDatum, openVenture, resolveVenture,
  validateVentureInterval, type Venture, ventureBalance, ventureDecision, type VenturePayout,
  venturePayouts, voteOnVenture,
} from "./venture.js";
import {
  assertVentureDeployment, type LiveVenture, parseLiveVenture, type VentureProtocol,
} from "./venture-protocol.js";

export type { StateRecord as VentureRecord } from "./state-receipt.js";

/** Actors are payment key hashes. Amounts are lovelace. The balance includes
 * the reserve, and payouts are the ordered transfers outside the state. */
export type VentureEvent = {
  txHash: string;
  fee: bigint;
  balance: bigint;
  payouts: VenturePayout[];
} & (
  | { action: "open"; developer: string }
  | { action: "back"; backer: string; units: number; amount: bigint }
  | { action: "deliver"; evidence: string; evidenceHex?: string }
  | { action: "vote"; voter: string; approve: boolean }
  | { action: "resolve"; decision: ReturnType<typeof ventureDecision> }
  | { action: "buy"; buyer: string; amount: bigint }
  | { action: "settle" }
);

export type VentureHistory = {
  id: string;
  opened: string;
  /** The last verified state, immediately before the burn for a closed project. */
  venture: Venture;
  events: VentureEvent[];
};

export type VentureReceipt = VentureHistory & {
  settled: string;
  /** The burn's transfers. Earlier refunds and payments are on their events. */
  payouts: VenturePayout[];
};

function stateOf(tx: RecordTx, protocol: VentureProtocol, id: string) {
  const out = tx.outputs[0];
  const state = out && parseLiveVenture(out, protocol);
  if (!state || state.id !== id) throw new Error("Missing or invalid project state in transaction history.");
  return state.venture;
}

function checkState(actual: Venture | null, expected: Venture | null) {
  if (!actual || !expected) {
    if (actual !== expected) throw new Error("Project closure does not match the decision.");
  } else if (encodeVentureDatum(actual) !== encodeVentureDatum(expected)) {
    throw new Error("Project terms, positions, evidence, votes or sales differ from the signed action.");
  }
}

function authorized(tx: RecordTx, key: string) {
  if (!tx.required.has(key)) throw new Error("The project action lacks the required signature.");
  return key;
}

function verifyStep(tx: RecordTx, before: Venture, after: Venture | null): VentureEvent {
  const { start, end } = tx;
  if (start === undefined || end === undefined) throw new Error("Missing project validity interval.");
  validateVentureInterval(start, end);
  const { data } = tx.spend();
  function confirm(next: Venture | null, payouts: VenturePayout[] = []) {
    checkState(after, next);
    const offset = next ? 1 : 0;
    for (const [i, { address, lovelace }] of payouts.entries()) tx.payout(offset + i, address, lovelace);
    return { txHash: tx.id, fee: tx.body.fee, balance: next ? ventureBalance(next) : 0n, payouts };
  }
  switch (data.constructor) {
    case 0n: {
      const [address, count] = fields(data, 2);
      const refundTo = decodeKeyAddress(address, 0);
      const backer = authorized(tx, parseAddress(refundTo)!.payment.hash);
      const units = positiveInt(count);
      const event = confirm(backVenture(before, refundTo, units, end));
      return { ...event, action: "back", backer, units, amount: event.balance - ventureBalance(before) };
    }
    case 1n: {
      const evidence = decodeTextBytes(fields(data, 1, 1n)[0]);
      authorized(tx, parseAddress(before.terms.developer)!.payment.hash);
      const event = confirm(deliverVenture(before, evidence.text, end, evidence.rawHex));
      return {
        ...event, action: "deliver", evidence: evidence.text,
        ...(evidence.validUtf8 ? {} : { evidenceHex: evidence.rawHex }),
      };
    }
    case 2n: {
      const [key, choice] = fields(data, 2, 2n);
      const voter = authorized(tx, hash(key));
      const approve = bool(choice);
      const event = confirm(voteOnVenture(before, voter, approve, end));
      return { ...event, action: "vote", voter, approve };
    }
    case 3n: {
      fields(data, 0, 3n);
      const { next, payouts } = resolveVenture(before, start, end);
      return { ...confirm(next, payouts), action: "resolve", decision: ventureDecision(before) };
    }
    case 4n: {
      const buyer = authorized(tx, hash(fields(data, 1, 4n)[0]));
      // The sale counter carries no buyer identity. Bind the claim to the
      // unique key required by the signed body, even if other keys paid fees.
      if (tx.required.size !== 1) throw new Error("Ambiguous buyer signature.");
      const { next, payouts } = buyFromVenture(before, end);
      return { ...confirm(next, payouts), action: "buy", buyer, amount: before.terms.price };
    }
    case 5n:
      fields(data, 0, 5n);
      return { ...confirm(null, venturePayouts(before, start)), action: "settle" };
    default:
      throw new Error("Unexpected project action.");
  }
}

async function replay(protocol: VentureProtocol, id: string, history: StateHistory): Promise<VentureHistory> {
  const { opened, states } = history;
  const [opening] = states;
  let venture = stateOf(opening, protocol, id);
  const developer = parseAddress(venture.terms.developer)!.payment.hash;
  const { start, end } = verifyOpening(opening, protocol.policyId, id, developer);
  const reference = getDeployment("preprod")!.venture?.referenceScript;
  const rules = await readMemberRules(protocol, reference, opening, history);
  checkState(venture, openVenture(venture.terms, rules, start, end));
  const events: VentureEvent[] = [{
    txHash: opened, fee: opening.body.fee, action: "open", developer, balance: ventureBalance(venture), payouts: [],
  }];
  for (const tx of states.slice(1)) {
    const next = stateOf(tx, protocol, id);
    events.push(verifyStep(tx, venture, next));
    venture = next;
  }
  return { id, opened, venture, events };
}

/** Verify a provider's snapshot through the exact unspent outpoint it supplied. */
export async function readActiveVentureHistory(
  protocol: VentureProtocol, live: LiveVenture, read: Read,
): Promise<VentureHistory> {
  assertVentureDeployment(protocol, "preprod");
  const state = parseLiveVenture(live.utxo, protocol);
  if (!state || state.id !== live.id || state.unit !== live.unit || state.lovelace !== live.lovelace ||
      live.utxo.input.outputIndex !== 0) throw new Error("Invalid live project output.");
  checkState(state.venture, live.venture);
  const history = await stateHistory(read, "venture", protocol.policyId, live.id, live.utxo.input.txHash);
  if (!history) throw new Error("Missing project mint history.");
  const result = await replay(protocol, live.id, history);
  checkState(result.venture, state.venture);
  return result;
}

/** A failed resolution and a final sales settlement both burn the project token. */
export async function readVentureReceipt(
  protocol: VentureProtocol, id: string, read: Read,
): Promise<VentureReceipt | null> {
  assertVentureDeployment(protocol, "preprod");
  const history = await stateHistory(read, "venture", protocol.policyId, id);
  if (!history?.close) return null;
  const { close } = history;
  const result = await replay(protocol, id, history);
  verifyBurn(close, protocol.policyId + id, result.venture.salesClose === null ? 3n : 5n);
  const event = verifyStep(close, result.venture, null);
  result.events.push(event);
  return { ...result, settled: close.id, payouts: event.payouts };
}
