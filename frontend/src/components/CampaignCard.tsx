import type { Campaign, LiveCampaign } from "cardao-build-off-chain";

import { adaUnitForNetwork, formatAda, formatSpan, sanitizeOnChainText } from "../chain/format";
import { Scene } from "./tower/Scene";
import { campaignTower } from "./tower/towerModel";

export interface CampaignStageSummary {
  readonly kind: "funding" | "active" | "refund-due" | "completed";
  /** The deadline that ends the stage, or that ended the one before a refund. */
  readonly nextDeadlineMs: number | null;
}

function campaignStage({ terms, evidence }: Campaign, unitsLeft: number, nowMs: number): CampaignStageSummary {
  const next = unitsLeft > 0 ? terms.fundingDeadline : terms.milestones[evidence.length]?.deadline;
  if (next === undefined) return { kind: "completed", nextDeadlineMs: null };
  if (nowMs >= next) return { kind: "refund-due", nextDeadlineMs: next };
  return { kind: unitsLeft > 0 ? "funding" : "active", nextDeadlineMs: next };
}

/**
 * Pure browser-safe derivation of campaign stage, totals, and progress
 * matching `spec/campaign.md` without requiring eager MeshJS imports.
 */
export function computeCampaignOverview(campaign: Campaign, nowMs: number): {
  readonly unitsSold: number;
  readonly unitsLeft: number;
  readonly goal: number;
  readonly pricePerUnit: bigint;
  readonly fundedLovelace: bigint;
  readonly goalLovelace: bigint;
  readonly remainingRate: bigint;
  readonly milestonesPaid: number;
  readonly milestonesTotal: number;
  readonly stage: CampaignStageSummary;
} {
  const { terms, positions, evidence } = campaign;
  const unitsSold = positions.reduce((sum, p) => sum + p.units, 0);
  const unitsLeft = Math.max(0, terms.goal - unitsSold);
  const pricePerUnit = terms.milestones.reduce((sum, m) => sum + m.unitPrice, 0n);
  const fundedLovelace = BigInt(unitsSold) * pricePerUnit;
  const goalLovelace = BigInt(terms.goal) * pricePerUnit;
  const milestonesPaid = evidence.length;
  const milestonesTotal = terms.milestones.length;
  const remainingRate = terms.milestones
    .slice(milestonesPaid)
    .reduce((sum, m) => sum + m.unitPrice, 0n);

  return {
    unitsSold,
    unitsLeft,
    goal: terms.goal,
    pricePerUnit,
    fundedLovelace,
    goalLovelace,
    remainingRate,
    milestonesPaid,
    milestonesTotal,
    stage: campaignStage(campaign, unitsLeft, nowMs),
  };
}

export interface CampaignCardProps {
  readonly live: LiveCampaign;
  readonly network: string;
  readonly nowMs: number;
  readonly featured?: boolean;
}

/** A campaign as a picture, a name, and where its money stands. */
export function CampaignCard({ live, network, nowMs, featured = false }: CampaignCardProps) {
  const overview = computeCampaignOverview(live.campaign, nowMs);
  const { stage } = overview;
  const unit = adaUnitForNetwork(network);
  const amount = (lovelace: bigint) => formatAda(lovelace, { unit, maxDecimals: 2 });
  const spec = campaignTower(live.id, live.campaign, { due: stage.kind === "refund-due" });

  return (
    <article className="plot">
      <Scene className="plot__scene" spec={spec} />
      {featured ? <span className="plot__tag">Featured</span> : null}
      <h2 className="plot__title">
        <a className="plot__link" href={`#/campaign/${live.id}`}>
          <bdi>{sanitizeOnChainText(live.campaign.terms.title)}</bdi>
        </a>
      </h2>
      <p className="plot__facts">
        {stage.kind === "refund-due" ? (
          <>
            <span>
              <strong>{amount(BigInt(overview.unitsSold) * overview.remainingRate)}</strong> to give
              back
            </span>
            <span className="badge badge--warning">Refund due</span>
          </>
        ) : stage.kind === "funding" ? (
          <>
            <span>
              <strong>{amount(overview.fundedLovelace)}</strong> of {amount(overview.goalLovelace)}
            </span>
            <span>{formatSpan((stage.nextDeadlineMs ?? nowMs) - nowMs)} left</span>
          </>
        ) : (
          <>
            <span>
              <strong>{amount(overview.fundedLovelace)}</strong> raised
            </span>
            <span>
              {overview.milestonesPaid} of {overview.milestonesTotal} paid
            </span>
          </>
        )}
      </p>
    </article>
  );
}
