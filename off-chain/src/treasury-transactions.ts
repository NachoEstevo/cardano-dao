import {
  type BuiltTx, type Data, guard, mConStr, mint, referenceInput, serializeData, spend,
  TxBuilder, type TxPart, type UTxO,
} from "@meshsdk/core";
import { encodeAddressData, encodeBool, utf8ToHex } from "./datum.js";
import { buildMemberPayments, memberSeed, windowFor } from "./member-transaction.js";
import { campaignTokenName } from "./protocol.js";
import { chainTime, decodeSettings, findSettingsUtxo, holdsSettingsNft } from "./settings.js";
import {
  closeMintRedeemer, createMintRedeemer, resolveScriptInput, type StateTxContext,
} from "./transactions.js";
import {
  buyFromTreasury, type InvoiceRequest, joinTreasury, openTreasury, proposeInvoice,
  resolveInvoice, type Treasury, treasuryBalance, treasuryDatum, treasuryFunded,
  treasuryPayouts, type TreasuryTerms, voteOnInvoice,
} from "./treasury.js";
import {
  assertTreasuryDeployment, type LiveTreasury, parseLiveTreasury, type TreasuryProtocol,
} from "./treasury-protocol.js";

export type TreasuryTxContext = StateTxContext & { protocol: TreasuryProtocol };
export type TreasuryAction =
  | { action: "join"; member: string }
  | { action: "buy" }
  | { action: "propose"; invoice: InvoiceRequest }
  | { action: "vote"; voter: string; approve: boolean }
  | { action: "resolve" }
  | { action: "settle" };

type Transfer = {
  role: "treasury" | "invoice" | "member" | "reserve";
  address: string;
  lovelace: bigint;
};

export type BuiltTreasuryTx = {
  built: BuiltTx;
  txHash: string;
  cbor: string;
  summary: {
    action: "open" | TreasuryAction["action"];
    treasuryId: string;
    nextTreasury: Treasury | null;
    fee: bigint;
    recipients: Transfer[];
    closed: boolean;
    validFrom: number;
    validUntil: number;
  };
};

async function finish(
  ctx: TreasuryTxContext, builder: TxBuilder, parts: TxPart[],
  window: ReturnType<typeof windowFor>, payouts: Transfer[],
  action: BuiltTreasuryTx["summary"]["action"], treasuryId: string, nextTreasury: Treasury | null,
): Promise<BuiltTreasuryTx> {
  const tx = await buildMemberPayments<Transfer>(ctx, builder, parts, window, nextTreasury && {
    id: treasuryId, datum: treasuryDatum(nextTreasury),
    payment: { role: "treasury", address: ctx.protocol.address, lovelace: treasuryBalance(nextTreasury) },
  }, payouts);
  return { ...tx, summary: { ...tx.summary, action, treasuryId, nextTreasury } };
}

/** Settings admits new groups only. A closed or unavailable Settings instance
 * must never block an existing treasury's settlement. */
export async function buildOpenTreasuryTx(
  ctx: TreasuryTxContext & { terms: TreasuryTerms; settingsUtxo?: UTxO },
): Promise<BuiltTreasuryTx> {
  assertTreasuryDeployment(ctx.protocol, ctx.network, ctx.builder);
  const { settings, policyId } = ctx.protocol;
  const source = ctx.settingsUtxo ?? await findSettingsUtxo(ctx.provider, settings);
  if (!source?.output.plutusData || !holdsSettingsNft(source, settings)) {
    throw new Error("A confirmed Settings output is required to open a treasury.");
  }
  if (!decodeSettings(source.output.plutusData, 0).state.rules.open) {
    throw new Error("New treasuries are paused. Existing groups can still settle.");
  }
  const now = ctx.now ?? await chainTime(ctx.provider);
  const window = windowFor(ctx, now, undefined, ctx.terms.fundingDeadline - 1);
  const initial = openTreasury(ctx.terms, window.from, window.until);
  const builder = ctx.builder ?? new TxBuilder({ network: ctx.network, provider: ctx.provider });
  const seed = await memberSeed(builder, ctx);
  const id = campaignTokenName(seed);
  return finish(ctx, builder, [
    spend.pubKey({ utxo: seed }),
    referenceInput({ utxo: source }),
    mint.plutus({
      policyId, assets: { [id]: 1n }, script: await resolveScriptInput(ctx),
      redeemer: { data: createMintRedeemer(seed) },
    }),
    guard.pubKey({ keyHash: initial.joined[0] }),
  ], window, [], "open", id, initial);
}

/** All transaction data is derived from the current token-bearing output. */
export async function buildTreasuryTx(
  ctx: TreasuryTxContext & { live: LiveTreasury } & TreasuryAction,
): Promise<BuiltTreasuryTx> {
  assertTreasuryDeployment(ctx.protocol, ctx.network, ctx.builder);
  const live = parseLiveTreasury(ctx.live.utxo, ctx.protocol);
  if (!live || live.id !== ctx.live.id || live.unit !== ctx.live.unit ||
      live.lovelace !== ctx.live.lovelace ||
      serializeData(treasuryDatum(live.treasury)) !== serializeData(treasuryDatum(ctx.live.treasury))) {
    throw new Error("The supplied treasury differs from its original output.");
  }
  const { treasury: t } = live;
  const { fundingDeadline, closesAt, voteWindow } = t.terms;
  const now = ctx.now ?? await chainTime(ctx.provider);
  const builder = ctx.builder ?? new TxBuilder({ network: ctx.network, provider: ctx.provider });
  const parts: TxPart[] = [];
  const payouts: Transfer[] = [];
  let next: Treasury | null = null;
  let redeemer: Data;
  let window: ReturnType<typeof windowFor>;
  switch (ctx.action) {
    case "join":
      window = windowFor(ctx, now, undefined, fundingDeadline);
      next = joinTreasury(t, ctx.member, window.until);
      parts.push(guard.pubKey({ keyHash: next.joined[0] }));
      redeemer = mConStr(0, [next.joined[0]]);
      break;
    case "buy":
      window = windowFor(ctx, now, undefined, closesAt);
      next = buyFromTreasury(t, window.until);
      redeemer = mConStr(1, []);
      break;
    case "propose": {
      // The vote deadline is fixed using the slot-rounded end of this interval.
      window = windowFor(ctx, now, undefined, closesAt - voteWindow, 120_000);
      next = proposeInvoice(t, ctx.invoice, window.from, window.until);
      const i = next.pending!;
      parts.push(guard.pubKey({ keyHash: i.proposer }));
      redeemer = mConStr(2, [
        i.proposer, encodeAddressData(i.recipient), i.titleHex ?? utf8ToHex(i.title),
        i.evidenceHex ?? utf8ToHex(i.evidence), i.amount,
      ]);
      break;
    }
    case "vote": {
      window = windowFor(ctx, now, undefined, t.pending?.voteClose);
      next = voteOnInvoice(t, ctx.voter, ctx.approve, window.until);
      const { voter, approve } = next.pending!.ballots[0];
      parts.push(guard.pubKey({ keyHash: voter }));
      redeemer = mConStr(3, [voter, encodeBool(approve)]);
      break;
    }
    case "resolve":
      window = windowFor(ctx, now, t.pending?.voteClose);
      next = resolveInvoice(t, window.from);
      if (next.spent !== t.spent) {
        payouts.push({ role: "invoice", address: t.pending!.recipient, lovelace: next.spent - t.spent });
      }
      redeemer = mConStr(4, []);
      break;
    case "settle":
      window = windowFor(ctx, now, treasuryFunded(t) ? closesAt : fundingDeadline);
      payouts.push(...treasuryPayouts(t, window.from));
      redeemer = mConStr(5, []);
      break;
  }
  const script = await resolveScriptInput(ctx);
  parts.push(spend.plutus({ utxo: live.utxo, script, redeemer: { data: redeemer } }));
  if (ctx.action === "settle") {
    parts.push(mint.plutus({
      policyId: ctx.protocol.policyId, assets: { [live.id]: -1n },
      script, redeemer: { data: closeMintRedeemer() },
    }));
  }
  return finish(ctx, builder, parts, window, payouts, ctx.action, live.id, next);
}
