import {
  type BuiltTx, type Data, guard, mConStr0, mConStr1, mConStr2, mint,
  networkConfig, output, referenceInput, serializeData, slotAt, spend, timeAt,
  TxBuilder, type TxPart, validity,
} from "@meshsdk/core";
import { encodeCampaignDatum, nextMilestone } from "./campaign.js";
import {
  type Club, type ClubTerms, CLUB_RESERVE, buyFromClub, clubBalance, clubDatum,
  clubDecision, openClub, voteInClub,
} from "./club.js";
import { assertClubDeployment, type ClubProtocol, type LiveClub, parseLiveClub } from "./club-protocol.js";
import { encodeBool, parseAddress } from "./datum.js";
import { type LiveCampaign, campaignTokenName, parseLiveCampaign } from "./protocol.js";
import { chainTime } from "./settings.js";
import {
  type StateTxContext, closeMintRedeemer, createMintRedeemer, defaultTxTtlMs,
  resolveScriptInput, roundValidityInward,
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

function windowFor(ctx: ClubTxContext, now: number, earliest?: number, deadline?: number) {
  const config = networkConfig(ctx.network);
  const start = timeAt(config, slotAt(config, now, "down"));
  const bounds = roundValidityInward({
    from: Math.max(start, earliest ?? start),
    until: Math.min(now + defaultTxTtlMs(ctx.network), deadline ?? Infinity),
  }, ctx.network);
  if (bounds.from! > now || bounds.until! <= now) {
    throw new Error("This club action is not available at the current chain tip.");
  }
  return { from: bounds.from!, until: bounds.until!, part: validity({
    invalidBefore: bounds.invalidBefore!, invalidHereafter: bounds.invalidHereafter!,
  }) };
}

function stateOutput(protocol: ClubProtocol, id: string, club: Club) {
  return output({
    address: protocol.address,
    value: { lovelace: clubBalance(club), [protocol.policyId + id]: 1n },
    datum: { type: "inline", data: clubDatum(club) },
  });
}

async function finish(
  ctx: ClubTxContext, builder: TxBuilder, parts: TxPart[],
  window: ReturnType<typeof windowFor>, payouts: Transfer[],
  summary: Pick<BuiltClubTx["summary"], "action" | "clubId" | "campaignId" | "nextClub">,
): Promise<BuiltClubTx> {
  const { nextClub, clubId } = summary;
  const recipients: Transfer[] = [];
  if (nextClub) {
    parts.push(stateOutput(ctx.protocol, clubId, nextClub));
    recipients.push({ role: "club", address: ctx.protocol.address, lovelace: clubBalance(nextClub) });
  }
  for (const p of payouts) {
    parts.push(output({ address: p.address, value: { lovelace: p.lovelace } }));
    recipients.push(p);
  }
  const built = await builder.build([...parts, window.part], { payer: ctx.payer });
  for (const [i, expected] of recipients.entries()) {
    const actual = built.outputs[i];
    if (actual?.address !== expected.address || actual.value.lovelace !== expected.lovelace) {
      throw new Error("The built transaction does not match the club's required payments.");
    }
  }
  return {
    built, txHash: built.txHash, cbor: built.tx,
    summary: {
      ...summary, recipients, fee: built.fee, closed: !nextClub,
      validFrom: window.from, validUntil: window.until,
    },
  };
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
  const payer = await builder.readPayer(ctx.payer);
  const candidates = payer.utxos.filter(u => !u.script && parseAddress(u.address)?.payment.kind === "key");
  // Prefer a large input so the wallet can keep a smaller one as collateral.
  const chosen = candidates.sort((a, b) => a.value.lovelace > b.value.lovelace ? -1 :
    a.value.lovelace < b.value.lovelace ? 1 : 0)[0];
  if (!chosen) throw new Error("A funded wallet is required to open a club.");
  const seed = { txHash: chosen.txHash, outputIndex: chosen.outputIndex };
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
