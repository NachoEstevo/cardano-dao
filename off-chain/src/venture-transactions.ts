import {
  type BuiltTx, type Data, guard, mConStr, mint, referenceInput, spend,
  TxBuilder, type TxPart, type UTxO,
} from "@meshsdk/core";
import { encodeBool, parseAddress, requireHash28 } from "./datum.js";
import { buildMemberPayments, memberSeed, windowFor } from "./member-transaction.js";
import { campaignTokenName } from "./protocol.js";
import { chainTime, decodeSettings, findSettingsUtxo, holdsSettingsNft } from "./settings.js";
import {
  closeMintRedeemer, contributeRedeemer, createMintRedeemer, payRedeemer,
  resolveScriptInput, type StateTxContext,
} from "./transactions.js";
import {
  backVenture, buyFromVenture, deliverVenture, encodeVentureDatum, openVenture,
  resolveVenture, validateVentureInterval, type Venture, ventureBalance, ventureDatum, type VenturePayout,
  venturePayouts, ventureResolutionDeadline, type VentureTerms, voteOnVenture,
} from "./venture.js";
import {
  assertVentureDeployment, type LiveVenture, parseLiveVenture, type VentureProtocol,
} from "./venture-protocol.js";

export type VentureTxContext = StateTxContext & { protocol: VentureProtocol };
export type VentureAction =
  | { action: "back"; refundTo: string; units: number }
  | { action: "deliver"; evidence: string }
  | { action: "vote"; voter: string; approve: boolean }
  | { action: "resolve" }
  | { action: "buy"; buyer: string }
  | { action: "settle" };

type Transfer = VenturePayout | { role: "venture"; address: string; lovelace: bigint };

export type BuiltVentureTx = {
  built: BuiltTx;
  txHash: string;
  cbor: string;
  summary: {
    action: "open" | VentureAction["action"];
    ventureId: string;
    nextVenture: Venture | null;
    /** The service belongs to this key even if another wallet supplies the inputs. */
    purchase?: { buyer: string; price: bigint };
    fee: bigint;
    recipients: Transfer[];
    closed: boolean;
    validFrom: number;
    validUntil: number;
  };
};

async function finish(
  ctx: VentureTxContext, builder: TxBuilder, parts: TxPart[],
  window: ReturnType<typeof windowFor>, payouts: VenturePayout[],
  action: BuiltVentureTx["summary"]["action"], ventureId: string, nextVenture: Venture | null,
  purchase?: BuiltVentureTx["summary"]["purchase"],
): Promise<BuiltVentureTx> {
  const tx = await buildMemberPayments<Transfer>(ctx, builder, parts, window, nextVenture && {
    id: ventureId, datum: ventureDatum(nextVenture),
    payment: { role: "venture", address: ctx.protocol.address, lovelace: ventureBalance(nextVenture) },
  }, payouts);
  return { ...tx, summary: { ...tx.summary, action, ventureId, nextVenture, ...(purchase && { purchase }) } };
}

/** Only opening reads Settings. Later payments follow the original signed terms. */
export async function buildOpenVentureTx(
  ctx: VentureTxContext & { terms: VentureTerms; settingsUtxo?: UTxO },
): Promise<BuiltVentureTx> {
  assertVentureDeployment(ctx.protocol, ctx.network, ctx.builder);
  const { settings, policyId } = ctx.protocol;
  const source = ctx.settingsUtxo ?? await findSettingsUtxo(ctx.provider, settings);
  if (!source?.output.plutusData || !holdsSettingsNft(source, settings)) {
    throw new Error("A confirmed Settings output is required to open a project.");
  }
  const { rules } = decodeSettings(source.output.plutusData, 0).state;
  const now = ctx.now ?? await chainTime(ctx.provider);
  const window = windowFor(ctx, now, undefined, ctx.terms.fundingDeadline - 1);
  const initial = openVenture(ctx.terms, rules, window.from, window.until);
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
    guard.pubKey({ keyHash: parseAddress(initial.terms.developer)!.payment.hash }),
  ], window, [], "open", id, initial);
}

/** Derive the new state, signers and ordered payouts from the token-bearing output. */
export async function buildVentureTx(
  ctx: VentureTxContext & { live: LiveVenture } & VentureAction,
): Promise<BuiltVentureTx> {
  assertVentureDeployment(ctx.protocol, ctx.network, ctx.builder);
  const live = parseLiveVenture(ctx.live.utxo, ctx.protocol);
  if (!live || live.id !== ctx.live.id || live.unit !== ctx.live.unit ||
      live.lovelace !== ctx.live.lovelace ||
      encodeVentureDatum(live.venture) !== encodeVentureDatum(ctx.live.venture)) {
    throw new Error("The supplied project differs from its original output.");
  }
  const { venture } = live;
  const { terms } = venture;
  const now = ctx.now ?? await chainTime(ctx.provider);
  const builder = ctx.builder ?? new TxBuilder({ network: ctx.network, provider: ctx.provider });
  const parts: TxPart[] = [];
  let next: Venture | null;
  let payouts: VenturePayout[] = [];
  let purchase: BuiltVentureTx["summary"]["purchase"];
  let redeemer: Data;
  let window: ReturnType<typeof windowFor>;
  switch (ctx.action) {
    case "back":
      window = windowFor(ctx, now, undefined, terms.fundingDeadline);
      next = backVenture(venture, ctx.refundTo, ctx.units, window.until);
      parts.push(guard.pubKey({ keyHash: parseAddress(ctx.refundTo)!.payment.hash }));
      redeemer = contributeRedeemer(ctx.refundTo, ctx.units);
      break;
    case "deliver":
      window = windowFor(ctx, now, undefined, terms.deliveryDeadline);
      next = deliverVenture(venture, ctx.evidence, window.until);
      parts.push(guard.pubKey({ keyHash: parseAddress(terms.developer)!.payment.hash }));
      redeemer = payRedeemer(ctx.evidence);
      break;
    case "vote": {
      window = windowFor(ctx, now, undefined, terms.voteClose);
      next = voteOnVenture(venture, ctx.voter, ctx.approve, window.until);
      const { voter, approve } = next.ballots[0];
      parts.push(guard.pubKey({ keyHash: voter }));
      redeemer = mConStr(2, [voter, encodeBool(approve)]);
      break;
    }
    case "resolve":
      // Sales close at until + saleWindow. Keep the upper slot close to the tip.
      window = windowFor(ctx, now, ventureResolutionDeadline(venture), undefined, 180_000);
      ({ next, payouts } = resolveVenture(venture, window.from, window.until));
      redeemer = mConStr(3, []);
      break;
    case "buy": {
      const buyer = requireHash28(ctx.buyer, "buyer payment key");
      window = windowFor(ctx, now, undefined, venture.salesClose ?? undefined);
      ({ next, payouts } = buyFromVenture(venture, window.until));
      parts.push(guard.pubKey({ keyHash: buyer }));
      purchase = { buyer, price: terms.price };
      redeemer = mConStr(4, [buyer]);
      break;
    }
    case "settle":
      window = windowFor(ctx, now, venture.salesClose ?? undefined);
      next = null;
      payouts = venturePayouts(venture, window.from);
      redeemer = mConStr(5, []);
      break;
  }
  validateVentureInterval(window.from, window.until);
  const script = await resolveScriptInput(ctx);
  parts.push(spend.plutus({ utxo: live.utxo, script, redeemer: { data: redeemer } }));
  if (next === null) {
    parts.push(mint.plutus({
      policyId: ctx.protocol.policyId, assets: { [live.id]: -1n },
      script, redeemer: { data: closeMintRedeemer() },
    }));
  }
  return finish(ctx, builder, parts, window, payouts, ctx.action, live.id, next, purchase);
}
