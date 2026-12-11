import type { Campaign, LiveCampaign } from "cardao-build-off-chain";

import {
  adaUnitForNetwork,
  formatAda,
  formatFeePercent,
  formatRelativeDeadline,
  formatUtcDateTime,
  sanitizeOnChainText,
  shortenHash,
} from "../chain/format";
import { Badge, Progress, type BadgeTone } from "../ui";

export type CampaignStageSummary = {
  readonly kind: "funding" | "active" | "refund-due" | "completed";
  readonly label: "Funding" | "Active" | "Refund due" | "Completed";
  readonly tone: BadgeTone;
  readonly nextDeadlineMs: number | null;
  readonly deadlineLabel: string;
};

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

  let stage: CampaignStageSummary;
  if (unitsLeft > 0) {
    if (nowMs < terms.fundingDeadline) {
      stage = {
        kind: "funding",
        label: "Funding",
        tone: "info",
        nextDeadlineMs: terms.fundingDeadline,
        deadlineLabel: "Funding closes",
      };
    } else {
      stage = {
        kind: "refund-due",
        label: "Refund due",
        tone: "warning",
        nextDeadlineMs: terms.fundingDeadline,
        deadlineLabel: "Funding expired",
      };
    }
  } else {
    const nextMs = terms.milestones[milestonesPaid];
    if (!nextMs) {
      stage = {
        kind: "completed",
        label: "Completed",
        tone: "success",
        nextDeadlineMs: null,
        deadlineLabel: "All milestones paid",
      };
    } else if (nowMs < nextMs.deadline) {
      stage = {
        kind: "active",
        label: "Active",
        tone: "success",
        nextDeadlineMs: nextMs.deadline,
        deadlineLabel: `Milestone ${milestonesPaid + 1} due`,
      };
    } else {
      stage = {
        kind: "refund-due",
        label: "Refund due",
        tone: "warning",
        nextDeadlineMs: nextMs.deadline,
        deadlineLabel: `Milestone ${milestonesPaid + 1} expired`,
      };
    }
  }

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
    stage,
  };
}

export interface CampaignCardProps {
  readonly live: LiveCampaign;
  readonly network: string;
  readonly nowMs: number;
  readonly featured?: boolean;
}

export function CampaignCard({ live, network, nowMs, featured = false }: CampaignCardProps) {
  const overview = computeCampaignOverview(live.campaign, nowMs);
  const unit = adaUnitForNetwork(network);
  const pct = overview.goal > 0 ? Math.round((overview.unitsSold / overview.goal) * 100) : 0;
  const safeTitle = sanitizeOnChainText(live.campaign.terms.title);
  const safeBrief = sanitizeOnChainText(live.campaign.terms.brief);

  return (
    <article className="card campaign-card">
      <header className="card__header">
        <div className="card__heading">
          <h2 className="card__title">
            <a href={`#/campaign/${live.id}`} className="campaign-card__link">
              <bdi>{safeTitle}</bdi>
            </a>
          </h2>
          <p className="card__subtitle mono" title={live.id}>
            ID {shortenHash(live.id, 10, 8)}
          </p>
        </div>
        <div className="row-actions">
          <Badge tone={featured ? "info" : "neutral"}>
            {featured ? "Featured" : "Community"}
          </Badge>
          <Badge tone={overview.stage.tone}>{overview.stage.label}</Badge>
        </div>
      </header>

      <p className="campaign-card__brief">
        <bdi>{safeBrief}</bdi>
      </p>

      <Progress
        label={`Funding progress (${pct}%)`}
        valueText={`${overview.unitsSold.toLocaleString("en-US")} / ${overview.goal.toLocaleString("en-US")} units`}
        value={overview.unitsSold}
        max={overview.goal}
      />

      <dl className="campaign-card__metrics">
        <div>
          <dt>Funded</dt>
          <dd className="tabular">
            {formatAda(overview.fundedLovelace, { unit, maxDecimals: 2 })} /{" "}
            {formatAda(overview.goalLovelace, { unit, maxDecimals: 2 })}
          </dd>
        </div>
        <div>
          <dt>Milestones</dt>
          <dd className="tabular">
            {overview.milestonesPaid} / {overview.milestonesTotal} paid
          </dd>
        </div>
        <div>
          <dt>Approvers</dt>
          <dd className="tabular">
            {live.campaign.terms.quorum} of {live.campaign.terms.approvers.length} quorum (
            {formatFeePercent(live.campaign.terms.fee)} fee)
          </dd>
        </div>
        <div>
          <dt>{overview.stage.deadlineLabel}</dt>
          <dd className="tabular">
            {overview.stage.nextDeadlineMs !== null ? (
              <>
                {formatUtcDateTime(overview.stage.nextDeadlineMs)}{" "}
                <span className="text-muted">
                  ({formatRelativeDeadline(overview.stage.nextDeadlineMs, nowMs)})
                </span>
              </>
            ) : (
              "Completed"
            )}
          </dd>
        </div>
      </dl>

      <footer className="card__footer">
        <a
          className="btn btn--secondary btn--sm"
          href={`#/campaign/${live.id}`}
          aria-label={`Open campaign: ${safeTitle}`}
        >
          Open campaign
        </a>
        <span className="text-muted tabular">
          {live.campaign.positions.length}{" "}
          {live.campaign.positions.length === 1 ? "contributor" : "contributors"}
        </span>
      </footer>
    </article>
  );
}
