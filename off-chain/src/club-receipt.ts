import { serializeData } from "@meshsdk/core";
import {
  buyFromClub, type Club, clubDatum, clubDecision, CLUB_RESERVE, openClub, voteInClub,
} from "./club.js";
import { assertClubDeployment, type ClubProtocol, parseLiveClub } from "./club-protocol.js";
import { bool, bytes, fields, hash, parseAddress } from "./datum.js";
import { getDeployment } from "./deployments.js";
import { verifyPaymentProof } from "./payment-proof.js";
import { parseLiveCampaign } from "./protocol.js";
import { type Read, type RecordTx, stateHistory, verifyBurn, verifyOpening } from "./state-receipt.js";

export type { StateRecord as ClubRecord } from "./state-receipt.js";
export type ClubEvent = {
  txHash: string;
  fee: bigint;
} & (
  | { action: "open" | "buy" | "settle" }
  | { action: "vote"; voter: string; approve: boolean }
);

export type ClubReceipt = {
  id: string;
  opened: string;
  settled: string;
  projectTx: string;
  club: Club;
  decision: ReturnType<typeof clubDecision>;
  events: ClubEvent[];
};

function stateOf(tx: RecordTx, protocol: ClubProtocol, id: string) {
  const out = tx.outputs.find(o => o.input.outputIndex === 0);
  const state = out && parseLiveClub(out, protocol);
  if (!state || state.id !== id) throw new Error("Missing club in transaction history.");
  return state.club;
}

function checkState(actual: Club, expected: Club) {
  if (serializeData(clubDatum(actual), "Mesh") !== serializeData(clubDatum(expected), "Mesh")) {
    throw new Error("Club terms or accounting changed unexpectedly.");
  }
}

async function verifyClubOpening(
  tx: RecordTx, club: Club, protocol: ClubProtocol, id: string,
  lookup: (hash: string) => Promise<RecordTx>,
) {
  const { terms } = club;
  const developer = parseAddress(terms.developer)!.payment.hash;
  const { start, end } = verifyOpening(tx, protocol.policyId, id, developer);
  const script = getDeployment("preprod")!.club!.referenceScript;
  const refs = (tx.body.referenceInputs ?? []).filter(r => r.index === 0 &&
    !(r.txId === script.txHash && r.index === script.outputIndex));
  if (refs.length > 8) throw new Error("Too many references to replay this opening.");
  for (const ref of refs) {
    const source = await lookup(ref.txId);
    const out = source.outputs.find(u => u.input.outputIndex === ref.index);
    const project = out && parseLiveCampaign(out, protocol.campaign);
    if (!project || project.id !== terms.campaignId) continue;
    checkState(club, openClub(project, terms, start, end));
    const count = project.campaign.evidence.length;
    const [note] = fields(source.spend().data, 1, 1n);
    if (source.body.mint?.size || source.end === undefined ||
        source.end > project.campaign.terms.milestones[count - 1].deadline) {
      throw new Error("Invalid source milestone transaction.");
    }
    verifyPaymentProof(project.campaign, count, bytes(note), source.body, source.signed);
    return ref.txId;
  }
  throw new Error("Could not authenticate the club's source project.");
}

function verifyStep(tx: RecordTx, before: Club, after: Club): ClubEvent {
  const { data } = tx.spend();
  const event = { txHash: tx.id, fee: tx.body.fee };
  const t = before.terms;
  if (tx.end === undefined) throw new Error("Invalid continuing transaction.");
  if (data.constructor === 0n) {
    fields(data, 0);
    checkState(after, buyFromClub(before, tx.end - 1));
    tx.payout(1, t.developer, t.price - t.perSale);
    return { ...event, action: "buy" };
  }
  const [key, choice] = fields(data, 2, 1n);
  const voter = hash(key);
  const approve = bool(choice);
  if (tx.start === undefined || tx.end > t.voteClose || !tx.required.has(voter)) {
    throw new Error("The club ballot does not match the signing member or voting window.");
  }
  checkState(after, voteInClub(before, voter, approve, tx.start));
  return { ...event, action: "vote", approve, voter };
}

function verifySettlement(tx: RecordTx, club: Club, unit: string) {
  if (verifyBurn(tx, unit, 2n) < club.terms.voteClose) {
    throw new Error("Missing timely settlement and club token burn.");
  }
  const decision = clubDecision(club);
  tx.payout(0, club.terms.developer, CLUB_RESERVE);
  let index = 1;
  if (decision.approved) tx.payout(index++, club.terms.beneficiary, decision.grant);
  for (const share of decision.shares) tx.payout(index++, share.address, share.amount);
  return decision;
}

/**
 * Follow actual spent outpoints backwards from the burn. Replay each sale,
 * replacement ballot and distribution. An incomplete history is never
 * presented as a zero balance. The read limit does not restrict settlement.
 */
export async function readClubReceipt(
  protocol: ClubProtocol, id: string, read: Read,
): Promise<ClubReceipt | null> {
  assertClubDeployment(protocol, "preprod");
  const history = await stateHistory(read, "club", protocol.policyId, id);
  if (!history?.close) return null;
  const { opened, states, close, lookup } = history;
  let club = stateOf(states[0], protocol, id);
  const projectTx = await verifyClubOpening(states[0], club, protocol, id, lookup);
  const events: ClubEvent[] = [{ txHash: opened, fee: states[0].body.fee, action: "open" }];
  for (const tx of states.slice(1)) {
    const next = stateOf(tx, protocol, id);
    events.push(verifyStep(tx, club, next));
    club = next;
  }
  const decision = verifySettlement(close, club, protocol.policyId + id);
  events.push({ txHash: close.id, fee: close.body.fee, action: "settle" });
  return { id, opened, settled: close.id, projectTx, club, decision, events };
}
