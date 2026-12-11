import type { ChainTipSnapshot } from "../chain/provider";
import { Icon } from "../ui";

export interface SiteFooterProps {
  readonly network: string;
  readonly tip: ChainTipSnapshot | null;
  readonly loading: boolean;
  readonly onRetry: () => void;
}

export function SiteFooter({ network, tip, loading, onRetry }: SiteFooterProps) {
  const height = tip?.height?.toLocaleString("en-US");

  return (
    <footer className="site-footer">
      <div className="container site-footer__inner">
        <span className="site-footer__chain tabular" role="status">
          <Icon icon={loading ? "clock" : tip ? "check" : "alert"} size={16} />
          {loading
            ? `Connecting to ${network}`
            : tip
              ? `${network}${height ? `, block ${height}` : ""}${tip.isStale ? " (delayed)" : ""}`
              : `${network} is not answering`}
        </span>
        {!loading && !tip ? (
          <button type="button" className="link" onClick={onRetry}>
            Try again
          </button>
        ) : null}
        <span>Test ada only. The contracts are unaudited.</span>
      </div>
    </footer>
  );
}
