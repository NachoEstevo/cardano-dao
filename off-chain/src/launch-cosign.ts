import { core, serializeData, type UTxO } from "@meshsdk/core";
import { decodeCampaignDatum, encodeCampaignDatum, validateTerms } from "./campaign.js";
import {
  check, finishReview, fundingSources, inlineDatum, matchesValue, result, type ReviewContext, strictRequest,
} from "./cosign-strict.js";
import { getDeployment } from "./deployments.js";
import { launchKeys } from "./launch.js";
import { campaignTokenName, type CampaignProtocol } from "./protocol.js";
import { decodeSettings, holdsSettingsNft } from "./settings.js";
import { createMintRedeemer, defaultCosignTtlMs, exactMinimumCampaignReserve } from "./transactions.js";

/** A launch spends only sponsor inputs. Its sole instruction mints one campaign from a spent seed. */
export function inspectLaunchTxStrict(cbor: string, ctx: ReviewContext, protocol: CampaignProtocol, settings: UTxO) {
  return result(async () => {
    const tx = strictRequest(cbor, ctx);
    const { inputs, mint, redeemers, validFrom, validUntil, requiredSigners } = tx;
    check(validFrom !== null && validUntil - validFrom <= defaultCosignTtlMs(ctx.network),
      "The launch must start and expire within the signing window.");
    const [create] = redeemers.values();
    check(redeemers.size() === 1 && create.tag() === core.RedeemerTag.Mint && create.index() === 0n,
      "The launch must contain only the campaign mint instruction.");
    const seed = inputs.find(input => serializeData(createMintRedeemer(input)) === create.data().toCbor());
    check(seed, "The launch must spend its campaign seed.");
    const unit = protocol.policyId + campaignTokenName(seed);
    check(mint?.length === 1 && mint[0].unit === unit && mint[0].quantity === "1",
      "The launch must mint only the campaign token named by its seed.");

    const [first, ...change] = tx.outputs;
    const datum = inlineDatum(first?.datum);
    check(first && datum && first.address === core.toAddress(protocol.address).toBytes(),
      "Output zero must hold the new campaign at the verified address with inline terms.");
    const campaign = decodeCampaignDatum(datum, protocol.networkId);
    const { terms, positions, evidence } = campaign;
    check(!positions.length && !evidence.length && encodeCampaignDatum(campaign) === datum,
      "A new campaign must have canonical terms and no contributions or paid milestones.");
    check(matchesValue(first.assets, terms.reserve, unit), "The campaign must hold only its exact reserve and token.");
    check(holdsSettingsNft(settings, protocol.settings) && settings.output.plutusData, "The current Settings could not be authenticated.");
    const { state: { rules } } = decodeSettings(settings.output.plutusData, protocol.networkId);
    check(!validateTerms(terms, rules, { start: validFrom, end: validUntil }).length,
      "The campaign terms are not valid under current Settings.");
    check(terms.reserve >= exactMinimumCampaignReserve(terms, BigInt(ctx.params.coinsPerUtxoSize)),
      "The campaign reserve is too small for future payments.");

    const pair = launchKeys(terms, "developer");
    const keys = requiredSigners.length === pair.length ? pair : launchKeys(terms, "team");
    check(keys.length >= 2 && requiredSigners.length === keys.length && keys.every(key => requiredSigners.includes(key)),
      "A joint launch requires the sponsor and developer, optionally with every approver.");
    const payer = { changeAddress: terms.sponsor, paymentKeys: [pair[0]] };
    const context = { ...ctx, payer, unit };
    const published = tx.network.name === "preprod" ? getDeployment("preprod")?.referenceScript : undefined;
    const sources = await fundingSources(context, tx, { settings, published, reserve: terms.reserve });
    const review = await finishReview(context, tx, sources, change);
    return { ...review, action: "create" as const, terms, launchKeys: keys, validFrom };
  });
}

export type StrictLaunchReview = Extract<Awaited<ReturnType<typeof inspectLaunchTxStrict>>, { ok: true }>;
