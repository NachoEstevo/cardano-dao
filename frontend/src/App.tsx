import { useCallback, useEffect, useMemo, useState } from "react";

import { getActiveProviderPlan } from "./chain/config";
import { formatAda, shortenAddress, shortenHash } from "./chain/format";
import { fetchChainTip, type ChainTipSnapshot } from "./chain/provider";
import { NetworkWorkbench } from "./components/NetworkWorkbench";
import { WalletDialog } from "./components/WalletDialog";
import { WorkedExampleSection } from "./components/WorkedExampleSection";
import { Button, Card, Notice } from "./ui";
import { mapChainError, type MappedError } from "./wallet/errors";
import { useWallet } from "./wallet/useWallet";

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

const STEPS = [
  {
    number: "1",
    title: "Sponsor fixes the terms",
    body: "A sponsor opens the campaign with up to four milestones, deadlines, a technical reserve, and 1 to 5 named approvers. Once minted, terms cannot be edited.",
  },
  {
    number: "2",
    title: "Contributors buy units",
    body: "Anyone buys units before the funding deadline. All pooled ADA stays inside the single campaign output on chain.",
  },
  {
    number: "3",
    title: "Approvers release milestones",
    body: "After funding completes, a quorum of approvers signs each delivery payout. A 2% protocol fee comes out of developer payouts and never out of refunds.",
  },
  {
    number: "4",
    title: "Anyone triggers a due refund",
    body: "If funding falls short or a milestone deadline passes unpaid, anyone can submit one transaction that returns every contributor's unspent share.",
  },
] as const;

export function App() {
  const [theme, setTheme] = useState<ThemeChoice>(() => readInitialTheme());
  const [runtimeDemeterKey, setRuntimeDemeterKey] = useState("");
  const [walletDialogOpen, setWalletDialogOpen] = useState(false);

  const providerPlan = useMemo(
    () => getActiveProviderPlan(runtimeDemeterKey),
    [runtimeDemeterKey],
  );

  const wallet = useWallet(providerPlan.network);

  const [tip, setTip] = useState<ChainTipSnapshot | null>(null);
  const [tipLoading, setTipLoading] = useState(true);
  const [tipError, setTipError] = useState<MappedError | null>(null);

  const loadTip = useCallback(async () => {
    setTipLoading(true);
    setTipError(null);
    try {
      const latest = await fetchChainTip(providerPlan);
      setTip(latest);
    } catch (err) {
      setTip(null);
      setTipError(mapChainError(err));
    } finally {
      setTipLoading(false);
    }
  }, [providerPlan]);

  useEffect(() => {
    void loadTip();
  }, [loadTip]);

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

  return (
    <>
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <header className="site-header">
        <div className="container site-header__inner">
          <a href="#top" className="site-brand">
            Cardao Build
          </a>

          <nav className="site-nav" aria-label="Primary navigation">
            <a href="#how-it-works">How it works</a>
            <a href="#worked-example">Worked example</a>
            <a href="#network">Network</a>
          </nav>

          <div className="site-header__actions">
            <Button
              variant="ghost"
              size="sm"
              onClick={toggleTheme}
              aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"}
            >
              {isDark ? "Light" : "Dark"}
            </Button>

            <Button
              variant={wallet.session ? "secondary" : "primary"}
              size="sm"
              pill
              onClick={() => setWalletDialogOpen(true)}
            >
              {wallet.session
                ? `${wallet.session.walletName} (${formatAda(wallet.session.balanceLovelace, {
                    maxDecimals: 1,
                    unit: wallet.session.networkId === 1 ? "ADA" : "tADA",
                  })})`
                : "Connect wallet"}
            </Button>
          </div>
        </div>
      </header>

      <main id="main-content">
        {wallet.session?.isMainnetWarning ? (
          <div className="container" style={{ paddingTop: "var(--space-4)" }}>
            <Notice
              tone="danger"
              title="Connected wallet is on Cardano Mainnet"
              action={
                <Button variant="secondary" size="sm" onClick={() => setWalletDialogOpen(true)}>
                  Wallet settings
                </Button>
              }
            >
              Cardao Build runs on Cardano Preprod test funds only. Switch your wallet extension to
              Preprod before signing any transaction.
            </Notice>
          </div>
        ) : null}

        <section id="top" className="hero" aria-labelledby="hero-title">
          <div className="container hero__grid">
            <div className="hero__copy">
              <h1 id="hero-title" className="hero__title">
                Milestone crowdfunding for Cardano communities
              </h1>
              <p className="hero__lede">
                Pool ADA together to hire a developer across fixed milestones. Named approvers
                release each delivery with their signatures, and anyone can trigger a proportional
                refund if a deadline passes unpaid.
              </p>
              <div className="hero__actions">
                <Button
                  variant="primary"
                  size="lg"
                  pill
                  onClick={() => setWalletDialogOpen(true)}
                >
                  {wallet.session
                    ? `Wallet: ${shortenAddress(wallet.session.address, 10, 6)}`
                    : "Connect wallet"}
                </Button>
                <a className="btn btn--secondary btn--lg btn--pill" href="#worked-example">
                  See worked example
                </a>
              </div>
              <p className="hero__caveat">
                Preprod testnet only. Unaudited protocol in development. No live campaigns are
                deployed on chain yet.
              </p>
            </div>

            <Card
              title="Live chain connection"
              subtitle={networkDisplay}
              action={
                <Button variant="ghost" size="sm" onClick={() => void loadTip()} loading={tipLoading}>
                  Refresh
                </Button>
              }
            >
              <dl className="kv-list">
                <dt>Status</dt>
                <dd>
                  {tipLoading ? (
                    <span className="status-text status-text--muted">Checking endpoint...</span>
                  ) : tip ? (
                    <span className="status-text status-text--ok">Connected and reading</span>
                  ) : (
                    <span className="status-text status-text--danger">Endpoint unreachable</span>
                  )}
                </dd>
                <dt>Provider</dt>
                <dd>{providerPlan.label}</dd>
                <dt>Latest block</dt>
                <dd className="tabular">
                  {tip?.height != null
                    ? `#${tip.height.toLocaleString("en-US")}`
                    : tipLoading
                      ? "Loading..."
                      : "Unavailable"}
                </dd>
                <dt>Epoch / slot</dt>
                <dd className="tabular">
                  {tip?.epoch != null && tip?.slot != null
                    ? `Epoch ${tip.epoch}, slot ${tip.slot.toLocaleString("en-US")}`
                    : tipLoading
                      ? "Loading..."
                      : "Unavailable"}
                </dd>
                <dt>Block hash</dt>
                <dd className="mono">
                  {tip?.blockHash ? shortenHash(tip.blockHash, 10, 8) : "Unavailable"}
                </dd>
              </dl>
            </Card>
          </div>
        </section>

        <section id="how-it-works" className="section" aria-labelledby="how-it-works-title">
          <div className="container">
            <header className="section__header">
              <h2 id="how-it-works-title" className="section__title">
                How a campaign moves funds
              </h2>
              <p className="section__subtitle">
                One validator script mints the campaign token and guards the pooled ADA. Nobody can
                change the terms, redirect a payout, or block a refund that is due.
              </p>
            </header>

            <div className="steps-grid">
              {STEPS.map((step) => (
                <article key={step.number} className="step-cell">
                  <span className="step-cell__num">Step {step.number}</span>
                  <h3 className="step-cell__title">{step.title}</h3>
                  <p className="step-cell__body">{step.body}</p>
                </article>
              ))}
            </div>

            <p className="limits-note">
              <strong>What the contract cannot check:</strong> approvers decide whether a delivery
              meets the brief. The validator prevents the developer from being listed as an
              approver, enforces the exact payout schedule, and guarantees proportional refunds
              after any missed deadline.
            </p>
          </div>
        </section>

        <WorkedExampleSection />

        <NetworkWorkbench
          providerPlan={providerPlan}
          tip={tip}
          tipLoading={tipLoading}
          tipError={tipError}
          onRefreshTip={() => void loadTip()}
          runtimeDemeterKey={runtimeDemeterKey}
          onApplyDemeterKey={setRuntimeDemeterKey}
          wallet={wallet}
          onOpenWalletDialog={() => setWalletDialogOpen(true)}
        />
      </main>

      <footer className="site-footer">
        <div className="container site-footer__inner">
          <span>Cardao Build</span>
          <span>Preprod test funds only. Unaudited contracts. Specification in spec/campaign.md.</span>
        </div>
      </footer>

      <WalletDialog
        open={walletDialogOpen}
        onClose={() => setWalletDialogOpen(false)}
        wallet={wallet}
        expectedNetwork={providerPlan.network}
      />
    </>
  );
}
