import { formatAdaNumber } from "../chain/format";
import { Button, Icon, type IconName } from "../ui";
import type { UseWalletResult } from "../wallet/useWallet";
import { Avatar } from "./Avatar";
import { BrandMark } from "./BrandMark";

const SECTIONS: readonly {
  readonly id: string;
  readonly label: string;
  readonly href: string;
  readonly icon: IconName;
}[] = [
  { id: "campaigns", label: "Explore", href: "#/campaigns", icon: "compass" },
  { id: "create", label: "Create", href: "#/create", icon: "plus" },
  { id: "dashboard", label: "Dashboard", href: "#/dashboard", icon: "desk" },
];

export interface SiteHeaderProps {
  /** Section that the current page belongs to. */
  readonly current: string;
  /** Sit on top of the picture that opens the page. */
  readonly over: boolean;
  readonly wallet: UseWalletResult;
  readonly isDark: boolean;
  readonly onToggleTheme: () => void;
  readonly onOpenWallet: () => void;
}

export function SiteHeader({
  current,
  over,
  wallet,
  isDark,
  onToggleTheme,
  onOpenWallet,
}: SiteHeaderProps) {
  const { session } = wallet;

  return (
    <header className={over ? "site-header site-header--over" : "site-header"}>
      <div className="container site-header__inner">
        <a href="#/" className="site-brand">
          <BrandMark />
          Cardao Build
        </a>

        <nav className="site-nav" aria-label="Primary navigation">
          {SECTIONS.map(({ id, label, href }) => (
            <a key={id} href={href} aria-current={current === id ? "page" : undefined}>
              {label}
            </a>
          ))}
        </nav>

        <div className="site-header__actions">
          <Button
            variant="ghost"
            size="sm"
            className="btn--icon"
            onClick={onToggleTheme}
            aria-label={isDark ? "Switch to day" : "Switch to night"}
            title={isDark ? "Switch to day" : "Switch to night"}
          >
            <Icon icon={isDark ? "sun" : "moon"} size={20} />
          </Button>

          {session ? (
            <Button
              variant="ghost"
              size="sm"
              className="wallet-trigger"
              onClick={onOpenWallet}
              aria-label={`${session.walletName} wallet`}
            >
              <Avatar seed={session.address} size={28} />
              <span className="wallet-trigger__label tabular">
                {session.balanceReadError ? (
                  session.walletName
                ) : (
                  <>
                    {formatAdaNumber(session.balanceLovelace, 0)}
                    <span className="site-header__wide">
                      {session.networkId === 1 ? " ADA" : " tADA"}
                    </span>
                  </>
                )}
              </span>
            </Button>
          ) : (
            <Button variant="secondary" size="sm" onClick={onOpenWallet}>
              <span>
                Connect<span className="site-header__wide"> wallet</span>
              </span>
            </Button>
          )}
        </div>
      </div>
    </header>
  );
}

/** Navigation for phones, within reach of the thumb. */
export function TabBar({ current }: { readonly current: string }) {
  return (
    <nav className="tab-bar" aria-label="Sections">
      {SECTIONS.map(({ id, label, href, icon }) => (
        <a key={id} href={href} aria-current={current === id ? "page" : undefined}>
          <span className="tab-bar__icon">
            <Icon icon={icon} size={21} />
          </span>
          {label}
        </a>
      ))}
    </nav>
  );
}
