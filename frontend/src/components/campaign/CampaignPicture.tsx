import type { ReactNode } from "react";

import { formatAdaShort, formatSpan, formatUtcDay } from "../../chain/format";
import { Icon } from "../../ui";
import { Scene } from "../tower/Scene";
import { tierPositions, towerSpan } from "../tower/Tower";
import type { TowerSpec } from "../tower/towerModel";
import type { MilestoneRowView } from "./campaignViewModel";

export interface FloorLabel extends Pick<MilestoneRowView, "number" | "grossLovelace"> {
  readonly deadlineMs: number | null;
  readonly status: MilestoneRowView["status"] | "refunded";
}

export interface CampaignPictureProps {
  readonly spec: TowerSpec;
  /** Written next to the floors that each one pays for. */
  readonly milestones?: readonly FloorLabel[];
  /** Draws the plan of a campaign that does not exist yet, as tall as this amount. */
  readonly planFor?: bigint;
  readonly unit?: "ADA" | "tADA";
  readonly nowMs?: number;
  /** Buttons over the picture. */
  readonly children?: ReactNode;
}

function floorNote({ status, deadlineMs }: FloorLabel, closed: boolean, nowMs: number): string {
  if (status === "paid") return "Paid";
  if (status === "refunded") return "Refunded";
  if (status === "overdue") return "Missed";
  if (closed) return "Not paid";
  if (deadlineMs === null) return "";
  return status === "next" ? `${formatSpan(deadlineMs - nowMs)} left` : `By ${formatUtcDay(deadlineMs, nowMs)}`;
}

/** The building of a campaign, with its milestones written next to the floors. */
export function CampaignPicture({
  spec,
  milestones = [],
  planFor,
  unit = "tADA",
  nowMs = 0,
  children,
}: CampaignPictureProps) {
  const heights = tierPositions(spec);
  const { top, bottom } = towerSpan(spec);
  return (
    <div className="campaign__picture">
      <Scene
        className={planFor === undefined ? "campaign__scene" : "campaign__scene scene--blueprint"}
        spec={spec}
        sunOnLeft
      >
        {/* The page says the same in words to assistive technology. */}
        <div className="floors" aria-hidden="true">
          {planFor === undefined ? null : (
            <p className="floors__goal" style={{ top: `${top}%`, bottom: `${100 - bottom}%` }}>
              <strong>{formatAdaShort(planFor, unit)}</strong>
            </p>
          )}
          {milestones.map((milestone, index) => (
            <p key={milestone.number} className="floors__label" style={{ top: `${heights[index] ?? 0}%` }}>
              <strong>
                {milestone.status === "paid" ? <Icon icon="check" size={16} strokeWidth={4} /> : null}
                {formatAdaShort(milestone.grossLovelace, unit)}
              </strong>
              <span>{floorNote(milestone, spec.due === true, nowMs)}</span>
            </p>
          ))}
        </div>
        {children}
      </Scene>
    </div>
  );
}
