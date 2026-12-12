import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { LiveCampaign, LiveClub, LiveTreasury, LiveVenture } from "cardao-build-off-chain";

import type { ProviderPlan } from "../chain/config";
import { formatUtcDateTime, sanitizeOnChainText } from "../chain/format";
import type { MemberQuote, memberTransactions } from "../chain/pendingMember";
import { Button, isTxUnsettled, txBusyLabel, TxStatus, type TxLifecycleState, type TxReceipt } from "../ui";
import type { ConnectedWalletSession } from "../wallet/cip30";
import type { MappedError } from "../wallet/errors";
import type { UseWalletResult } from "../wallet/useWallet";

export interface MemberWalletProps<Protocol> {
  readonly protocol: Protocol;
  readonly providerPlan: ProviderPlan;
  readonly wallet: UseWalletResult;
  readonly onOpenWalletDialog: () => void;
  readonly onRefresh: () => void;
  readonly nowMs: number;
}

export function ReviewText({ value, rawHex }: { value: string; rawHex?: string }) {
  const text = sanitizeOnChainText(value);
  return (
    <>
      <bdi>{text}</bdi>
      {rawHex ? <p>Original bytes (invalid UTF-8) · {rawHex}</p> : null}
      {text !== value && <p>Control characters are hidden.</p>}
    </>
  );
}

type Transactions = ReturnType<typeof memberTransactions>;

function restoredState(record: ReturnType<Transactions["read"]>): TxLifecycleState {
  if (!record) return { phase: "idle" };
  return { phase: record.confirmed ? "confirmed" : "submission-uncertain", txHash: record.txHash };
}

/** No live output is required to check a hash, and no wallet action is safe here. */
export function MemberRecovery<Quote extends MemberQuote>({ transactions, unit, plan }: {
  transactions: Pick<ReturnType<typeof memberTransactions<Quote>>, "read" | "check">;
  unit: string;
  plan: ProviderPlan;
}) {
  const record = transactions.read(unit);
  const [result, report] = useState<TxLifecycleState>({ phase: "idle" });
  if (plan.kind === "devnet" || plan.network !== "preprod") return null;
  const state = "txHash" in result && (!record || (record.txHash === result.txHash && !record.confirmed))
    ? result : restoredState(record);
  if (state.phase === "idle") return null;
  const check = async () => {
    if (!isTxUnsettled(state)) return;
    report({ phase: "confirming", txHash: state.txHash, acknowledged: false });
    report(await transactions.check(unit, plan, state));
  };
  return (
    <div className="stack-sm">
      <TxStatus state={state} plan={plan} onCheck={check} />
      {record && !record.saved && <StorageWarning />}
    </div>
  );
}

function StorageWarning() {
  return <p role="alert">Tab storage is unavailable. Copy the transaction ID before reloading or closing this page.</p>;
}

/** The parent is keyed by unit. Preserve a pending payment across wallet or output changes. */
export function useMemberTransaction<Quote extends MemberQuote>(
  props: MemberWalletProps<Quote["protocol"]>,
  source: LiveCampaign | LiveClub | LiveTreasury | LiveVenture | null,
  transactions: ReturnType<typeof memberTransactions<Quote>>,
  build: (request: Quote["request"], session: ConnectedWalletSession) => Promise<Quote>,
  mapError: (error: unknown) => MappedError,
  renderReview: (quote: Quote) => ReactNode,
) {
  const { protocol, providerPlan, wallet, nowMs, onOpenWalletDialog, onRefresh } = props;
  const unit = source?.unit ?? "open";
  const output = source ? `${unit}:${source.utxo.input.txHash}#${source.utxo.input.outputIndex}` : null;
  const [record, setRecord] = useState(() => transactions.read(unit));
  const [state, report] = useState<TxLifecycleState>(() => restoredState(record));
  // Switching away and back also invalidates a previous review.
  const context = useMemo(() => ({ session: wallet.session, providerPlan, protocol, output }),
    [wallet.session, providerPlan, protocol, output]);
  const [reviewed, setReviewed] = useState<{ quote: Quote; context: typeof context } | null>(null);
  const quote = reviewed?.quote;
  const pending = useRef(false);
  const active = useRef<typeof context | null>(null);
  useLayoutEffect(() => {
    active.current = context;
    return () => { active.current = null; };
  }, [context]);

  const preprod = providerPlan.kind !== "devnet" && providerPlan.network === "preprod";
  const busy = txBusyLabel(state) !== null || state.phase === "signed";
  const review = !!quote && state.phase === "idle";
  const sameOutput = reviewed?.context.output === output;
  const recovered = !quote && state.phase === "confirmed";
  const locked = busy || review || recovered || (state.phase === "confirmed" && (sameOutput || !!record?.settlement)) || isTxUnsettled(state);
  const reviewRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (review) reviewRef.current?.focus();
  }, [review]);

  const run = async (work: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    report({ phase: "building", label: "Checking the latest Preprod block and wallet." });
    try {
      await work();
    } catch (error) {
      setReviewed(null);
      const previous = transactions.read(unit);
      if (previous) {
        setRecord(previous);
        report(restoredState(previous));
        return;
      }
      const mapped = mapError(error);
      report({ phase: "failed", error: mapped });
      if (mapped.kind === "stale-utxo" && active.current) onRefresh();
    } finally {
      pending.current = false;
    }
  };

  const prepare = (request: () => Quote["request"]) => {
    if (locked) return;
    const session = wallet.session;
    if (!session) return onOpenWalletDialog();
    void run(async () => {
      if (transactions.read(unit)) throw new Error("A transaction is pending.");
      const prepared = await build(request(), session);
      setReviewed({ quote: prepared, context });
      report({ phase: "idle" });
    });
  };

  const finish = (receipt: TxReceipt) => {
    report(receipt);
    if (receipt.phase === "confirmed" && active.current?.providerPlan === providerPlan) {
      onRefresh();
      if (receipt.walletSynced && quote && active.current.session === quote.session) void wallet.refreshSession();
    }
  };

  const stale = reviewed?.context !== context || (quote && quote.tx.summary.validUntil <= nowMs);
  const sign = () => {
    if (!quote || !review || stale) return;
    const isCurrent = () => active.current === context;
    void run(async () => finish(await transactions.submit(quote, isCurrent, progress => {
      if (progress.phase === "submitting") setRecord(transactions.read(unit));
      report(progress);
    })));
  };
  const check = () => {
    if (!isTxUnsettled(state)) return;
    void run(async () => {
      report({ ...state, phase: "confirming", acknowledged: state.phase === "submitted" });
      const current = quote?.session === wallet.session && quote.plan === providerPlan ? quote : undefined;
      finish(await transactions.check(unit, providerPlan, state, current));
    });
  };
  const dismiss = () => {
    if (pending.current || !record) return;
    if (isTxUnsettled(state) && nowMs >= record.validUntil) transactions.clear(unit, state.txHash);
    else if (!recovered || record.settlement) return;
    setReviewed(null);
    setRecord(null);
    report({ phase: "idle" });
    onRefresh();
  };

  const status = (
    <>
      {quote && review && (
        <div className="stack-sm" ref={reviewRef} tabIndex={-1}>
          {stale ? <p role="alert">The review expired or your wallet or the chain changed. Start a new review.</p> : (
            <>
              {renderReview(quote)}
              <Button variant="primary" onClick={sign}>Sign in {quote.session.walletName}</Button>
            </>
          )}
          <Button onClick={() => setReviewed(null)}>Back</Button>
        </div>
      )}
      <TxStatus state={state} plan={preprod ? providerPlan : undefined} onCheck={preprod ? check : undefined} />
      {record && !record.saved && (state.phase === "confirmed" || isTxUnsettled(state) || busy) && <StorageWarning />}
      {record && isTxUnsettled(state) && (
        <div className="stack-sm">
          {!preprod && <p role="alert">Switch to Cardano Preprod to check this transaction.</p>}
          <p>This tab tracks the original transaction, even if you switch wallets. Other tabs may not warn you.</p>
          {nowMs < record.validUntil
            ? <p>Check again after {formatUtcDateTime(record.validUntil)} if it still hasn’t appeared.</p>
            : <details>
                <summary>Still missing after expiry?</summary>
                <p>Expiry does not rule out an earlier payment. Check the original wallet and Cardanoscan first.
                  Clearing this warning cannot cancel the transaction. Signing again could pay twice.</p>
                <Button onClick={dismiss}>I checked both. Clear warning</Button>
              </details>}
        </div>
      )}
      {record?.openedId && state.phase === "confirmed" && (
        <a className="btn btn--primary" href={`#/${transactions.kind}/${record.openedId}`}>
          View {transactions.kind === "venture" ? "project" : transactions.kind}
        </a>
      )}
      {recovered && !record?.settlement && <Button onClick={dismiss}>Done</Button>}
    </>
  );
  return { prepare, locked, status };
}
