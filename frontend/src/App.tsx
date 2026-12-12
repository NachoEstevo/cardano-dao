import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { getActiveProviderPlan } from "./chain/config";
import {
  loadSessionProtocolOverride,
  resolveProtocolState,
  saveSessionProtocolOverride,
  type ResolvedProtocolState,
  type SessionProtocolOverride,
} from "./chain/protocol";
import { fetchChainTip, type ChainTipSnapshot } from "./chain/provider";
import { Empty } from "./components/Empty";
import { SiteFooter } from "./components/SiteFooter";
import { SiteHeader, TabBar } from "./components/SiteHeader";
import { WalletDialog } from "./components/WalletDialog";
import { useHashRoute, type AppRoute } from "./router";
import { Button, Notice } from "./ui";
import { CampaignsListView } from "./views/CampaignsListView";
import { DashboardView } from "./views/DashboardView";
import { HomeView } from "./views/HomeView";
import { useWallet } from "./wallet/useWallet";

// Keep the transaction forms and receipt readers out of the public landing page.
const CampaignDetailView = lazy(() => import("./views/CampaignDetailView").then(m => ({ default: m.CampaignDetailView })));
const ClubsView = lazy(() => import("./views/ClubsView").then(m => ({ default: m.ClubsView })));
const VenturesView = lazy(() => import("./views/VenturesView").then(m => ({ default: m.VenturesView })));
const TreasuriesView = lazy(() => import("./views/TreasuriesView").then(m => ({ default: m.TreasuriesView })));
const HistoryView = lazy(() => import("./views/HistoryView").then(m => ({ default: m.HistoryView })));
const CosignView = lazy(() => import("./views/CosignView").then(m => ({ default: m.CosignView })));
const CreateCampaignView = lazy(() => import("./views/CreateCampaignView").then(m => ({ default: m.CreateCampaignView })));

type ThemeChoice = "system" | "light" | "dark";

const THEME_STORAGE_KEY = "cardao.build.theme";

function readInitialTheme(): ThemeChoice {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark" || saved === "system") return saved;
  } catch {
    // Ignore storage restrictions.
  }
  return "system";
}

function resolveEffectiveDark(choice: ThemeChoice): boolean {
  if (choice === "dark") return true;
  if (choice === "light") return false;
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  );
}

export function getRouteDocumentTitle(route: AppRoute): string {
  switch (route.kind) {
    case "home":
      return "Cardao Build | Milestone crowdfunding on Cardano Preprod";
    case "campaigns":
      return "Live campaigns | Cardao Build";
    case "campaign":
      return "Campaign detail | Cardao Build";
    case "history":
      return "Project history | Cardao Build";
    case "clubs":
    case "club":
      return "Backer clubs | Cardao Build";
    case "venture":
    case "ventures":
      return "Backer projects | Cardao Build";
    case "new-venture":
      return "Start a backer project | Cardao Build";
    case "treasuries":
    case "treasury":
      return "Member treasuries | Cardao Build";
    case "new-treasury":
      return "Start a treasury | Cardao Build";
    case "create":
      return "Create a campaign | Cardao Build";
    case "dashboard":
      return "Dashboard | Cardao Build";
    case "cosign":
      return "Inspect a campaign transaction | Cardao Build";
    case "not-found":
      return "Route not found | Cardao Build";
  }
}

export function App() {
  const { route } = useHashRoute();
  const [theme, setTheme] = useState<ThemeChoice>(() => readInitialTheme());
  const [runtimeDemeterKey, setRuntimeDemeterKey] = useState("");
  const [walletDialogOpen, setWalletDialogOpen] = useState(false);
  const [homeReachedCampaigns, setHomeReachedCampaigns] = useState(false);
  const [protocolOverride, setProtocolOverride] = useState<SessionProtocolOverride | null>(() =>
    loadSessionProtocolOverride(),
  );

  const providerPlan = useMemo(
    () => getActiveProviderPlan(runtimeDemeterKey),
    [runtimeDemeterKey],
  );

  const wallet = useWallet(providerPlan.network, providerPlan);

  const [tip, setTip] = useState<ChainTipSnapshot | null>(null);
  const [tipLoading, setTipLoading] = useState(true);
  const tipAbortRef = useRef<AbortController | null>(null);

  const [protocolState, setProtocolState] = useState<ResolvedProtocolState>({
    status: "loading",
    network: providerPlan.network,
  });

  const handleApplyProtocolOverride = useCallback((next: SessionProtocolOverride | null) => {
    setProtocolState({ status: "loading", network: providerPlan.network });
    setProtocolOverride(next);
    saveSessionProtocolOverride(next);
  }, [providerPlan.network]);

  const loadTip = useCallback(async () => {
    tipAbortRef.current?.abort();
    const controller = new AbortController();
    tipAbortRef.current = controller;

    setTip(null);
    setTipLoading(true);
    try {
      const latest = await fetchChainTip(providerPlan, fetch, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setTip(latest);
    } catch {
      // Keep the connection unavailable until a fresh tip can be read.
    } finally {
      if (!controller.signal.aborted) {
        setTipLoading(false);
      }
    }
  }, [providerPlan]);

  useEffect(() => {
    void loadTip();
    return () => {
      tipAbortRef.current?.abort();
    };
  }, [loadTip]);

  // Resolve the protocol only for pages that use it, so the first paint of the
  // landing page never downloads MeshJS.
  const needsProtocol =
    route.kind === "home" ? homeReachedCampaigns : route.kind !== "not-found";
  const handleReachCampaigns = useCallback(() => setHomeReachedCampaigns(true), []);

  useEffect(() => {
    if (!needsProtocol) return;
    let cancelled = false;
    setProtocolState({ status: "loading", network: providerPlan.network });
    void resolveProtocolState({
      network: providerPlan.network,
      devnet: providerPlan.kind === "devnet",
      override: protocolOverride,
    }).then((resolved) => {
      if (!cancelled) {
        setProtocolState(resolved);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [needsProtocol, providerPlan.kind, providerPlan.network, protocolOverride]);

  const mainRef = useRef<HTMLElement | null>(null);
  const previousRouteKeyRef = useRef<string | null>(null);

  const routeKey =
    route.kind === "home"
      ? `home:${route.section ?? ""}`
      : route.kind === "campaign" || route.kind === "club" || route.kind === "venture" || route.kind === "treasury"
        ? `${route.kind}:${route.id}`
        : route.kind === "new-treasury"
          ? `new-treasury:${route.clubId ?? ""}`
        : route.kind === "history"
          ? `history:${route.developer ?? ""}`
        : route.kind === "cosign"
          ? `cosign:${route.fragment ?? ""}`
          : route.kind === "not-found"
            ? `not-found:${route.path}`
            : route.kind;

  useEffect(() => {
    document.title = getRouteDocumentTitle(route);
    const isInitialMount = previousRouteKeyRef.current === null;
    const routeChanged = previousRouteKeyRef.current !== routeKey;
    previousRouteKeyRef.current = routeKey;

    if (route.kind === "home" && route.section) {
      const target = document.getElementById(route.section);
      if (target) {
        target.scrollIntoView();
        if (!isInitialMount && target instanceof HTMLElement) {
          target.focus({ preventScroll: true });
        }
      }
      return;
    }

    if (!isInitialMount && routeChanged) {
      window.scrollTo(0, 0);
      mainRef.current?.focus({ preventScroll: true });
    }
  }, [route, routeKey]);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") {
      root.removeAttribute("data-theme");
    } else {
      root.setAttribute("data-theme", theme);
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage restrictions.
    }
  }, [theme]);

  const isDark = resolveEffectiveDark(theme);
  const toggleTheme = () => {
    setTheme(isDark ? "light" : "dark");
  };

  const networkDisplay =
    providerPlan.kind === "devnet"
      ? `Local devnet (${providerPlan.network})`
      : `Cardano ${providerPlan.network.charAt(0).toUpperCase()}${providerPlan.network.slice(1)}`;

  const section = ["campaign", "club", "clubs", "history", "ventures", "venture", "new-venture",
    "treasuries", "treasury", "new-treasury"].includes(route.kind) ? "campaigns" : route.kind;
  const wrongNetwork = wallet.session?.isWrongNetwork === true;
  const openWalletDialog = useCallback(() => setWalletDialogOpen(true), []);
  // On a phone, the bottom of a campaign belongs to its own action.
  const showTabs = route.kind !== "campaign";

  return (
    <div className={showTabs ? "app app--tabs" : "app"}>
      <a
        className="skip-link"
        href="#main-content"
        onClick={(e) => {
          e.preventDefault();
          const main = mainRef.current ?? document.getElementById("main-content");
          if (main) {
            main.focus();
            main.scrollIntoView();
          }
        }}
      >
        Skip to main content
      </a>

      <SiteHeader
        current={section}
        over={route.kind === "home" && !wrongNetwork}
        wallet={wallet}
        isDark={isDark}
        onToggleTheme={toggleTheme}
        onOpenWallet={openWalletDialog}
      />

      <main id="main-content" ref={mainRef} tabIndex={-1}>
        {wallet.session?.isWrongNetwork ? (
          <div className="container">
            <Notice
              tone="danger"
              title={
                wallet.session.isMainnetWarning
                  ? "Your wallet is on Mainnet"
                  : wallet.session.networkCorroboration === "unverified"
                    ? "We could not verify the network of your wallet"
                    : "Your wallet is on another network"
              }
              action={
                <Button variant="secondary" size="sm" onClick={openWalletDialog}>
                  Open wallet
                </Button>
              }
            >
              {wallet.session.networkWarningDetail ??
                `Switch it to ${networkDisplay} and connect again. Cardao Build only uses test ada.`}
            </Notice>
          </div>
        ) : null}

        <Suspense fallback={<p className="container page" role="status">Loading page…</p>}>
        {route.kind === "home" ? (
          <HomeView
            providerPlan={providerPlan}
            protocolState={protocolState}
            onReachCampaigns={handleReachCampaigns}
          />
        ) : route.kind === "campaigns" ? (
          <CampaignsListView
            providerPlan={providerPlan}
            protocolState={protocolState}
            protocolOverride={protocolOverride}
            onApplyProtocolOverride={handleApplyProtocolOverride}
            runtimeProviderKey={runtimeDemeterKey}
            onApplyProviderKey={setRuntimeDemeterKey}
          />
        ) : route.kind === "history" ? (
          <HistoryView key={routeKey} developer={route.developer} plan={providerPlan} protocolState={protocolState} />
        ) : route.kind === "ventures" || route.kind === "venture" || route.kind === "new-venture" ? (
          <VenturesView key={routeKey} route={route} providerPlan={providerPlan}
            protocolState={protocolState} wallet={wallet} onOpenWalletDialog={openWalletDialog} />
        ) : route.kind === "treasuries" || route.kind === "treasury" || route.kind === "new-treasury" ? (
          <TreasuriesView key={routeKey} route={route} providerPlan={providerPlan}
            protocolState={protocolState} wallet={wallet} onOpenWalletDialog={openWalletDialog} />
        ) : route.kind === "clubs" || route.kind === "club" ? (
          <ClubsView
            key={routeKey}
            id={route.kind === "club" ? route.id : undefined}
            providerPlan={providerPlan}
            protocolState={protocolState}
            wallet={wallet}
            onOpenWalletDialog={openWalletDialog}
          />
        ) : route.kind === "campaign" ? (
          <CampaignDetailView
            key={route.id}
            campaignId={route.id}
            providerPlan={providerPlan}
            protocolState={protocolState}
            protocolOverride={protocolOverride}
            onApplyProtocolOverride={handleApplyProtocolOverride}
            runtimeProviderKey={runtimeDemeterKey}
            onApplyProviderKey={setRuntimeDemeterKey}
            wallet={wallet}
            onOpenWalletDialog={openWalletDialog}
          />
        ) : route.kind === "create" ? (
          <CreateCampaignView
            providerPlan={providerPlan}
            protocolState={protocolState}
            protocolOverride={protocolOverride}
            onApplyProtocolOverride={handleApplyProtocolOverride}
            runtimeProviderKey={runtimeDemeterKey}
            onApplyProviderKey={setRuntimeDemeterKey}
            wallet={wallet}
            onOpenWalletDialog={openWalletDialog}
          />
        ) : route.kind === "cosign" ? (
          <CosignView
            initialFragment={route.fragment}
            providerPlan={providerPlan}
            protocolState={protocolState}
            protocolOverride={protocolOverride}
            onApplyProtocolOverride={handleApplyProtocolOverride}
            runtimeProviderKey={runtimeDemeterKey}
            onApplyProviderKey={setRuntimeDemeterKey}
            wallet={wallet}
            onOpenWalletDialog={openWalletDialog}
          />
        ) : route.kind === "dashboard" ? (
          <DashboardView
            providerPlan={providerPlan}
            protocolState={protocolState}
            wallet={wallet}
            onOpenWalletDialog={openWalletDialog}
          />
        ) : (
          <section className="container page">
            <Empty
              headingLevel={1}
              title="Nothing is built here"
              action={
                <a className="btn btn--primary btn--md" href="#/campaigns">
                  Explore campaigns
                </a>
              }
            />
          </section>
        )}
        </Suspense>
      </main>

      <SiteFooter
        network={networkDisplay}
        tip={tip}
        loading={tipLoading}
        onRetry={() => void loadTip()}
      />

      {showTabs ? <TabBar current={section} /> : null}

      <WalletDialog
        open={walletDialogOpen}
        onClose={() => setWalletDialogOpen(false)}
        wallet={wallet}
        expectedNetwork={providerPlan.network}
      />
    </div>
  );
}
