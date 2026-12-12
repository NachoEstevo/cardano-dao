import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { LiveCampaign } from "cardao-build-off-chain";

import type { ProviderPlan } from "../chain/config";
import { adaUnitForNetwork, formatAda, formatRelativeDeadline, formatSpan, sanitizeOnChainText } from "../chain/format";
import {
  fetchSingleCampaign,
  type ResolvedProtocolState,
  type SessionProtocolOverride,
} from "../chain/protocol";
import { useChainRead } from "../chain/useChainRead";
import { useNow } from "../chain/useNow";
import { campaignLink } from "../chain/campaignLink";
import { clubCampaign, clubDemoProject, loadClubProtocol } from "../chain/clubs";
import { campaignLaunchReceipt, campaignReceipt, publicReader, receiptSource } from "../chain/receiptSource";
import { computeCampaignOverview, type CampaignStageSummary } from "../components/CampaignCard";
import { CampaignPicture, type FloorLabel } from "../components/campaign/CampaignPicture";
import { campaignInvolvement, walletIdentity } from "../components/campaign/campaignRoles";
import { CampaignStory } from "../components/campaign/CampaignStory";
import { ClosureReceipt } from "../components/campaign/ClosureReceipt";
import { LaunchProof, type LaunchProofState } from "../components/campaign/LaunchProof";
import { SaveReceipt } from "../components/campaign/SavedReceipts";
import { OpenClub } from "../components/club/OpenClub";
import { ProjectClubs } from "../components/club/ProjectClubs";
import { computeContributionBounds, computeMilestoneSchedule } from "../components/campaign/campaignViewModel";
import { ContributePanel, parseUnits } from "../components/campaign/ContributePanel";
import { PayMilestonePanel } from "../components/campaign/PayMilestonePanel";
import { RefundPanel } from "../components/campaign/RefundPanel";
import { useCampaignTx, type CampaignTx } from "../components/campaign/useCampaignTx";
import { ChainProblem } from "../components/ChainState";
import { Empty } from "../components/Empty";
import { ProtocolConfigPanel } from "../components/ProtocolConfigPanel";
import { campaignTower, type TowerSpec } from "../components/tower/towerModel";
import { CopyButton, Icon, TxStatus } from "../ui";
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

const STAGE_LABELS: Record<CampaignStageSummary["kind"], string> = {
  funding: "Funding",
  active: "Building",
  "refund-due": "Refund due",
  completed: "Built",
};

/** Buttons over the picture: out of the page, its link, and a fresh read of the chain. */
function PictureBar({ url, refreshing, onRefresh }: {
  readonly url: string;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
}) {
  return (
    <div className="campaign__bar">
      <a className="btn btn--ghost btn--icon" href="#/campaigns" aria-label="Back to campaigns" title="Back to campaigns">
        <Icon icon="back" size={20} />
      </a>
      <span className="campaign__bar-end">
        <CopyButton value={url} icon="link" label="Copy link to this campaign" iconOnly />
        <button
          type="button"
          className="btn btn--ghost btn--icon"
          aria-label="Refresh on-chain state"
          title="Refresh on-chain state"
          aria-busy={refreshing || undefined}
          onClick={onRefresh}
        >
          <Icon icon="refresh" size={20} />
        </button>
      </span>
    </div>
  );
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
  const now = useNow(nowMs);
  const readCampaign = useMemo(() => {
    if (initialLive !== undefined || protocolState.status !== "ready") return null;
    const protocol = protocolState.protocol;
    return async () => {
      const isPreprod = providerPlan.kind !== "devnet" && providerPlan.network === "preprod";
      const archive = isPreprod && receiptSource("campaign", protocol.policyId).archived(campaignId);
      const live = archive ? null : await fetchSingleCampaign(providerPlan, protocol, campaignId);
      if (live || !isPreprod) return { live, closure: null, archived: false, readLaunch: null };
      return { live: null, ...await campaignReceipt(protocol, campaignId, publicReader(providerPlan)) };
    };
  }, [campaignId, initialLive, providerPlan, protocolState]);
  const { result, lastData, loading, refreshing, refresh } = useChainRead(readCampaign);
  const data = result?.status === "ready" ? result.data : lastData;
  const live = initialLive ?? data?.live ?? null;
  const error = result?.status === "error" ? result.error : null;

  const publicProtocol = clubCampaign(providerPlan, protocolState);
  const readLaunch = useMemo(() => {
    if (!publicProtocol) return null;
    if (data?.readLaunch) return data.readLaunch;
    return live ? () => campaignLaunchReceipt(publicProtocol, live, publicReader(providerPlan)) : null;
  }, [publicProtocol, data, live, providerPlan]);
  const launch = useChainRead(readLaunch);
  const proof: LaunchProofState = !readLaunch ? "unsupported" : launch.loading || launch.refreshing
    ? "checking" : launch.result?.status === "ready" ? launch.result.data : "unverified";

  const tx = useCampaignTx(live, (receipt) => {
    if (receipt.walletSynced) void wallet.refreshSession();
    void refresh();
  });

  const terms = (live ?? data?.closure?.live)?.campaign.terms;
  const launchProof = terms && (
    <LaunchProof proof={proof} plan={providerPlan} approvers={terms.approvers} onRetry={() => void launch.refresh()} />
  );
  const title = terms ? sanitizeOnChainText(terms.title) : null;
  useEffect(() => {
    if (title) document.title = `${title} | Cardao Build`;
  }, [title]);

  if (protocolState.status === "loading" || loading) {
    return (
      <article className="container campaign campaign--loading" role="status">
        <CampaignPicture spec={{ seed: campaignId, shares: [4, 3, 3], funded: 0, paid: 0 }} />
        <h1 className="sr-only">Loading campaign from chain</h1>
      </article>
    );
  }

  if (data?.closure) {
    const closure = data.closure;
    return (
      <ClosedCampaign live={closure.live} action={closure.action}>
        {launchProof}
        <ClosureReceipt receipt={closure} plan={providerPlan} archived={data.archived} />
        <ProjectLinks live={closure.live} plan={providerPlan} state={protocolState} />
        <CopyButton value={campaignLink(campaignId, protocolState)} label="Copy receipt link" />
        {protocolState.status === "ready" && (
          <SaveReceipt key={protocolState.protocol.policyId} policy={protocolState.protocol.policyId}
            id={closure.live.id} title={closure.live.campaign.terms.title} />
        )}
      </ClosedCampaign>
    );
  }

  if (protocolState.status !== "ready" || live === null) {
    return (
      <section className="container page">
        <h1 className="sr-only">Campaign</h1>
        {protocolState.status !== "ready" || error ? (
          <ChainProblem
            protocolState={protocolState}
            error={error}
            onRetry={() => void refresh()}
            retrying={refreshing}
          />
        ) : (
          <Empty
            title="Campaign not found on chain"
            action={
              <a className="btn btn--primary btn--md" href="#/campaigns">
                Explore campaigns
              </a>
            }
          >
            It may be finished, refunded, or on another deployment.
          </Empty>
        )}
        <TxStatus state={tx.state} plan={providerPlan} />
        {protocolState.status !== "ready" ? (
          <ProtocolConfigPanel
            protocolState={protocolState}
            override={protocolOverride}
            onApplyOverride={onApplyProtocolOverride}
            providerPlan={providerPlan}
            runtimeProviderKey={runtimeProviderKey}
            onApplyProviderKey={onApplyProviderKey}
          />
        ) : null}
      </section>
    );
  }

  const closingAction = tx.state.phase === "confirmed" ? tx.state.closingAction : undefined;
  if (closingAction) {
    return (
      <ClosedCampaign live={live} action={closingAction}>
        <TxStatus state={tx.state} plan={providerPlan} />
        {launchProof}
        <ProjectLinks live={live} plan={providerPlan} state={protocolState} />
        <CopyButton value={campaignLink(campaignId, protocolState)} label="Copy receipt link" />
      </ClosedCampaign>
    );
  }

  return (
    <OpenCampaign
      live={live}
      tx={tx}
      launchProof={launchProof}
      checkingLaunch={proof === "checking"}
      protocolState={protocolState}
      providerPlan={providerPlan}
      wallet={wallet}
      nowMs={now}
      refreshing={refreshing}
      refreshFailed={error !== null}
      onRefresh={() => void refresh()}
      onOpenWalletDialog={onOpenWalletDialog}
    />
  );
}

function ProjectLinks({ live, plan, state }: {
  live: LiveCampaign; plan: ProviderPlan; state: ResolvedProtocolState;
}) {
  const campaign = clubCampaign(plan, state);
  if (!campaign) return null;
  return (
    <div className="stack-sm">
      <a className="link" href={`#/history/${live.campaign.terms.developer}`}>Check past projects for this developer address</a>
      {live.campaign.evidence.length > 0 && (
        <ProjectClubs key={live.id} campaignId={live.id} plan={plan} campaign={campaign} />
      )}
      {live.id === clubDemoProject && (
        <p><a className="link" href="#/clubs">Compare two club votes on this project's follow-on sales</a></p>
      )}
    </div>
  );
}

/** The page that stays after the last payment or a refund, when nothing is left on chain. */
function ClosedCampaign({ live, action, children }: {
  readonly live: LiveCampaign;
  readonly action: "pay" | "refund";
  readonly children: ReactNode;
}) {
  const drawing = campaignTower(live.id, live.campaign, { due: action === "refund" });
  const spec: TowerSpec = action === "pay" ? { ...drawing, paid: drawing.shares.length } : drawing;
  const floors: FloorLabel[] = spec.funded === 1 ? live.campaign.terms.milestones.map((m, index) => ({
    number: index + 1, deadlineMs: null, status: index < spec.paid ? "paid" : "refunded",
    grossLovelace: BigInt(live.campaign.terms.goal) * m.unitPrice,
  })) : [];
  return (
    <article className="container campaign" aria-labelledby="campaign-title">
      <CampaignPicture spec={spec} milestones={floors} />
      <div className="campaign__side">
        <header className="stack-xs">
          <p className="campaign__stage">{action === "pay" ? "Campaign completed" :
            spec.paid > 0 ? "Campaign partially refunded" : "Campaign refunded"}</p>
          <h1 id="campaign-title" className="campaign__title">
            <bdi>{sanitizeOnChainText(live.campaign.terms.title)}</bdi>
          </h1>
        </header>
        <p className="lede">
          {action === "pay"
            ? "The final milestone payment was released."
            : "The contract returned the remaining funds to the recorded recipients."}
        </p>
        {children}
        <a className="btn btn--primary btn--lg" href="#/campaigns">
          Explore campaigns
        </a>
      </div>
    </article>
  );
}

interface OpenCampaignProps {
  readonly live: LiveCampaign;
  readonly tx: CampaignTx;
  readonly launchProof: ReactNode;
  readonly checkingLaunch: boolean;
  readonly protocolState: Extract<ResolvedProtocolState, { status: "ready" }>;
  readonly providerPlan: ProviderPlan;
  readonly wallet: UseWalletResult;
  readonly nowMs: number;
  readonly refreshing: boolean;
  readonly refreshFailed: boolean;
  readonly onRefresh: () => void;
  readonly onOpenWalletDialog: () => void;
}

type FormKind = "contribute" | "share" | "pay" | "refund";

function OpenCampaign({
  live,
  tx,
  launchProof,
  checkingLaunch,
  protocolState,
  providerPlan,
  wallet,
  nowMs,
  refreshing,
  refreshFailed,
  onRefresh,
  onOpenWalletDialog,
}: OpenCampaignProps) {
  const { terms } = live.campaign;
  const unit = adaUnitForNetwork(providerPlan.network);
  const amount = (lovelace: bigint) => formatAda(lovelace, { unit });
  const overview = computeCampaignOverview(live.campaign, nowMs);
  const { stage } = overview;
  const clubSource = stage.kind === "active" && overview.milestonesPaid > 0 && !refreshFailed
    ? clubCampaign(providerPlan, protocolState) : null;
  const readClub = useMemo(() => clubSource ? () => loadClubProtocol(clubSource) : null, [clubSource]);
  const { result: club } = useChainRead(readClub);
  const milestones = computeMilestoneSchedule(live.campaign, nowMs);
  const bounds = computeContributionBounds(live.campaign);

  const identity = walletIdentity(wallet.session);
  const { roles, refundableLovelace } = campaignInvolvement(live.campaign, identity, nowMs);
  // Only these roles can move money ahead of a deadline.
  const manages = roles.some((role) => role !== "contributor");

  const [unitsText, setUnitsText] = useState(() => (bounds ? String(bounds.min) : ""));
  const [chosen, setChosen] = useState<FormKind | null>(null);

  const forms: readonly FormKind[] =
    stage.kind === "funding"
      ? roles.includes("sponsor")
        ? ["share", "contribute", "refund"]
        : manages
          ? ["contribute", "refund"]
          : ["contribute"]
      : stage.kind === "active"
        ? manages
          ? ["pay", "refund"]
          : []
        : stage.kind === "refund-due"
          ? ["refund"]
          : [];
  const form = chosen !== null && forms.includes(chosen) ? chosen : (forms[0] ?? null);
  const nextMilestone = overview.milestonesPaid + 1;
  const formLabels: Record<FormKind, string> = {
    share: "Share it",
    contribute: "Contribute",
    pay: `Pay milestone ${nextMilestone}`,
    refund: "Refund everyone early",
  };

  const choose = (next: FormKind) => {
    setChosen(next);
    if (!tx.locked) tx.report({ phase: "idle" });
  };

  const units = parseUnits(unitsText);
  const spec = campaignTower(live.id, live.campaign, {
    due: stage.kind === "refund-due",
    addingUnits: form === "contribute" && !Number.isNaN(units) ? units : 0,
  });
  const url = campaignLink(live.id, protocolState);
  const left = stage.nextDeadlineMs === null ? 0 : stage.nextDeadlineMs - nowMs;

  const status = <TxStatus state={tx.state} plan={providerPlan} onCheck={onRefresh} />;
  const panel = {
    live,
    protocol: protocolState.protocol,
    referenceScriptHint: protocolState.referenceScriptHint,
    providerPlan,
    wallet,
    onOpenWalletDialog,
    tx,
    children: status,
  };

  return (
    <article className="container campaign" aria-labelledby="campaign-title">
      <CampaignPicture spec={spec} milestones={milestones} unit={unit} nowMs={nowMs}>
        <PictureBar url={url} refreshing={refreshing} onRefresh={onRefresh} />
      </CampaignPicture>

      <div className="campaign__side">
        <header className="stack-xs">
          <p className={stage.kind === "refund-due" ? "campaign__stage campaign__stage--due" : "campaign__stage"}>
            {STAGE_LABELS[stage.kind]}
            {stage.kind === "refund-due" && stage.nextDeadlineMs !== null
              ? `, deadline missed ${formatRelativeDeadline(stage.nextDeadlineMs, nowMs)}`
              : null}
          </p>
          <h1 id="campaign-title" className="campaign__title">
            <bdi>{sanitizeOnChainText(terms.title)}</bdi>
          </h1>
        </header>

        <dl className="facts">
          {stage.kind === "refund-due" ? (
            <div>
              <dt>to give back</dt>
              <dd className="figure">{amount(BigInt(overview.unitsSold) * overview.remainingRate)}</dd>
            </div>
          ) : (
            <>
              <div>
                <dt>
                  {overview.unitsLeft > 0
                    ? `raised of ${amount(overview.goalLovelace)}`
                    : "raised, the whole goal"}
                </dt>
                <dd className="figure">{amount(overview.fundedLovelace)}</dd>
              </div>
              {left > 0 ? (
                <div>
                  <dt>{stage.kind === "funding" ? "left to fund it" : `left for milestone ${nextMilestone}`}</dt>
                  <dd className="figure">{formatSpan(left)}</dd>
                </div>
              ) : null}
            </>
          )}
          {refundableLovelace > 0n ? (
            <div className="facts__yours">
              <dt>{stage.kind === "refund-due" ? "of that is yours" : "yours if it stops now"}</dt>
              <dd className="figure">{amount(refundableLovelace)}</dd>
            </div>
          ) : null}
        </dl>

        {refreshFailed ? (
          <p className="field__error" role="alert">
            The chain did not answer. This is the last state we read.{" "}
            <button type="button" className="link" onClick={onRefresh}>
              Retry
            </button>
          </p>
        ) : null}

        {launchProof}
        <div className="campaign__act">
          {form === "pay" || (form === "refund" && stage.kind !== "refund-due") ? (
            <h2 className="section-title">{formLabels[form]}</h2>
          ) : null}
          {form === "contribute" ? (
            <ContributePanel {...panel} tx={checkingLaunch ? { ...tx, locked: true } : tx}
              unitsText={unitsText} onUnitsTextChange={setUnitsText} />
          ) : form === "pay" ? (
            <PayMilestonePanel {...panel} nowMs={nowMs} />
          ) : form === "refund" ? (
            <>
              {stage.kind === "refund-due" && (
                <aside className="stack-xs" aria-label="Refund available" role="status">
                  <strong>{refundableLovelace > 0n ? `Your refund is ${amount(refundableLovelace)}.` : "This campaign can now be refunded."}</strong>
                  {roles.includes("sponsor") && <span>Your sponsor reserve of {amount(terms.reserve)} will also be returned.</span>}
                  <span>{overview.unitsLeft > 0 ? "The funding deadline passed before the goal was reached." : `Milestone ${nextMilestone} missed its payment deadline.`} One transaction returns the remaining funds to everyone.</span>
                </aside>
              )}
              <RefundPanel key={JSON.stringify([live.utxo.input.txHash, live.utxo.input.outputIndex, wallet.session?.rawChangeAddressHex, wallet.session?.walletName, providerPlan.kind, providerPlan.endpoint])} {...panel} nowMs={nowMs} />
            </>
          ) : (
            <>
              {form === "share" ? (
                <div className="action__go">
                  <CopyButton
                    value={url}
                    icon="link"
                    label="Copy campaign link"
                    variant="primary"
                    size="lg"
                    className="btn--block"
                  />
                </div>
              ) : stage.kind === "active" ? (
                <p>
                  {terms.quorum} of {terms.approvers.length} approvers pay for it once it is delivered.
                  If nobody does, contributors get their money back.
                </p>
              ) : null}
              {status}
            </>
          )}
          {forms.length > 1 ? (
            <div className="row-actions">
              {forms
                .filter((kind) => kind !== form)
                .map((kind) => (
                  <button key={kind} type="button" className="link" onClick={() => choose(kind)}>
                    {formLabels[kind]}
                  </button>
                ))}
            </div>
          ) : null}
        </div>

        <ProjectLinks live={live} plan={providerPlan} state={protocolState} />
        <CampaignStory
          live={live}
          spec={spec}
          milestones={milestones}
          identity={identity}
          unit={unit}
          nowMs={nowMs}
        />
        {club?.status === "ready" && (
          <OpenClub key={live.id} source={live} protocol={club.data} providerPlan={providerPlan}
            wallet={wallet} onOpenWalletDialog={onOpenWalletDialog} onRefresh={onRefresh} nowMs={nowMs} />
        )}
        {club?.status === "error" && <p role="alert">Unable to check the club deployment.</p>}
      </div>
    </article>
  );
}
