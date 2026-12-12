import { core, networkConfig, serializeData, signedKeyHashes, timeAt } from "@meshsdk/core";
import {
  buyFromClub, type Club, clubDatum, clubDecision, CLUB_RESERVE, openClub, voteInClub,
} from "./club.js";
import { assertClubDeployment, type ClubProtocol, parseLiveClub } from "./club-protocol.js";
import { bool, bytes, fields, hash, nonNegativeInt, parseAddress, parseDatum } from "./datum.js";
import { getDeployment } from "./deployments.js";
import { verifyPaymentProof } from "./payment-proof.js";
import { campaignTokenName, parseLiveCampaign } from "./protocol.js";

const digest = /^[0-9a-f]{64}$/;
const preprod = networkConfig("preprod");
const MAX_STEPS = 64;

/** Confirmation metadata is supplied by the chain indexer. A signed body by
 * itself is not a proof that a block belongs to the canonical chain. */
export type ClubRecord = { tx_hash: string; block_hash: string; cbor: string };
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

type Read = <T>(resource: string, body?: Record<string, unknown>) => Promise<T[]>;

async function inspect(record: ClubRecord) {
  const { tx_hash: id, block_hash: block, cbor } = record;
  if (!digest.test(id) || !digest.test(block) || cbor.length > 65_536) {
    throw new Error("Expected a confirmed Preprod transaction.");
  }
  const raw = core.TxCBOR(cbor);
  const tx = core.Transaction.fromCbor(raw);
  const bytes = core.readTransactionItems(raw).top.items[0];
  if (!bytes || !tx.isValid() || core.blake2b.hash(core.HexBlob.fromBytes(bytes), 32).toString() !== id) {
    throw new Error("Invalid club transaction body.");
  }
  const body = tx.body().toCore();
  if (body.networkId !== undefined && body.networkId !== 0) throw new Error("Unexpected network in Preprod receipt.");
  const signed = new Set(await signedKeyHashes(raw));
  const required = new Set<string>(body.requiredExtraSignatures ?? []);
  if (!signed.size || [...required].some(k => !signed.has(k))) {
    throw new Error("Missing or invalid transaction signature.");
  }
  const { invalidBefore, invalidHereafter } = body.validityInterval ?? {};
  const start = invalidBefore === undefined ? undefined : timeAt(preprod, Number(invalidBefore));
  const end = invalidHereafter === undefined ? undefined : timeAt(preprod, Number(invalidHereafter));
  if ((start !== undefined && !Number.isSafeInteger(start)) || (end !== undefined && !Number.isSafeInteger(end)) ||
      (start !== undefined && end !== undefined && start >= end)) {
    throw new Error("Invalid transaction validity interval.");
  }
  const outputs = core.getTransactionOutputs(raw);
  const mint = () => {
    const redeemers = tx.witnessSet().redeemers()?.values().filter(r => r.tag() === core.RedeemerTag.Mint) ?? [];
    if (redeemers.length !== 1 || Number(redeemers[0].index()) !== 0) {
      throw new Error("Expected exactly one club mint redeemer.");
    }
    return parseDatum(redeemers[0].data().toCbor());
  };
  const spend = () => {
    const redeemers = tx.witnessSet().redeemers()?.values()
      .filter(r => r.tag() === core.RedeemerTag.Spend) ?? [];
    const [redeemer] = redeemers;
    const inputs = [...body.inputs].sort((a, b) => a.txId.localeCompare(b.txId) || a.index - b.index);
    const previous = redeemer && inputs[Number(redeemer.index())];
    if (!redeemer || redeemers.length !== 1 || previous?.index !== 0) {
      throw new Error("Invalid club spend reference.");
    }
    return { previous: previous.txId, data: parseDatum(redeemer.data().toCbor()) };
  };
  const payout = (index: number, address: string, amount: bigint) => {
    const out = body.outputs[index];
    if (!out || out.address !== address || out.value.coins !== amount || out.value.assets?.size ||
        out.datum || out.datumHash || out.scriptReference) {
      throw new Error("Unexpected club payout.");
    }
  };
  return { id, body, signed, required, start, end, outputs, spend, mint, payout };
}
type RecordTx = Awaited<ReturnType<typeof inspect>>;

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

async function verifyOpening(
  tx: RecordTx, club: Club, protocol: ClubProtocol, id: string,
  lookup: (hash: string) => Promise<RecordTx>,
) {
  const { terms } = club;
  const developer = parseAddress(terms.developer)!.payment.hash;
  const [seed] = fields(tx.mint(), 1);
  const [seedHash, seedIndex] = fields(seed, 2);
  const txHash = bytes(seedHash);
  const outputIndex = nonNegativeInt(seedIndex);
  if (tx.start === undefined || tx.end === undefined || !tx.required.has(developer) ||
      tx.body.mint?.size !== 1 || tx.body.mint.get((protocol.policyId + id) as core.AssetId) !== 1n ||
      !digest.test(txHash) || campaignTokenName({ txHash, outputIndex }) !== id ||
      !tx.body.inputs.some(i => i.txId === txHash && i.index === outputIndex)) {
    throw new Error("Cannot authenticate club opening.");
  }
  const script = getDeployment("preprod")!.club!.referenceScript;
  const refs = (tx.body.referenceInputs ?? []).filter(r => r.index === 0 &&
    !(r.txId === script.txHash && r.index === script.outputIndex));
  if (refs.length > 8) throw new Error("Too many references to replay this opening.");
  for (const ref of refs) {
    const source = await lookup(ref.txId);
    const out = source.outputs.find(u => u.input.outputIndex === ref.index);
    const project = out && parseLiveCampaign(out, protocol.campaign);
    if (!project || project.id !== terms.campaignId) continue;
    checkState(club, openClub(project, terms, tx.start, tx.end));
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
  if (tx.body.mint?.size || tx.end === undefined) throw new Error("Invalid continuing transaction.");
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
  fields(tx.spend().data, 0, 2n);
  fields(tx.mint(), 0, 1n);
  if (tx.body.mint?.size !== 1 || tx.body.mint.get(unit as core.AssetId) !== -1n ||
      tx.start === undefined || tx.start < club.terms.voteClose) {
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
  if (!digest.test(id)) throw new Error("Invalid club ID.");
  const history = await read<{
    policy_id: string; asset_name: string; minting_txs: { tx_hash: string; quantity: string }[];
  }>(`/asset_history?_asset_policy=${protocol.policyId}&_asset_name=${id}`);
  const events = history.find(h => h.policy_id === protocol.policyId && h.asset_name === id)?.minting_txs ?? [];
  const settled = events.find(e => e.quantity === "-1")?.tx_hash;
  if (!settled) return null;
  const opened = events.find(e => e.quantity === "1")?.tx_hash;
  if (!opened || events.length !== 2) throw new Error("Inconsistent club mint history.");
  async function lookup(key: string) {
    if (!digest.test(key)) throw new Error("Invalid transaction ID.");
    const rows = await read<ClubRecord>("/tx_cbor", { _tx_hashes: [key] });
    const found = rows.filter(row => row.tx_hash === key);
    if (found.length !== 1) throw new Error("Missing or ambiguous club transaction.");
    return inspect(found[0]);
  }
  const close = await lookup(settled);
  let cursor = await lookup(close.spend().previous);
  const club = stateOf(cursor, protocol, id);
  const decision = verifySettlement(close, club, protocol.policyId + id);
  const steps: ClubEvent[] = [{ txHash: settled, fee: close.body.fee, action: "settle" }];
  let state = club;
  while (cursor.id !== opened) {
    if (steps.length >= MAX_STEPS) throw new Error("This club exceeds the replay limit of 64 spends.");
    const parent = await lookup(cursor.spend().previous);
    const before = stateOf(parent, protocol, id);
    steps.unshift(verifyStep(cursor, before, state));
    cursor = parent;
    state = before;
  }
  const projectTx = await verifyOpening(cursor, state, protocol, id, lookup);
  steps.unshift({ txHash: opened, fee: cursor.body.fee, action: "open" });
  return { id, opened, settled, projectTx, club, decision, events: steps };
}
