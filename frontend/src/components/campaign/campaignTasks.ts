import type { LiveCampaign } from "cardao-build-off-chain";

import { formatAda } from "../../chain/format";
import { computeCampaignOverview } from "../CampaignCard";
import type { CampaignInvolvement } from "./campaignRoles";

export interface CampaignTask {
  readonly campaignId: string;
  readonly title: string;
  /** The money can move now, or the deadline to move it has started. */
  readonly urgent: boolean;
  readonly refundAvailable?: boolean;
  readonly deadlineMs: number | null;
}

/**
 * The next thing that the wallet can do in a campaign, or null.
 * Rules come from spec/campaign.md: who may act in each stage, and until when.
 */
export function campaignTask(
  live: LiveCampaign,
  involvement: CampaignInvolvement,
  nowMs: number,
  unit: "ADA" | "tADA",
): CampaignTask | null {
  const { roles, refundableLovelace } = involvement;
  const { stage, unitsLeft, milestonesPaid } = computeCampaignOverview(live.campaign, nowMs);
  const runs = roles.includes("sponsor") || roles.includes("developer");
  const task = (title: string, urgent: boolean): CampaignTask => ({
    campaignId: live.id,
    title,
    urgent,
    deadlineMs: stage.nextDeadlineMs,
  });

  if (stage.kind === "refund-due") {
    if (roles.includes("contributor")) {
      return { ...task(`Get your ${formatAda(refundableLovelace, { unit })} back`, true), refundAvailable: true };
    }
    if (roles.includes("sponsor")) {
      return { ...task(`Get your ${formatAda(live.campaign.terms.reserve, { unit })} reserve back`, true), refundAvailable: true };
    }
    return null;
  }
  if (stage.kind === "active") {
    const number = milestonesPaid + 1;
    if (runs) return task(`Get milestone ${number} paid`, true);
    if (roles.includes("approver")) return task(`Check milestone ${number}`, true);
    return null;
  }
  if (stage.kind === "funding" && runs) {
    const units = unitsLeft === 1 ? "1 unit" : `${unitsLeft.toLocaleString("en-US")} units`;
    return task(`Find backers for ${units}`, false);
  }
  return null;
}

/** Money that can move now comes first, then the closest deadline. */
export function sortTasks(tasks: readonly CampaignTask[]): readonly CampaignTask[] {
  return [...tasks].sort(
    (a, b) =>
      Number(b.urgent) - Number(a.urgent) ||
      (a.deadlineMs ?? Infinity) - (b.deadlineMs ?? Infinity),
  );
}
