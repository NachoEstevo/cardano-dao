import { useMemo, useState } from "react";
import type { LiveCampaign } from "cardao-build-off-chain";

import type { ProviderPlan } from "../chain/config";
import { workedReceiptLink } from "../chain/campaignLink";
import type { ResolvedProtocolState, SessionProtocolOverride } from "../chain/protocol";
import { useLiveCampaigns } from "../chain/useLiveCampaigns";
import { useNow } from "../chain/useNow";
import { CampaignCard, computeCampaignOverview, type CampaignStageSummary } from "../components/CampaignCard";
import { ChainProblem, PlotsLoading } from "../components/ChainState";
import { Empty } from "../components/Empty";
import { ProtocolConfigPanel } from "../components/ProtocolConfigPanel";
import type { MappedError } from "../wallet/errors";

export interface CampaignsListViewProps {
  readonly providerPlan: ProviderPlan;
  readonly protocolState: ResolvedProtocolState;
  readonly protocolOverride: SessionProtocolOverride | null;
  readonly onApplyProtocolOverride: (override: SessionProtocolOverride | null) => void;
  readonly runtimeProviderKey?: string;
  readonly onApplyProviderKey?: (key: string) => void;
  /** Optional pre-loaded list for deterministic testing without live network calls. */
  readonly initialCampaigns?: readonly LiveCampaign[];
  /** Optional pre-loaded error for deterministic outage testing. */
  readonly initialError?: MappedError | null;
  /** Optional deployment-featured campaign IDs shown above open community campaigns. */
  readonly featuredCampaignIds?: readonly string[];
  /** Optional clock override in POSIX ms (defaults to Date.now()). */
  readonly nowMs?: number;
}

type StageKind = CampaignStageSummary["kind"];

/** In the order people look for them: what they can fund, what is under way, what is closing. */
const STAGES: readonly { readonly id: StageKind; readonly label: string }[] = [
  { id: "funding", label: "Funding" },
  { id: "active", label: "Building" },
  { id: "refund-due", label: "Refund due" },
  { id: "completed", label: "Built" },
];

export function CampaignsListView({
  providerPlan,
  protocolState,
  protocolOverride,
  onApplyProtocolOverride,
  runtimeProviderKey,
  onApplyProviderKey,
  initialCampaigns,
  initialError,
  featuredCampaignIds,
  nowMs,
}: CampaignsListViewProps) {
  const now = useNow(nowMs);
  const preloaded = initialCampaigns !== undefined || initialError !== undefined;
  const { result, loading, refreshing, refresh } = useLiveCampaigns(
    providerPlan,
    protocolState,
    !preloaded,
  );
  const campaigns = initialCampaigns ?? (result?.status === "ready" ? result.data : []);
  const error = initialError ?? (result?.status === "error" ? result.error : null);
  const [chosenStage, setChosenStage] = useState<StageKind | null>(null);

  const featured = useMemo(
    () => new Set((featuredCampaignIds ?? []).map((id) => id.trim().toLowerCase())),
    [featuredCampaignIds],
  );
  const listed = campaigns
    .map((live) => ({
      live,
      stage: computeCampaignOverview(live.campaign, now).stage.kind,
      isFeatured: featured.has(live.id.toLowerCase()),
    }))
    .sort(
      (a, b) =>
        Number(b.isFeatured) - Number(a.isFeatured) ||
        STAGES.findIndex(({ id }) => id === a.stage) - STAGES.findIndex(({ id }) => id === b.stage),
    );
  const stages = STAGES.filter(({ id }) => listed.some((item) => item.stage === id));
  // A stage can empty out while it is selected.
  const stage = stages.some(({ id }) => id === chosenStage) ? chosenStage : null;
  const shown = stage === null ? listed : listed.filter((item) => item.stage === stage);

  return (
    <section className="container page" aria-labelledby="campaigns-title">
      <header className="page__head">
        <h1 id="campaigns-title" className="page__title">
          Explore
        </h1>
        {providerPlan.network === "preprod" && providerPlan.kind !== "devnet" ? (
          <div className="row-actions">
            <a className="link" href="#/history">Project history</a>
            <a className="link" href="#/ventures">Back a project and share sales</a>
            <a className="link" href="#/clubs">Explore backer clubs</a>
            <a className="link" href="#/treasuries">Member treasuries</a>
          </div>
        ) : null}
        {error === null && stages.length > 1 ? (
          <div className="filter-bar" role="group" aria-label="Filter campaigns by stage">
            {[{ id: null, label: "All" }, ...stages].map(({ id, label }) => (
              <button
                key={label}
                type="button"
                className="filter"
                aria-pressed={stage === id}
                onClick={() => setChosenStage(id)}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}
      </header>

      {protocolState.status === "loading" || loading ? (
        <PlotsLoading />
      ) : protocolState.status !== "ready" || error ? (
        <ChainProblem
          protocolState={protocolState}
          error={error}
          onRetry={() => void refresh()}
          retrying={refreshing}
        />
      ) : listed.length === 0 ? (
        <Empty
          title="No live campaigns on chain"
          action={
            <a className="btn btn--primary btn--md" href="#/create">
              Create a campaign
            </a>
          }
        >
          <a className="link" href={workedReceiptLink(protocolState)}>View a closed campaign on Preprod</a>
        </Empty>
      ) : (
        <>
          <p className="sr-only" role="status">
            Showing {shown.length} of {listed.length} {listed.length === 1 ? "campaign" : "campaigns"}.
          </p>
          <div className="plots">
            {shown.map(({ live, isFeatured }) => (
              <CampaignCard
                key={live.id}
                live={live}
                network={providerPlan.network}
                nowMs={now}
                featured={isFeatured}
              />
            ))}
          </div>
          <p className="page__note">Anyone can open a campaign. Check who runs it before you pay.</p>
        </>
      )}

      <ProtocolConfigPanel
        protocolState={protocolState}
        override={protocolOverride}
        onApplyOverride={onApplyProtocolOverride}
        providerPlan={providerPlan}
        runtimeProviderKey={runtimeProviderKey}
        onApplyProviderKey={onApplyProviderKey}
      />
    </section>
  );
}
