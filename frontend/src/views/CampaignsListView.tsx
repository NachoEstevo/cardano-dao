import { useCallback, useEffect, useMemo, useState } from "react";
import type { LiveCampaign } from "cardao-build-off-chain";

import type { ProviderPlan } from "../chain/config";
import {
  fetchLiveCampaigns,
  type ResolvedProtocolState,
  type SessionProtocolOverride,
} from "../chain/protocol";
import { CampaignCard, computeCampaignOverview, type CampaignStageSummary } from "../components/CampaignCard";
import { ProtocolConfigPanel } from "../components/ProtocolConfigPanel";
import { Button, Notice } from "../ui";
import { mapChainError, type MappedError } from "../wallet/errors";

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

type StageFilter = "all" | CampaignStageSummary["kind"];

const STAGE_FILTERS: readonly { readonly id: StageFilter; readonly label: string }[] = [
  { id: "all", label: "All" },
  { id: "funding", label: "Funding" },
  { id: "active", label: "Active" },
  { id: "refund-due", label: "Refund due" },
  { id: "completed", label: "Completed" },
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
  const [campaigns, setCampaigns] = useState<readonly LiveCampaign[]>(initialCampaigns ?? []);
  const [loading, setLoading] = useState(
    initialCampaigns === undefined && initialError === undefined && protocolState.status === "ready",
  );
  const [error, setError] = useState<MappedError | null>(initialError ?? null);
  const [filter, setFilter] = useState<StageFilter>("all");
  const clockMs = nowMs ?? Date.now();

  const loadCampaigns = useCallback(async () => {
    if (protocolState.status !== "ready") return;
    setLoading(true);
    setError(null);
    try {
      const list = await fetchLiveCampaigns(providerPlan, protocolState.protocol);
      setCampaigns(list);
    } catch (err) {
      setCampaigns([]);
      setError(mapChainError(err));
    } finally {
      setLoading(false);
    }
  }, [providerPlan, protocolState]);

  useEffect(() => {
    if (initialError !== undefined) {
      setCampaigns([]);
      setLoading(false);
      setError(initialError);
      return;
    }
    if (initialCampaigns !== undefined) {
      setCampaigns(initialCampaigns);
      setLoading(false);
      setError(null);
      return;
    }
    if (protocolState.status === "ready") {
      void loadCampaigns();
    } else {
      setCampaigns([]);
      setLoading(false);
      setError(null);
    }
  }, [initialCampaigns, initialError, protocolState, loadCampaigns]);

  const featuredSet = useMemo(() => {
    return new Set((featuredCampaignIds ?? []).map((id) => id.trim().toLowerCase()).filter(Boolean));
  }, [featuredCampaignIds]);

  const counts = useMemo(() => {
    const map: Record<StageFilter, number> = {
      all: campaigns.length,
      funding: 0,
      active: 0,
      "refund-due": 0,
      completed: 0,
    };
    for (const live of campaigns) {
      const overview = computeCampaignOverview(live.campaign, clockMs);
      map[overview.stage.kind] += 1;
    }
    return map;
  }, [campaigns, clockMs]);

  const filtered = useMemo(() => {
    const baseList =
      filter === "all"
        ? campaigns
        : campaigns.filter(
            (live) => computeCampaignOverview(live.campaign, clockMs).stage.kind === filter,
          );
    if (featuredSet.size === 0) return baseList;
    return [...baseList].sort((a, b) => {
      const aFeat = featuredSet.has(a.id.toLowerCase()) ? 0 : 1;
      const bFeat = featuredSet.has(b.id.toLowerCase()) ? 0 : 1;
      return aFeat - bFeat;
    });
  }, [campaigns, filter, clockMs, featuredSet]);

  return (
    <section className="section page-section" aria-labelledby="campaigns-title">
      <div className="container stack-lg">
        <header className="page-header">
          <div className="page-header__copy">
            <h1 id="campaigns-title" className="page-header__title">
              Live campaigns
            </h1>
            <p className="page-header__subtitle">
              Unspent campaign outputs read directly from Cardano {providerPlan.network} via{" "}
              {providerPlan.label}. No off-chain database or placeholder entries.
            </p>
          </div>
          <div className="row-actions">
            {protocolState.status === "ready" ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void loadCampaigns()}
                loading={loading}
              >
                Refresh list
              </Button>
            ) : null}
            <a className="btn btn--primary btn--sm" href="#/create">
              Create campaign
            </a>
          </div>
        </header>

        <ProtocolConfigPanel
          protocolState={protocolState}
          override={protocolOverride}
          onApplyOverride={onApplyProtocolOverride}
          providerPlan={providerPlan}
          runtimeProviderKey={runtimeProviderKey}
          onApplyProviderKey={onApplyProviderKey}
        />

        {protocolState.status === "undeployed" ? (
          <Notice
            tone="info"
            title="Preprod deployment pending"
            action={
              <a className="btn btn--secondary btn--sm" href="#worked-example">
                Inspect worked example
              </a>
            }
          >
            <p>
              No public campaign script is recorded on {protocolState.network} yet. To test against
              a local devnet or test deployment, paste your Settings deployment JSON above.
            </p>
          </Notice>
        ) : protocolState.status === "missing-blueprint" ? (
          <Notice tone="warning" title="Compiled blueprint required">
            <p>{protocolState.message}</p>
          </Notice>
        ) : protocolState.status === "error" ? (
          <Notice tone="danger" title="Unable to resolve campaign protocol">
            <p>{protocolState.message}</p>
          </Notice>
        ) : protocolState.status === "loading" ? (
          <Notice tone="info" title="Loading protocol configuration">
            Resolving Settings deployment and checking compiled campaign blueprint...
          </Notice>
        ) : (
          <div className="stack-md">
            {loading ? (
              <Notice tone="info" title="Reading live campaigns from chain">
                Querying unspent outputs at {protocolState.protocol.address}...
              </Notice>
            ) : error ? (
              <Notice
                tone="danger"
                title={error.title}
                action={
                  <Button variant="secondary" size="sm" onClick={() => void loadCampaigns()}>
                    Retry
                  </Button>
                }
              >
                <div className="stack-sm">
                  <p>
                    Could not load live campaigns from {providerPlan.label}. Live campaign count is
                    unavailable until the chain query succeeds.
                  </p>
                  <p>{error.message}</p>
                  <p>{error.action}</p>
                </div>
              </Notice>
            ) : (
              <>
                <div className="filter-bar" role="group" aria-label="Filter campaigns by stage">
                  {STAGE_FILTERS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="filter-chip"
                      aria-pressed={filter === item.id}
                      onClick={() => setFilter(item.id)}
                    >
                      {item.label} <span className="tabular">({counts[item.id]})</span>
                    </button>
                  ))}
                </div>

                {campaigns.length === 0 ? (
                  <Notice
                    tone="info"
                    title="No live campaigns on chain"
                    action={
                      <a className="btn btn--primary btn--sm" href="#/create">
                        Create the first campaign
                      </a>
                    }
                  >
                    Zero unspent campaign outputs exist at this protocol address right now.
                    Campaigns that have already completed or refunded are closed and no longer hold
                    a live token.
                  </Notice>
                ) : filtered.length === 0 ? (
                  <Notice tone="info" title="No campaigns match this filter">
                    Switch back to All to see all {campaigns.length} live{" "}
                    {campaigns.length === 1 ? "campaign" : "campaigns"}.
                  </Notice>
                ) : (
                  <div className="stack-sm">
                    <p className="field__hint">
                      Anyone can mint a campaign at this open script address. Verify campaign IDs,
                      addresses, and terms on chain before contributing.
                    </p>
                    <div className="campaigns-grid">
                      {filtered.map((live) => (
                        <CampaignCard
                          key={live.id}
                          live={live}
                          network={providerPlan.network}
                          nowMs={clockMs}
                          featured={featuredSet.has(live.id.toLowerCase())}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
