import { useEffect, useRef } from "react";
import type { LiveCampaign } from "cardao-build-off-chain";

import type { ProviderPlan } from "../chain/config";
import { workedReceiptLink } from "../chain/campaignLink";
import type { ResolvedProtocolState } from "../chain/protocol";
import { useLiveCampaigns } from "../chain/useLiveCampaigns";
import { useNow } from "../chain/useNow";
import { CampaignCard, computeCampaignOverview } from "../components/CampaignCard";
import { City } from "../components/tower/City";
import { Sky } from "../components/tower/Scene";
import { Tower } from "../components/tower/Tower";
import type { TowerSpec } from "../components/tower/towerModel";
import { WorkedExampleSection } from "../components/WorkedExampleSection";

/** The same building at three moments. */
const BUILDING: TowerSpec = { seed: "quill", shares: [4, 3, 3], funded: 1, paid: 0 };
const STEPS: readonly { readonly title: string; readonly text: string; readonly spec: TowerSpec }[] = [
  {
    title: "Back it",
    text: "Your ada adds floors.",
    spec: { ...BUILDING, funded: 0.4, adding: 0.2 },
  },
  {
    title: "See it built",
    text: "Approvers pay for each finished part.",
    spec: { ...BUILDING, paid: 2 },
  },
  {
    title: "Or get it back",
    text: "Deadline missed? Anyone can refund everyone.",
    spec: { ...BUILDING, paid: 1, due: true },
  },
];

const MAX_LIVE = 3;

export interface HomeViewProps {
  readonly providerPlan: ProviderPlan;
  readonly protocolState: ResolvedProtocolState;
  /** The live campaigns came into view, so the chain libraries are worth loading. */
  readonly onReachCampaigns: () => void;
}

/** Campaigns open for contributions first, then the ones under way. */
function pickLive(campaigns: readonly LiveCampaign[], nowMs: number): readonly LiveCampaign[] {
  const rank = { funding: 0, active: 1, "refund-due": 2, completed: 3 } as const;
  const stage = (live: LiveCampaign) => computeCampaignOverview(live.campaign, nowMs).stage.kind;
  return [...campaigns].sort((a, b) => rank[stage(a)] - rank[stage(b)]).slice(0, MAX_LIVE);
}

function GoingUpNow({ providerPlan, protocolState }: Pick<HomeViewProps, "providerPlan" | "protocolState">) {
  const nowMs = useNow();
  const { result } = useLiveCampaigns(providerPlan, protocolState);
  const live = result?.status === "ready" ? pickLive(result.data, nowMs) : [];
  if (live.length === 0) return null;

  return (
    <section className="container live" aria-labelledby="live-title">
      <header className="page__head">
        <h2 id="live-title" className="page__title">
          Going up now
        </h2>
        <a className="link" href="#/campaigns">
          See all
        </a>
      </header>
      <div className="plots">
        {live.map((item) => (
          <CampaignCard key={item.id} live={item} network={providerPlan.network} nowMs={nowMs} />
        ))}
      </div>
    </section>
  );
}

export function HomeView({ providerPlan, protocolState, onReachCampaigns }: HomeViewProps) {
  const stepsRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const target = stepsRef.current;
    if (!target) return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      onReachCampaigns();
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [onReachCampaigns]);

  return (
    <>
      <section id="top" className="hero" aria-labelledby="hero-title">
        <Sky />
        <div className="container hero__inner">
          <div className="hero__copy">
            <h1 id="hero-title" className="hero__title">
              Fund what gets built.
            </h1>
            <p className="lede">Pay for work as it ships. Get back what is left if it stops.</p>
            <div className="hero__actions">
              <a className="btn btn--primary btn--lg" href={workedReceiptLink(protocolState)}>
                View a Preprod receipt
              </a>
              <a className="link" href="#worked-example">
                See worked example
              </a>
            </div>
          </div>
          <City className="hero__city" />
        </div>
      </section>

      <section
        id="how-it-works"
        ref={stepsRef}
        className="container"
        aria-label="How it works"
        tabIndex={-1}
      >
        <div className="steps">
          {STEPS.map(({ title, text, spec }) => (
            <article key={title} className="step">
              <Tower spec={spec} className="step__tower" />
              <h2 className="section-title">{title}</h2>
              <p>{text}</p>
            </article>
          ))}
        </div>
      </section>

      <GoingUpNow providerPlan={providerPlan} protocolState={protocolState} />

      <WorkedExampleSection receiptLink={workedReceiptLink(protocolState)} />
    </>
  );
}
