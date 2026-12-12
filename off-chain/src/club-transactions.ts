import {
  type BuiltTx, type Data, guard, mConStr0, mConStr1, mConStr2, mint,
  referenceInput, serializeData, spend, TxBuilder, type TxPart,
} from "@meshsdk/core";
import { encodeCampaignDatum, nextMilestone } from "./campaign.js";
import {
  type Club, type ClubTerms, CLUB_RESERVE, buyFromClub, clubBalance, clubDatum,
  clubDecision, openClub, voteInClub,
} from "./club.js";
import { assertClubDeployment, type ClubProtocol, type LiveClub, parseLiveClub } from "./club-protocol.js";
import { encodeBool, parseAddress } from "./datum.js";
import { buildMemberPayments, memberSeed, windowFor } from "./member-transaction.js";
import { type LiveCampaign, campaignTokenName, parseLiveCampaign } from "./protocol.js";
import { chainTime } from "./settings.js";
import {
  type StateTxContext, closeMintRedeemer, createMintRedeemer, resolveScriptInput,
} from "./transactions.js";

export type ClubTxContext = StateTxContext & { protocol: ClubProtocol };
export type ClubOffer = Omit<ClubTerms, "campaignId" | "members" | "developer" | "offerHex" | "proposalHex">;
export type ClubAction =
  | { action: "buy" }
  | { action: "vote"; voter: string; approve: boolean }
  | { action: "settle" };

type Transfer = {
  role: "club" | "developer" | "reserve" | "grant" | "member";
  address: string;
  lovelace: bigint;
};

export type BuiltClubTx = {
  built: BuiltTx;
  cbor: string;
  txHash: string;
  summary: {
    action: "open" | ClubAction["action"];
    clubId: string;
    campaignId: string;
    nextClub: Club | null;
    fee: bigint;
    recipients: Transfer[];
    closed: boolean;
    validFrom: number;
    validUntil: number;
  };
};

async function finish(
  ctx: ClubTxContext, builder: TxBuilder, parts: TxPart[],
  window: ReturnType<typeof windowFor>, payouts: Transfer[],
  summary: Pick<BuiltClubTx["summary"], "action" | "clubId" | "campaignId" | "nextClub">,
): Promise<BuiltClubTx> {
  const { nextClub, clubId } = summary;
  const tx = await buildMemberPayments<Transfer>(ctx, builder, parts, window, nextClub && {
    id: clubId, datum: clubDatum(nextClub),
    payment: { role: "club", address: ctx.protocol.address, lovelace: clubBalance(nextClub) },
  }, payouts);
  return { ...tx, summary: { ...tx.summary, ...summary } };
}

export async function buildOpenClubTx(
  ctx: ClubTxContext & { source: LiveCampaign; terms: ClubOffer },
): Promise<BuiltClubTx> {
  assertClubDeployment(ctx.protocol, ctx.network, ctx.builder);
  const { protocol, source, terms } = ctx;
  const project = parseLiveCampaign(source.utxo, protocol.campaign);
  if (!project || project.id !== source.id || project.unit !== source.unit ||
      project.lovelace !== source.lovelace ||
      encodeCampaignDatum(project.campaign) !== encodeCampaignDatum(source.campaign)) {
    throw new Error("The supplied campaign differs from its original output.");
  }
  const next = nextMilestone(project.campaign);
  if (!next) throw new Error("No remaining project milestone.");
  const now = ctx.now ?? await chainTime(ctx.provider);
  const window = windowFor(ctx, now, undefined, Math.min(next.deadline, terms.salesClose - 1));
  const initial = openClub(project, terms, window.from, window.until);
  const builder = ctx.builder ?? new TxBuilder({ network: ctx.network, provider: ctx.provider });
  const developer = parseAddress(initial.terms.developer)!.payment.hash;
  const seed = await memberSeed(builder, ctx);
  const clubId = campaignTokenName(seed);
  const parts = [
    spend.pubKey({ utxo: seed }),
    referenceInput({ utxo: project.utxo }),
    mint.plutus({
      policyId: protocol.policyId, assets: { [clubId]: 1n },
      script: await resolveScriptInput(ctx), redeemer: { data: createMintRedeemer(seed) },
    }),
    guard.pubKey({ keyHash: developer }),
  ];
  return finish(ctx, builder, parts, window, [], {
    action: "open", campaignId: project.id, clubId, nextClub: initial,
  });
}

export async function buildClubTx(
  ctx: ClubTxContext & { live: LiveClub } & ClubAction,
): Promise<BuiltClubTx> {
  assertClubDeployment(ctx.protocol, ctx.network, ctx.builder);
  const live = parseLiveClub(ctx.live.utxo, ctx.protocol);
  if (!live || live.id !== ctx.live.id || live.unit !== ctx.live.unit ||
      live.lovelace !== ctx.live.lovelace ||
      serializeData(clubDatum(live.club)) !== serializeData(clubDatum(ctx.live.club))) {
    throw new Error("The supplied club differs from its original output.");
  }
  const { club } = live;
  const t = club.terms;
  const now = ctx.now ?? await chainTime(ctx.provider);
  const builder = ctx.builder ?? new TxBuilder({ network: ctx.network, provider: ctx.provider });
  const payouts: Transfer[] = [];
  const parts: TxPart[] = [];
  let nextClub: Club | null = null;
  let redeemer: Data;
  let window: ReturnType<typeof windowFor>;
  switch (ctx.action) {
    case "buy":
      nextClub = buyFromClub(club, now);
      window = windowFor(ctx, now, undefined, t.salesClose);
      redeemer = mConStr0([]);
      payouts.push({ role: "developer", address: t.developer, lovelace: t.price - t.perSale });
      break;
    case "vote": {
      const voter = ctx.voter.toLowerCase();
      nextClub = voteInClub(club, voter, ctx.approve, now);
      window = windowFor(ctx, now, t.salesClose, t.voteClose);
      redeemer = mConStr1([voter, encodeBool(ctx.approve)]);
      parts.push(guard.pubKey({ keyHash: voter }));
      break;
    }
    case "settle": {
      if (now < t.voteClose) throw new Error("The vote has not closed yet.");
      window = windowFor(ctx, now, t.voteClose);
      redeemer = mConStr2([]);
      const { grant, shares } = clubDecision(club);
      payouts.push({ role: "reserve", address: t.developer, lovelace: CLUB_RESERVE });
      if (grant > 0n) payouts.push({ role: "grant", address: t.beneficiary, lovelace: grant });
      for (const share of shares) {
        payouts.push({ role: "member", address: share.address, lovelace: share.amount });
      }
      break;
    }
  }
  const script = await resolveScriptInput(ctx);
  parts.push(spend.plutus({ utxo: live.utxo, script, redeemer: { data: redeemer } }));
  if (ctx.action === "settle") {
    parts.push(mint.plutus({
      policyId: ctx.protocol.policyId, assets: { [live.id]: -1n },
      script, redeemer: { data: closeMintRedeemer() },
    }));
  }
  return finish(ctx, builder, parts, window, payouts, {
    action: ctx.action, clubId: live.id, campaignId: t.campaignId, nextClub,
  });
}
