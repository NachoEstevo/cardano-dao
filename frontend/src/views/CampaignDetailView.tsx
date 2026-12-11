import { useEffect, useMemo, useState } from "react";
import type { LiveCampaign } from "cardao-build-off-chain";

import type { ProviderPlan } from "../chain/config";
import {
  adaUnitForNetwork,
  formatAda,
  formatFeePercent,
  formatRelativeDeadline,
  formatUtcDateTime,
  sanitizeOnChainText,
  shortenAddress,
  shortenHash,
} from "../chain/format";
import {
  fetchSingleCampaign,
  type ResolvedProtocolState,
  type SessionProtocolOverride,
} from "../chain/protocol";
import { useChainRead } from "../chain/useChainRead";
import { computeCampaignOverview } from "../components/CampaignCard";
import {
  computeContributorPositions,
  computeMilestoneSchedule,
  type ContributorPositionRow,
} from "../components/campaign/campaignViewModel";
import { ContributePanel } from "../components/campaign/ContributePanel";
import { PayMilestonePanel } from "../components/campaign/PayMilestonePanel";
import { RefundPanel } from "../components/campaign/RefundPanel";
import { ProtocolConfigPanel } from "../components/ProtocolConfigPanel";
import { Badge, Button, Card, Notice, Progress, Table, TxStatus, type TableColumn, type TxReceipt } from "../ui";
import type { UseWalletResult } from "../wallet/useWallet";

export interface CampaignDetailViewProps {
  readonly campaignId: string;
  readonly providerPlan: ProviderPlan;
  readonly protocolState: ResolvedProtocolState;
  readonly protocolOverride: SessionProtocolOverride | null;
  readonly onApplyProtocolOverride: (override: SessionProtocolOverride | null) => void;
  readonly runtimeProviderKey?: string;
  readonly onApplyProviderKey?: (key: string) => void;
  readonly wallet: UseWalletResult;
  readonly onOpenWalletDialog: () => void;
  /** Optional pre-loaded campaign for deterministic testing without live network calls. */
  readonly initialLive?: LiveCampaign | null;
  /** Optional clock override in POSIX ms. */
  readonly nowMs?: number;
}

export function CampaignDetailView({
  campaignId,
  providerPlan,
  protocolState,
  protocolOverride,
  onApplyProtocolOverride,
  runtimeProviderKey,
  onApplyProviderKey,
  wallet,
  onOpenWalletDialog,
  initialLive,
  nowMs,
}: CampaignDetailViewProps) {
  const readCampaign = useMemo(() => {
    if (initialLive !== undefined || protocolState.status !== "ready") return null;
    const protocol = protocolState.protocol;
    return () => fetchSingleCampaign(providerPlan, protocol, campaignId);
  }, [campaignId, initialLive, providerPlan, protocolState]);
  const { result, loading, refresh: loadCampaign } = useChainRead(readCampaign);
  const live = initialLive ?? (result?.status === "ready" ? result.data : null);
  const error = result?.status === "error" ? result.error : null;
  const [receipt, setReceipt] = useState<TxReceipt | null>(null);
  const closingAction = receipt?.phase === "confirmed" ? receipt.closingAction : undefined;
  const clockMs = nowMs ?? Date.now();
  const unit = adaUnitForNetwork(providerPlan.network);

  useEffect(() => {
    if (live?.campaign.terms.title) {
      document.title = `${sanitizeOnChainText(live.campaign.terms.title)} | Cardao Build`;
    }
  }, [live?.campaign.terms.title]);

  const handleCampaignUpdated = (next: TxReceipt) => {
    setReceipt(next);
    if (next.walletSynced) void wallet.refreshSession();
    if (!next.closingAction) void loadCampaign();
  };

  const overview = useMemo(
    () => (live ? computeCampaignOverview(live.campaign, clockMs) : null),
    [live, clockMs],
  );
  const milestones = useMemo(
    () => (live ? computeMilestoneSchedule(live.campaign, clockMs) : []),
    [live, clockMs],
  );
  const positions = useMemo(
    () =>
      live
        ? computeContributorPositions(
            live.campaign,
            clockMs,
            wallet.session?.addresses.length ? wallet.session.addresses : wallet.session?.address,
          )
        : [],
    [live, clockMs, wallet.session?.addresses, wallet.session?.address],
  );
  const walletPositions = positions.filter((position) => position.isConnectedWallet);
  const walletRefund = walletPositions.reduce((sum, position) => sum + position.recoverableLovelace, 0n);

  const myKeyHashes = useMemo(() => {
    const hashes = new Set<string>();
    if (wallet.session?.paymentKeyHash) hashes.add(wallet.session.paymentKeyHash.toLowerCase());
    for (const h of wallet.session?.paymentKeyHashes ?? []) hashes.add(h.toLowerCase());
    return hashes;
  }, [wallet.session?.paymentKeyHash, wallet.session?.paymentKeyHashes]);

  const positionColumns: readonly TableColumn<ContributorPositionRow>[] = [
    {
      key: "index",
      header: "#",
      numeric: true,
      render: (row) => row.index,
    },
    {
      key: "refundTo",
      header: "Refund address",
      render: (row) => (
        <span className="mono" title={row.refundTo}>
          {shortenAddress(row.refundTo, 14, 10)}{" "}
          {row.isConnectedWallet ? <Badge tone="info">You</Badge> : null}
        </span>
      ),
    },
    {
      key: "units",
      header: "Units",
      numeric: true,
      render: (row) => row.units.toLocaleString("en-US"),
    },
    {
      key: "share",
      header: "Share",
      numeric: true,
      render: (row) => `${row.sharePct.toFixed(1).replace(/\.0$/, "")}%`,
    },
    {
      key: "recoverable",
      header: `Recoverable (${unit})`,
      numeric: true,
      render: (row) => formatAda(row.recoverableLovelace, { unit }),
    },
  ];

  return (
    <section className="section page-section" aria-labelledby="campaign-detail-title">
      <div className="container stack-lg">
        <header className="page-header">
          <div className="page-header__copy">
            <a className="page-header__back" href="#/campaigns">
              Back to live campaigns
            </a>
            <div className="row-actions">
              <h1 id="campaign-detail-title" className="page-header__title">
                {live ? <bdi>{sanitizeOnChainText(live.campaign.terms.title)}</bdi> : "Campaign detail"}
              </h1>
              {closingAction ? (
                <Badge tone="success">{closingAction === "pay" ? "Completed" : "Refunded"}</Badge>
              ) : overview ? (
                <Badge tone={overview.stage.tone}>{overview.stage.label}</Badge>
              ) : null}
            </div>
            <p className="page-header__subtitle mono" title={campaignId}>
              Campaign ID: {shortenHash(campaignId, 16, 12)}
            </p>
          </div>

          <div className="row-actions">
            {protocolState.status === "ready" && !closingAction ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void loadCampaign()}
                loading={loading}
              >
                Refresh on-chain state
              </Button>
            ) : null}
          </div>
        </header>

        {receipt ? <TxStatus state={receipt} plan={providerPlan} /> : null}

        {closingAction ? (
          <Notice
            tone="success"
            title={closingAction === "pay" ? "Campaign completed" : "Campaign refunded"}
            action={
              <a className="btn btn--secondary btn--sm" href="#/campaigns">
                Browse live campaigns
              </a>
            }
          >
            {closingAction === "pay"
              ? "The final milestone was paid and the sponsor’s reserve was returned."
              : "The remaining funds went to the contributors’ refund addresses. The sponsor’s reserve was returned."}
          </Notice>
        ) : protocolState.status !== "ready" ? (
          <ProtocolConfigPanel
            protocolState={protocolState}
            override={protocolOverride}
            onApplyOverride={onApplyProtocolOverride}
            providerPlan={providerPlan}
            runtimeProviderKey={runtimeProviderKey}
            onApplyProviderKey={onApplyProviderKey}
            defaultExpanded
          />
        ) : loading ? (
          <Notice tone="info" title="Loading campaign from chain">
            Reading live UTxO and inline datum for {shortenHash(campaignId, 12, 10)}...
          </Notice>
        ) : error ? (
          <Notice
            tone="danger"
            title={error.title}
            action={
              <Button variant="secondary" size="sm" onClick={() => void loadCampaign()}>
                Retry
              </Button>
            }
          >
            <div className="stack-sm">
              <p>{error.message}</p>
              <p>{error.action}</p>
            </div>
          </Notice>
        ) : !live || !overview ? (
          <Notice
            tone="warning"
            title="Campaign not found on chain"
            action={
              <a className="btn btn--secondary btn--sm" href="#/campaigns">
                Browse live campaigns
              </a>
            }
          >
            No live campaign UTxO matched token ID <span className="mono">{campaignId}</span>. It
            may have already completed, refunded, or belong to a different deployment.
          </Notice>
        ) : (
          <>
            <Card title="What happens to my contribution?">
              <div className="stack-sm">
                {overview.stage.kind === "funding" ? (
                  <p>
                    Your contribution stays in the campaign. If it falls short of {overview.goal} units
                    by {formatUtcDateTime(live.campaign.terms.fundingDeadline)}, anyone can send all
                    contributors their full deposits back.
                  </p>
                ) : overview.stage.kind === "active" && overview.stage.nextDeadlineMs !== null ? (
                  <p>
                    Approvers can release the next payment to the developer. If it is unpaid at{" "}
                    {formatUtcDateTime(overview.stage.nextDeadlineMs)}, anyone can send each contributor
                    their remaining share.
                  </p>
                ) : overview.stage.kind === "refund-due" ? (
                  <p>
                    The campaign missed its deadline. Anyone can send the remaining funds back to
                    every contributor’s refund address.
                  </p>
                ) : null}
                <dl className="kv-list">
                  <dt>Contributor funds held</dt>
                  <dd className="tabular">{formatAda(live.lovelace - live.campaign.terms.reserve, { unit })}</dd>
                  <dt>Refund per unit</dt>
                  <dd className="tabular">{formatAda(overview.remainingRate, { unit })}</dd>
                  {walletPositions.length > 0 ? (
                    <>
                      <dt>Your share if refunded now</dt>
                      <dd className="tabular">{formatAda(walletRefund, { unit })}</dd>
                    </>
                  ) : null}
                </dl>
                <p className="field__hint">
                  Each milestone payment reduces the refundable amount. The protocol fee applies to
                  payouts only. The sponsor’s reserve returns to them when the campaign closes.
                </p>
              </div>
            </Card>
          <div className="detail-grid">
            <div className="stack-lg">
              <Card title="Campaign brief and immutable terms">
                <div className="stack-md">
                  <p>
                    <bdi>{sanitizeOnChainText(live.campaign.terms.brief)}</bdi>
                  </p>

                  <Progress
                    label={`Funding progress (${Math.round((overview.unitsSold / overview.goal) * 100)}%)`}
                    valueText={`${overview.unitsSold.toLocaleString("en-US")} / ${overview.goal.toLocaleString("en-US")} units (${formatAda(overview.fundedLovelace, { unit })} of ${formatAda(overview.goalLovelace, { unit })})`}
                    value={overview.unitsSold}
                    max={overview.goal}
                  />

                  <dl className="kv-list">
                    <dt>On-chain UTxO balance</dt>
                    <dd className="tabular">{formatAda(live.lovelace, { unit })}</dd>
                    <dt>Sponsor reserve</dt>
                    <dd className="tabular">
                      {formatAda(live.campaign.terms.reserve, { unit })} (returned to sponsor on
                      close)
                    </dd>
                    <dt>Developer address</dt>
                    <dd className="mono" title={live.campaign.terms.developer}>
                      {shortenAddress(live.campaign.terms.developer, 16, 12)}
                    </dd>
                    <dt>Sponsor address</dt>
                    <dd className="mono" title={live.campaign.terms.sponsor}>
                      {shortenAddress(live.campaign.terms.sponsor, 16, 12)}
                    </dd>
                    <dt>Protocol fee</dt>
                    <dd>
                      {formatFeePercent(live.campaign.terms.fee)} fixed on milestone payouts to{" "}
                      <span className="mono" title={live.campaign.terms.feeTo}>
                        {shortenAddress(live.campaign.terms.feeTo, 12, 8)}
                      </span>{" "}
                      (0% to 5% set at creation; waived below 2 {unit}; 0 {unit} on refunds)
                    </dd>
                    <dt>Unit price / minimum</dt>
                    <dd className="tabular">
                      {formatAda(overview.pricePerUnit, { unit })} per unit · minimum{" "}
                      {live.campaign.terms.minimum} units
                    </dd>
                    <dt>Funding deadline</dt>
                    <dd className="tabular">
                      {formatUtcDateTime(live.campaign.terms.fundingDeadline)}{" "}
                      <span className="text-muted">
                        ({formatRelativeDeadline(live.campaign.terms.fundingDeadline, clockMs)})
                      </span>
                    </dd>
                    <dt>Live UTxO</dt>
                    <dd className="mono" title={`${live.utxo.input.txHash}#${live.utxo.input.outputIndex}`}>
                      {shortenHash(live.utxo.input.txHash, 14, 10)}#{live.utxo.input.outputIndex}
                    </dd>
                  </dl>
                </div>
              </Card>

              <Card
                title="Approvers and quorum"
                subtitle={`${live.campaign.terms.quorum} of ${live.campaign.terms.approvers.length} approver signatures required for milestone payouts and early refunds`}
              >
                <div className="approver-list">
                  {live.campaign.terms.approvers.map((hash, idx) => {
                    const lower = hash.toLowerCase();
                    const isConnected = myKeyHashes.has(lower);
                    return (
                      <div key={lower} className="approver-row">
                        <span className="mono" title={lower}>
                          Approver #{idx + 1}: {lower}
                        </span>
                        {isConnected ? <Badge tone="info">Your connected wallet</Badge> : null}
                      </div>
                    );
                  })}
                </div>
              </Card>

              <Card
                title="Milestone schedule"
                subtitle={`${overview.milestonesPaid} of ${overview.milestonesTotal} paid`}
              >
                <div className="milestone-list">
                  {milestones.map((m) => (
                    <div
                      key={m.index}
                      className={
                        m.status === "next" ? "milestone-row milestone-row--next" : "milestone-row"
                      }
                    >
                      <div className="milestone-row__top">
                        <strong>
                          Milestone {m.number} ({formatAda(m.unitPriceLovelace, { unit })}/unit)
                        </strong>
                        <Badge
                          tone={
                            m.status === "paid"
                              ? "success"
                              : m.status === "next"
                                ? "info"
                                : m.status === "overdue"
                                  ? "danger"
                                  : "neutral"
                          }
                        >
                          {m.statusLabel}
                        </Badge>
                      </div>
                      <dl className="kv-list">
                        <dt>Developer payout</dt>
                        <dd className="tabular">{formatAda(m.developerLovelace, { unit })}</dd>
                        <dt>Protocol fee</dt>
                        <dd className="tabular">
                          {m.protocolFeeLovelace > 0n
                            ? formatAda(m.protocolFeeLovelace, { unit })
                            : `0 ${unit}`}
                        </dd>
                        <dt>Deadline (UTC)</dt>
                        <dd className="tabular">
                          {formatUtcDateTime(m.deadlineMs)}{" "}
                          <span className="text-muted">
                            ({formatRelativeDeadline(m.deadlineMs, clockMs)})
                          </span>
                        </dd>
                        {m.evidence !== null ? (
                          <>
                            <dt>Recorded evidence</dt>
                            <dd className="mono">
                              <bdi>{sanitizeOnChainText(m.evidence)}</bdi>
                            </dd>
                          </>
                        ) : null}
                      </dl>
                    </div>
                  ))}
                </div>
              </Card>

              <Card
                title="Contributor positions"
                subtitle={`${positions.length} ${positions.length === 1 ? "contributor" : "contributors"} in on-chain order`}
              >
                {positions.length === 0 ? (
                  <p className="outcome-summary">
                    No contributions recorded yet. Positions appear here in order of arrival as
                    contributors buy units.
                  </p>
                ) : (
                  <Table
                    ariaLabel="Contributor positions"
                    columns={positionColumns}
                    rows={positions}
                    getRowKey={(row) => `${row.index}-${row.refundTo}`}
                    caption={`Recoverable ${unit} equals units times unpaid milestone rate (${formatAda(overview.remainingRate, { unit })}/unit).`}
                  />
                )}
              </Card>
            </div>

            <div className="stack-lg">
              {overview.stage.kind === "funding" ? (
                <ContributePanel
                  live={live}
                  protocol={protocolState.protocol}
                  referenceScriptHint={protocolState.referenceScriptHint}
                  providerPlan={providerPlan}
                  wallet={wallet}
                  onOpenWalletDialog={onOpenWalletDialog}
                  onCampaignUpdated={handleCampaignUpdated}
                />
              ) : null}

              {overview.stage.kind === "active" ? (
                <PayMilestonePanel
                  live={live}
                  protocol={protocolState.protocol}
                  referenceScriptHint={protocolState.referenceScriptHint}
                  providerPlan={providerPlan}
                  wallet={wallet}
                  nowMs={clockMs}
                  onOpenWalletDialog={onOpenWalletDialog}
                  onCampaignUpdated={handleCampaignUpdated}
                />
              ) : null}

              <RefundPanel
                live={live}
                protocol={protocolState.protocol}
                referenceScriptHint={protocolState.referenceScriptHint}
                providerPlan={providerPlan}
                wallet={wallet}
                nowMs={clockMs}
                onOpenWalletDialog={onOpenWalletDialog}
                onCampaignUpdated={handleCampaignUpdated}
              />
            </div>
          </div>
          </>
        )}
      </div>
    </section>
  );
}
