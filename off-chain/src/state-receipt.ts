import { core, networkConfig, signedKeyHashes, timeAt } from "@meshsdk/core";
import { bytes, fields, nonNegativeInt, parseDatum } from "./datum.js";
import type { ReferenceScriptLocation } from "./deployments.js";
import { isAdaPayout } from "./payment-proof.js";
import { campaignTokenName } from "./protocol.js";
import { decodeSettings, holdsSettingsNft, type SettingsRef } from "./settings.js";

const digest = /^[0-9a-f]{64}$/;
const preprod = networkConfig("preprod");
// Eight members each proposing once and all voting on every invoice already
// require 88 spends including joins and closure. Leave room for purchases
// and changed ballots, while bounding a public indexer's work per replay.
const MAX_SPENDS = 128;

/** The indexer attests to inclusion and script execution. Independently
 * authenticate the body, key signatures and observable state transitions. */
export type StateRecord = { tx_hash: string; block_hash: string; cbor: string };
export type Read = <T>(resource: string, body?: Record<string, unknown>) => Promise<T[]>;
export type RecordTx = Awaited<ReturnType<typeof inspect>>;
export type StateHistory = {
  opened: string;
  close: RecordTx | null;
  states: RecordTx[];
  lookup: (key: string) => Promise<RecordTx>;
};

async function inspect(record: StateRecord) {
  const { tx_hash: id, block_hash: block, cbor } = record;
  if (typeof id !== "string" || !digest.test(id) || typeof block !== "string" || !digest.test(block) || typeof cbor !== "string" ||
      cbor.length > 65_536 || !/^(?:[0-9a-f]{2})+$/i.test(cbor)) {
    throw new Error("Expected a confirmed Preprod transaction.");
  }
  const raw = core.TxCBOR(cbor);
  const tx = core.Transaction.fromCbor(raw);
  const bytes = core.readTransactionItems(raw).top.items[0];
  if (!bytes || !tx.isValid() || core.blake2b.hash(core.HexBlob.fromBytes(bytes), 32).toString() !== id) {
    throw new Error("Invalid transaction body.");
  }
  const body = tx.body().toCore();
  if (body.networkId !== undefined && body.networkId !== 0) throw new Error("Unexpected network in Preprod receipt.");
  const signed = new Set(await signedKeyHashes(raw));
  const required = new Set<string>(body.requiredExtraSignatures ?? []);
  if (!signed.size || signed.size !== tx.witnessSet().vkeys()?.values().length || [...required].some(k => !signed.has(k))) {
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
  const redeemers = tx.witnessSet().redeemers()?.values() ?? [];
  const minting = redeemers.filter(r => r.tag() === core.RedeemerTag.Mint);
  const spending = redeemers.filter(r => r.tag() === core.RedeemerTag.Spend);
  const mint = () => {
    if (minting.length !== 1 || minting[0].index() !== 0n) throw new Error("Expected exactly one mint redeemer.");
    return parseDatum(minting[0].data().toCbor());
  };
  const spend = () => {
    const [redeemer] = spending;
    const inputs = [...body.inputs].sort((a, b) => a.txId.localeCompare(b.txId) || a.index - b.index);
    const previous = redeemer && inputs[Number(redeemer.index())];
    if (!redeemer || spending.length !== 1 || previous?.index !== 0) throw new Error("Invalid spend reference.");
    return { previous: previous.txId, data: parseDatum(redeemer.data().toCbor()) };
  };
  const payout = (index: number, address: string, amount: bigint) => {
    const out = body.outputs[index];
    if (!isAdaPayout(out, address) || out.value.coins !== amount) throw new Error("Unexpected payout.");
  };
  return {
    id, body, signed, required, start, end, outputs, spend, mint, payout,
    hasSpend: !!spending.length, hasMint: !!minting.length || !!body.mint?.size,
  };
}

/** Use the Settings output referenced at opening, even if the operator has
 * paused new projects or changed fees since then. */
export async function readMemberRules(
  protocol: { settings: SettingsRef }, reference: ReferenceScriptLocation | undefined,
  opening: RecordTx, history: StateHistory,
) {
  const refs = (opening.body.referenceInputs ?? []).filter(r =>
    !(reference && r.txId === reference.txHash && r.index === reference.outputIndex));
  if (refs.length > 8) throw new Error("Too many references to replay this opening.");
  for (const ref of refs) {
    const source = await history.lookup(ref.txId);
    const out = source.outputs[ref.index];
    if (!out?.output.plutusData || !holdsSettingsNft(out, protocol.settings)) continue;
    const rules = decodeSettings(out.output.plutusData, 0).state.rules;
    if (!rules.open) throw new Error("Settings did not allow opening.");
    return rules;
  }
  throw new Error("Cannot authenticate the opening Settings reference.");
}

export function verifyOpening(tx: RecordTx, policy: string, id: string, signer: string) {
  const [seed] = fields(tx.mint(), 1);
  const [seedHash, seedIndex] = fields(seed, 2);
  const txHash = bytes(seedHash);
  const outputIndex = nonNegativeInt(seedIndex);
  if (tx.start === undefined || tx.end === undefined || !tx.required.has(signer) || tx.hasSpend ||
      tx.body.mint?.size !== 1 || tx.body.mint.get(core.AssetId(policy + id)) !== 1n ||
      !digest.test(txHash) || campaignTokenName({ txHash, outputIndex }) !== id ||
      !tx.body.inputs.some(i => i.txId === txHash && i.index === outputIndex)) {
    throw new Error("Cannot authenticate opening mint, signer or seed.");
  }
  return { start: tx.start, end: tx.end };
}

export function verifyBurn(tx: RecordTx, unit: string, settleAction: bigint) {
  fields(tx.spend().data, 0, settleAction);
  fields(tx.mint(), 0, 1n);
  if (tx.body.mint?.size !== 1 || tx.body.mint.get(core.AssetId(unit)) !== -1n || tx.start === undefined) {
    throw new Error("Missing settlement time or token burn.");
  }
  return tx.start;
}

/** A burn and an unspent state cannot both be current. The burn still
 * needs its own verified replay before callers can report a payout. */
export class StateAlreadySettled extends Error {}

/** Locate a unique mint even when a burn has already been indexed. */
export async function mintHistory(
  read: Read, kind: "campaign" | "club" | "treasury" | "venture", policy: string, id: string,
) {
  if (typeof id !== "string" || !digest.test(id)) throw new Error(`Invalid ${kind} ID.`);
  const history = await read<{
    policy_id: string; asset_name: string; minting_txs: { tx_hash: string; quantity: string }[];
  }>(`/asset_history?_asset_policy=${policy}&_asset_name=${id}`);
  const matches = history.filter(h => h.policy_id === policy && h.asset_name === id);
  if (!matches.length) return null;
  const events = matches[0].minting_txs;
  const opened = events.find(e => e.quantity === "1")?.tx_hash;
  const settled = events.find(e => e.quantity === "-1")?.tx_hash;
  if (matches.length !== 1 || typeof opened !== "string" || !digest.test(opened) || opened === settled ||
      (settled !== undefined && (typeof settled !== "string" || !digest.test(settled))) ||
      events.length !== (settled ? 2 : 1)) throw new Error(`Inconsistent ${kind} mint history.`);
  async function lookup(key: string) {
    if (!digest.test(key)) throw new Error("Invalid transaction ID.");
    const rows = await read<StateRecord>("/tx_cbor", { _tx_hashes: [key] });
    const found = rows.filter(row => row.tx_hash === key);
    if (found.length !== 1) throw new Error(`Missing or ambiguous ${kind} transaction.`);
    return inspect(found[0]);
  }
  return { opened, settled, lookup };
}

export function verifyStateTransaction(tx: RecordTx, unit: string, closing = false, spent = new Set<string>()) {
  if (!tx.body.scriptIntegrityHash) throw new Error("Missing script data commitment.");
  const { inputs, referenceInputs, outputs } = tx.body;
  for (const input of inputs) {
    const ref = input.txId + "#" + input.index;
    if (spent.has(ref) || referenceInputs?.some(r => r.txId === input.txId && r.index === input.index)) {
      throw new Error("Repeated or conflicting spend reference.");
    }
    spent.add(ref);
  }
  const asset = core.AssetId(unit);
  if (outputs.some((out, i) => (i > 0 || closing) && out.value.assets?.has(asset))) {
    throw new Error("Unexpected state token in transaction outputs.");
  }
}

/** Only spend redeemers pointing to output zero link the history. Never infer
 * an ordering from the indexer's response, transaction timestamps or fees. */
export async function stateHistory(
  read: Read, kind: "club" | "treasury" | "venture", policy: string, id: string, activeTx?: string,
): Promise<StateHistory | null> {
  const history = await mintHistory(read, kind, policy, id);
  if (!history) return null;
  const { opened, settled, lookup } = history;
  const head = activeTx ?? settled;
  if (!head) return null;
  if (settled && activeTx) throw new StateAlreadySettled(`This ${kind} has already settled.`);
  let cursor = await lookup(head);
  const close = settled ? cursor : null;
  const unit = policy + id;
  const states: RecordTx[] = [];
  const spent = new Set<string>();
  let latestEnd = Infinity;
  for (let n = 0; ; n++) {
    // A parent must be confirmable before every descendant's exclusive end.
    latestEnd = Math.min(latestEnd, cursor.end ?? Infinity);
    if (cursor.start !== undefined && cursor.start >= latestEnd) {
      throw new Error("Transaction validity intervals contradict the spend order.");
    }
    verifyStateTransaction(cursor, unit, cursor === close, spent);
    if (cursor !== close) states.unshift(cursor);
    if (cursor.id === opened) break;
    if (n === MAX_SPENDS) throw new Error(`This ${kind} exceeds the replay limit of ${MAX_SPENDS} spends.`);
    if (cursor !== close && cursor.hasMint) throw new Error("Unexpected mint during a continuing transaction.");
    cursor = await lookup(cursor.spend().previous);
  }
  return { opened, close, states, lookup };
}
