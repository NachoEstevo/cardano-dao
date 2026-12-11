import type { CSSProperties } from "react";
import type { LiveCampaign } from "cardao-build-off-chain";

import {
  formatAda,
  formatFeePercent,
  formatUtcDateTime,
  sanitizeOnChainText,
  shortenAddress,
  shortenHash,
} from "../../chain/format";
import { CopyButton, Icon } from "../../ui";
import { Avatar } from "../Avatar";
import { computeCampaignOverview } from "../CampaignCard";
import { buildTower, type TowerSpec } from "../tower/towerModel";
import type { WalletIdentity } from "./campaignRoles";
import {
  computeContributorPositions,
  type ContributorPositionRow,
  type MilestoneRowView,
} from "./campaignViewModel";
import { Evidence } from "./Evidence";
import { AddressText } from "./Receipt";

export interface CampaignStoryProps {
  readonly live: LiveCampaign;
  readonly spec: TowerSpec;
  readonly milestones: readonly MilestoneRowView[];
  readonly identity: WalletIdentity | null;
  readonly unit: "ADA" | "tADA";
  readonly nowMs: number;
}

const VISIBLE_CONTRIBUTORS = 5;

const STATUS_TONE: Record<MilestoneRowView["status"], string> = {
  paid: "badge badge--success",
  next: "badge",
  upcoming: "badge",
  overdue: "badge badge--danger",
};

function People({ rows, price, unit }: {
  readonly rows: readonly ContributorPositionRow[];
  readonly price: bigint;
  readonly unit: "ADA" | "tADA";
}) {
  return (
    <ul className="people">
      {rows.map((row) => (
        <li key={row.index} className="people__row">
          <Avatar seed={row.refundTo} size={36} />
          {row.isConnectedWallet ? (
            <strong title={row.refundTo}>You</strong>
          ) : (
            <span className="mono" title={row.refundTo}>
              {shortenAddress(row.refundTo, 12, 6)}
            </span>
          )}
          <span className="people__value tabular">
            {formatAda(BigInt(row.units) * price, { unit })}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** What the campaign is for, who is in it, and its terms. */
export function CampaignStory({ live, spec, milestones, identity, unit, nowMs }: CampaignStoryProps) {
  const { terms } = live.campaign;
  const { pricePerUnit } = computeCampaignOverview(live.campaign, nowMs);
  const positions = computeContributorPositions(live.campaign, nowMs, identity?.addresses);
  const { tiers } = buildTower(spec);
  const { txHash, outputIndex } = live.utxo.input;

  return (
    <div className="story">
      <section className="stack-sm">
        <h2 className="section-title">About</h2>
        <p className="story__brief">
          <bdi>{sanitizeOnChainText(terms.brief)}</bdi>
        </p>
      </section>

      <section className="stack-sm">
        <h2 className="section-title">Milestones</h2>
        <ol>
          {milestones.map((milestone, index) => (
            <li key={milestone.number} className="milestone">
              <span
                className="milestone__block"
                data-status={milestone.status}
                style={{ "--hue": tiers[index]?.hue ?? 0 } as CSSProperties}
                aria-hidden="true"
              >
                {milestone.status === "paid" ? <Icon icon="check" strokeWidth={4} /> : milestone.number}
              </span>
              <span className="milestone__copy">
                <strong className="tabular">{formatAda(milestone.grossLovelace, { unit })}</strong>
                {milestone.evidence !== null ? (
                  <Evidence text={milestone.evidence} />
                ) : (
                  <span className="tabular">by {formatUtcDateTime(milestone.deadlineMs)}</span>
                )}
              </span>
              <span className={STATUS_TONE[milestone.status]}>
                {spec.due && milestone.status === "upcoming" ? "Not paid" : milestone.statusLabel}
              </span>
            </li>
          ))}
        </ol>
      </section>

      {positions.length > 0 ? (
        <section className="stack-sm">
          <h2 className="section-title">Contributors</h2>
          <People rows={positions.slice(0, VISIBLE_CONTRIBUTORS)} price={pricePerUnit} unit={unit} />
          {positions.length > VISIBLE_CONTRIBUTORS ? (
            <details className="more">
              <summary>{positions.length - VISIBLE_CONTRIBUTORS} more</summary>
              <People rows={positions.slice(VISIBLE_CONTRIBUTORS)} price={pricePerUnit} unit={unit} />
            </details>
          ) : null}
        </section>
      ) : null}

      <details className="more">
        <summary>Terms on chain</summary>
        <dl className="kv-list more__body">
          <dt>Funding closes</dt>
          <dd className="tabular">{formatUtcDateTime(terms.fundingDeadline)}</dd>
          <dt>One unit</dt>
          <dd className="tabular">
            {formatAda(pricePerUnit, { unit })}, at least {terms.minimum.toLocaleString("en-US")} at a time
          </dd>
          <dt>Developer, gets paid</dt>
          <dd>
            <AddressText address={terms.developer} />
          </dd>
          <dt>Sponsor, lent the reserve</dt>
          <dd>
            <AddressText address={terms.sponsor} />
          </dd>
          <dt>Reserve</dt>
          <dd className="tabular">{formatAda(terms.reserve, { unit })}</dd>
          <dt>Protocol fee</dt>
          <dd>{formatFeePercent(terms.fee)} of each payment, none of a refund</dd>
          <dt>
            Approvers, {terms.quorum} of {terms.approvers.length} sign
          </dt>
          <dd>
            <ul className="stack-xs">
              {terms.approvers.map((hash) => (
                <li key={hash} className="address">
                  <span className="mono" title={hash}>
                    {shortenHash(hash, 10, 8)}
                  </span>
                  <CopyButton value={hash} label="Copy approver key" iconOnly />
                  {identity?.keyHashes.includes(hash.toLowerCase()) ? (
                    <span className="badge">You</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </dd>
          <dt>Campaign ID</dt>
          <dd className="address">
            <span className="mono" title={live.id}>
              {shortenHash(live.id, 10, 8)}
            </span>
            <CopyButton value={live.id} label="Copy campaign ID" iconOnly />
          </dd>
          <dt>Live output</dt>
          <dd className="address">
            <span className="mono" title={`${txHash}#${outputIndex}`}>
              {shortenHash(txHash, 10, 8)}#{outputIndex}
            </span>
            <CopyButton value={`${txHash}#${outputIndex}`} label="Copy output reference" iconOnly />
          </dd>
        </dl>
      </details>
    </div>
  );
}
