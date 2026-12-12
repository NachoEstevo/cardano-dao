import type { LiveCampaign } from "cardao-build-off-chain";

import { clubCampaign } from "../chain/clubs";
import type { ProviderPlan } from "../chain/config";
import { adaUnitForNetwork, formatSpan, sanitizeOnChainText } from "../chain/format";
import type { ResolvedProtocolState } from "../chain/protocol";
import { useLiveCampaigns } from "../chain/useLiveCampaigns";
import { useNow } from "../chain/useNow";
import { computeCampaignOverview } from "../components/CampaignCard";
import { campaignInvolvement, ROLE_LABELS, walletIdentity } from "../components/campaign/campaignRoles";
import { campaignTask, sortTasks } from "../components/campaign/campaignTasks";
import { SavedReceipts } from "../components/campaign/SavedReceipts";
import { ChainProblem, PlotsLoading } from "../components/ChainState";
import { ClubDashboard, useClubDashboard } from "../components/club/ClubDashboard";
import { Empty } from "../components/Empty";
import { VentureDashboard, useVentureDashboard } from "../components/venture/VentureDashboard";
import { TreasuryDashboard, useTreasuryDashboard } from "../components/treasury/TreasuryDashboard";
import { Scene, Sky } from "../components/tower/Scene";
import { Tower } from "../components/tower/Tower";
import { campaignTower, type TowerSpec } from "../components/tower/towerModel";
import { Button, CopyButton, Icon } from "../ui";
import type { UseWalletResult } from "../wallet/useWallet";

export interface DashboardViewProps {
  readonly providerPlan: ProviderPlan;
  readonly protocolState: ResolvedProtocolState;
  readonly wallet: UseWalletResult;
  readonly onOpenWalletDialog: () => void;
  /** Optional pre-loaded list for deterministic testing without live network calls. */
  readonly initialCampaigns?: readonly LiveCampaign[];
  /** Optional clock override in POSIX ms (defaults to Date.now()). */
  readonly nowMs?: number;
}

const SAMPLE: TowerSpec = { seed: "hazel", shares: [4, 3, 3], funded: 1, paid: 2 };

export function DashboardView({
  providerPlan,
  protocolState,
  wallet,
  onOpenWalletDialog,
  initialCampaigns,
  nowMs,
}: DashboardViewProps) {
  const now = useNow(nowMs);
  const { session } = wallet;
  const unit = adaUnitForNetwork(providerPlan.network);
  const { result, loading, refreshing, refresh } = useLiveCampaigns(
    providerPlan,
    protocolState,
    session !== null && initialCampaigns === undefined,
  );
  const identity = walletIdentity(session);
  const deployment = session && !session.isWrongNetwork ? clubCampaign(providerPlan, protocolState) : null;
  const clubs = useClubDashboard(providerPlan, deployment, identity, now);
  const treasuries = useTreasuryDashboard(providerPlan, deployment, identity, now);
  const ventures = useVentureDashboard(providerPlan, deployment, identity, now);

  const saved = protocolState.status === "ready" && providerPlan.network === "preprod" && providerPlan.kind !== "devnet"
    ? <SavedReceipts key={protocolState.protocol.policyId} policy={protocolState.protocol.policyId} /> : null;
  if (session === null) {
    return (
      <section className="container page stack-md">
        {saved}
        <Empty
          headingLevel={1}
          spec={SAMPLE}
          title="Your dashboard"
          action={
            <Button variant="primary" size="lg" onClick={onOpenWalletDialog}>
              Connect wallet
            </Button>
          }
        >
          Connect to see your campaigns, backer projects, clubs and treasuries.
        </Empty>
      </section>
    );
  }

  const campaigns = initialCampaigns ?? (result?.status === "ready" ? result.data : []);
  const error = result?.status === "error" ? result.error : null;
  const mine = campaigns
    .map((live) => ({
      live,
      involvement: campaignInvolvement(live.campaign, identity, now),
      spec: campaignTower(live.id, live.campaign, {
        due: computeCampaignOverview(live.campaign, now).stage.kind === "refund-due",
      }),
    }))
    .filter(({ involvement }) => involvement.roles.length > 0);
  const tasks = sortTasks(
    mine.flatMap(({ live, involvement }) => campaignTask(live, involvement, now, unit) ?? []),
  );
  const refunds = tasks.filter(task => task.refundAvailable);
  const find = (id: string) => mine.find(({ live }) => live.id === id);
  const campaign = tasks.find(task => !task.refundAvailable);
  const club = clubs.tasks[0];
  const treasury = treasuries.tasks[0];
  const projectRefunds = ventures.tasks.filter(t => t.refund > 0n);
  const venture = ventures.tasks.find(t => !t.refund && t.priority < 3);
  const memberTasks = club || treasury || ventures.tasks.length > 0;
  // Each list is already ordered. Compare its first action, keeping refunds visible separately.
  const next = [
    campaign && !refreshing ? {
      href: `#/campaign/${campaign.campaignId}`, title: campaign.title,
      name: find(campaign.campaignId)!.live.campaign.terms.title,
      priority: campaign.urgent ? 0 : 2, due: campaign.deadlineMs ?? Infinity,
    } : null,
    club ? {
      href: `#/club/${club.id}`, title: club.title, name: club.offer,
      priority: club.priority, due: club.date?.ms ?? Infinity,
    } : null,
    venture ? {
      href: `#/venture/${venture.id}`, title: venture.title, name: venture.name,
      priority: venture.priority, due: venture.date.ms,
    } : null,
    treasury ? {
      href: `#/treasury/${treasury.id}`, title: treasury.title, name: treasury.name,
      priority: treasury.priority, due: treasury.date.ms,
    } : null,
  ].filter(task => task !== null).sort((a, b) => a.priority - b.priority || a.due - b.due)[0];

  return (
    <section className="container page" aria-labelledby="dashboard-title">
      <header className="page__head">
        <h1 id="dashboard-title" className="page__title">
          Dashboard
        </h1>
        {mine.length > 0 || memberTasks ? (
          <a className="link" href="#/create">
            Start a campaign
          </a>
        ) : null}
      </header>

      {protocolState.status === "ready" && refunds.length + projectRefunds.length > 0 && (
        <section className="stack-xs" aria-label="Refunds available">
          <h2 className="section-title">{refunds.length + projectRefunds.length === 1 ? "A refund is available" : "Refunds are available"}</h2>
          {projectRefunds.map(task => <a className="link" href={`#/venture/${task.id}`} key={task.id}>
            {task.detail} · <bdi>{task.name}</bdi>
          </a>)}
          {refunds.map(task => <a className="link" href={`#/campaign/${task.campaignId}`} key={task.campaignId}>
            {task.title} · <bdi>{sanitizeOnChainText(find(task.campaignId)!.live.campaign.terms.title)}</bdi>
          </a>)}
        </section>
      )}
      {deployment && memberTasks && next && (
        <section className="stack-xs" aria-label="Next action">
          <h2 className="section-title">Next action</h2>
          <a className="link" href={next.href}>
            {next.title} · <bdi>{sanitizeOnChainText(next.name)}</bdi>
            {Number.isFinite(next.due) && next.due > now && ` · ${formatSpan(next.due - now)} left`}
          </a>
        </section>
      )}

      {protocolState.status === "loading" || loading ? (
        <PlotsLoading label="Looking for your campaigns on the chain" />
      ) : protocolState.status !== "ready" || error ? (
        <ChainProblem
          protocolState={protocolState}
          error={error}
          onRetry={() => void refresh()}
          retrying={refreshing}
        />
      ) : !mine.length && memberTasks ? (
        <p>No active campaigns for this wallet. <a className="link" href="#/campaigns">Explore campaigns</a></p>
      ) : mine.length === 0 ? (
        <Empty
          title="No active campaigns for this wallet"
          action={
            <div className="row-actions">
              <a className="btn btn--primary btn--md" href="#/campaigns">
                Explore campaigns
              </a>
              <a className="link" href="#/create">
                Start a campaign
              </a>
            </div>
          }
        />
      ) : (
        <>
          <div className="scene street">
            <Sky />
            <ul className="street__row">
              {mine.map(({ live, involvement, spec }) => (
                <li key={live.id}>
                  <a className="street__plot" href={`#/campaign/${live.id}`}>
                    <Tower spec={spec} className="street__tower" />
                    <strong className="street__title">
                      <bdi>{sanitizeOnChainText(live.campaign.terms.title)}</bdi>
                    </strong>
                    <span>{involvement.roles.map((role) => ROLE_LABELS[role]).join(", ")}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>

          {tasks.some(task => !task.refundAvailable) ? (
            <section className="tasks" aria-labelledby="tasks-title">
              <h2 id="tasks-title" className="section-title">
                Up next in campaigns
              </h2>
              <ul>
                {tasks.filter(task => !task.refundAvailable).map((task) => {
                  const owner = find(task.campaignId);
                  if (!owner) return null;
                  const left = task.deadlineMs === null ? 0 : task.deadlineMs - now;
                  return (
                    <li key={task.campaignId}>
                      <a className="task" href={`#/campaign/${task.campaignId}`}>
                        <Scene className="task__scene" spec={owner.spec} />
                        <span className="task__copy">
                          <strong className="task__title">{task.title}</strong>
                          <span className="task__campaign">
                            <bdi>{sanitizeOnChainText(owner.live.campaign.terms.title)}</bdi>
                          </span>
                        </span>
                        <span className="task__time tabular">
                          {left > 0 ? `${formatSpan(left)} left` : "Now"}
                        </span>
                        <Icon icon="next" size={20} />
                      </a>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </>
      )}

      {deployment && <VentureDashboard {...ventures} />}
      {deployment && <ClubDashboard {...clubs} />}
      {deployment && <TreasuryDashboard {...treasuries} />}
      {saved}
      <section className="approver-key" aria-labelledby="approver-key-title">
        <div>
          <h2 id="approver-key-title" className="section-title">
            Signing for someone?
          </h2>
          <p>Share only your public payment key hash with the sponsor. Never share your recovery phrase or signing key.</p>
        </div>
        <div className="row-actions">
          {session.paymentKeyHash ? (
            <CopyButton value={session.paymentKeyHash} label="Copy public key hash" />
          ) : null}
          <a className="link" href="#/cosign">
            Review a launch, payment or refund
          </a>
        </div>
      </section>
    </section>
  );
}
