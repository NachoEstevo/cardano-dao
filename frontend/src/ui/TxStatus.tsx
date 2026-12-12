import { useEffect, useRef, type ReactNode } from "react";

import type { ProviderPlan } from "../chain/config";
import { explorerTxUrl } from "../chain/explorer";
import { formatAda, shortenHash } from "../chain/format";
import type { MappedError } from "../wallet/errors";
import { CopyButton } from "./CopyButton";
import { Icon, type IconName } from "./Icon";

type TxAttemptState =
  | { readonly phase: "building"; readonly label: string }
  | { readonly phase: "awaiting-signature"; readonly label: string }
  | { readonly phase: "signed"; readonly txHash: string; readonly feeLovelace: bigint; readonly note?: string }
  | { readonly phase: "submitting"; readonly txHash: string }
  | {
      readonly phase: "confirming";
      readonly txHash: string;
      /** False when the provider never said that it received the transaction. */
      readonly acknowledged?: boolean;
    }
  | TxReceipt
  | { readonly phase: "failed"; readonly error: MappedError };

export type TxLifecycleState =
  | { readonly phase: "idle" }
  | (TxAttemptState & { readonly summary?: TxSummary });

export type TxReceipt = {
  readonly phase: "confirmed" | "submitted" | "submission-uncertain" | "rejected";
  readonly txHash: string;
  readonly feeLovelace?: bigint;
  readonly walletSynced?: boolean;
  readonly closingAction?: "pay" | "refund";
  readonly summary?: TxSummary;
};

const BUSY_LABELS: Partial<Record<TxLifecycleState["phase"], string>> = {
  building: "Preparing",
  "awaiting-signature": "Sign in your wallet",
  submitting: "Sending",
  confirming: "Confirming",
};

/** What the app is waiting for, or null when it is waiting for nothing. */
export function txBusyLabel(state: TxLifecycleState): string | null {
  return BUSY_LABELS[state.phase] ?? null;
}

/** Sent, but nobody knows yet whether it counted. Signing again could pay twice. */
export function isTxUnsettled(state: TxLifecycleState): state is TxReceipt & { phase: "submitted" | "submission-uncertain" } {
  return state.phase === "submitted" || state.phase === "submission-uncertain";
}

/** What the transaction does, repeated next to its status so that nobody has to scroll back. */
export interface TxSummary {
  readonly what: string;
  readonly to: string;
}

export interface TxStatusProps {
  readonly state: TxLifecycleState;
  /** Adds a link to the public explorer when the network has one. */
  readonly plan?: Pick<ProviderPlan, "kind" | "network">;
  /** Read the chain again, offered while the outcome is unknown. */
  readonly onCheck?: () => void;
}

type StepState = "done" | "current" | "todo" | "failed" | "unknown";
type Steps = readonly [StepState, StepState, StepState, StepState];

/** Each step says in words whether it happened, so the state never depends on color. */
const STEP_LABELS: readonly Record<StepState, string>[] = [
  { done: "Prepared", current: "Preparing", todo: "Prepare", failed: "Not prepared", unknown: "Prepare" },
  { done: "Signed", current: "Signing", todo: "Sign", failed: "Not signed", unknown: "Sign" },
  { done: "Sent", current: "Sending", todo: "Send", failed: "Not sent", unknown: "Sent?" },
  { done: "Confirmed", current: "Confirming", todo: "Confirm", failed: "Failed", unknown: "Not confirmed" },
];

const STEP_ICONS: Partial<Record<StepState, IconName>> = {
  done: "check",
  failed: "close",
  unknown: "question",
};

interface TxView {
  readonly tone: "info" | "success" | "warning" | "danger";
  readonly title: string;
  readonly steps: Steps | null;
  readonly body: ReactNode;
}

function describe(state: Exclude<TxLifecycleState, { readonly phase: "idle" }>): TxView {
  switch (state.phase) {
    case "building":
      return {
        tone: "info",
        title: "Preparing the transaction",
        steps: ["current", "todo", "todo", "todo"],
        body: <p>{state.label}</p>,
      };
    case "awaiting-signature":
      return {
        tone: "info",
        title: "Waiting for your signature",
        steps: ["done", "current", "todo", "todo"],
        body: <p>{state.label} Nothing has been sent yet.</p>,
      };
    case "signed":
      return {
        tone: "info",
        title: "Signed, not sent yet",
        steps: ["done", "done", "todo", "todo"],
        body: (
          <>
            {state.note ? <p>{state.note}</p> : null}
            <p className="tabular">Network fee: {formatAda(state.feeLovelace)}</p>
          </>
        ),
      };
    case "submitting":
      return {
        tone: "info",
        title: "Sending to Cardano",
        steps: ["done", "done", "current", "todo"],
        body: <p>Your signature is done. Keep this page open.</p>,
      };
    case "confirming":
      return state.acknowledged === false
        ? {
            tone: "info",
            title: "Checking whether it was sent",
            steps: ["done", "done", "unknown", "current"],
            body: <p>The network did not answer, so we are looking for the transaction on chain.</p>,
          }
        : {
            tone: "info",
            title: "Sent, not confirmed yet",
            steps: ["done", "done", "done", "current"],
            body: <p>Waiting for Cardano to include it in a block. Keep this page open.</p>,
          };
    case "submitted":
      return {
        tone: "warning",
        title: "Sent, not confirmed yet",
        steps: ["done", "done", "done", "unknown"],
        body: (
          <p>
            We stopped waiting before Cardano confirmed it. Check the transaction before signing
            again, so that you do not pay twice.
          </p>
        ),
      };
    case "submission-uncertain":
      return {
        tone: "warning",
        title: "We could not tell whether it was sent",
        steps: ["done", "done", "unknown", "unknown"],
        body: <p>Check the transaction before signing again, so that you do not pay twice.</p>,
      };
    case "rejected":
      return {
        tone: "danger",
        title: "Failed on chain",
        steps: ["done", "done", "done", "failed"],
        body: (
          <p>
            The contract rejected the transaction and the chain took its collateral. Refresh the
            page before trying again.
          </p>
        ),
      };
    case "confirmed":
      return {
        tone: "success",
        title: "Confirmed on chain",
        steps: ["done", "done", "done", "done"],
        body: (
          <>
            {state.feeLovelace !== undefined ? (
              <p className="tabular">Network fee: {formatAda(state.feeLovelace)}</p>
            ) : null}
            {state.walletSynced === false ? (
              <p>Your wallet still shows the old balance. Refresh it before signing again.</p>
            ) : null}
          </>
        ),
      };
    case "failed":
      return {
        tone: "danger",
        title: state.error.title,
        steps: null,
        body: (
          <>
            <p>{state.error.message}</p>
            <p>{state.error.action}</p>
            <p>
              <strong>No funds moved.</strong>
            </p>
          </>
        ),
      };
  }
}

export function TxStatus({ state, plan, onCheck }: TxStatusProps) {
  const ref = useRef<HTMLElement | null>(null);

  // The button that starts a transaction can be a screen away from its status.
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" });
  }, [state.phase]);

  if (state.phase === "idle") return null;

  const view = describe(state);
  const { summary } = state;
  const txHash = "txHash" in state ? state.txHash : null;
  // Until it is sent there is nothing for the explorer to show.
  const explorerUrl = txHash && plan && state.phase !== "signed" ? explorerTxUrl(plan, txHash) : null;
  const urgent = view.tone === "danger" || view.tone === "warning";

  return (
    <section
      ref={ref}
      className={`tx tx--${view.tone}`}
      role={urgent ? "alert" : "status"}
      data-tx-status={state.phase}
    >
      <div className="tx__head">
        <p className="tx__title">{view.title}</p>
        {summary ? (
          <p className="tx__summary">
            <strong>{summary.what}</strong> to {summary.to}
          </p>
        ) : null}
      </div>

      {view.steps ? (
        <ol className="tx__steps">
          {view.steps.map((step, index) => {
            const icon = STEP_ICONS[step];
            return (
              <li
                key={index}
                className="tx__step"
                data-step={step}
                aria-current={step === "current" ? "step" : undefined}
              >
                <span className="tx__dot" aria-hidden="true">
                  {icon ? <Icon icon={icon} size={14} strokeWidth={3} /> : step === "todo" ? index + 1 : null}
                </span>
                <span className="tx__label">{STEP_LABELS[index]?.[step]}</span>
              </li>
            );
          })}
        </ol>
      ) : null}

      <div className="tx__body">{view.body}</div>

      {txHash ? (
        <div className="tx__ref">
          <span className="mono" title={txHash}>
            {shortenHash(txHash, 10, 8)}
          </span>
          <CopyButton value={txHash} label="Copy transaction ID" iconOnly />
          {explorerUrl ? (
            <a className="tx__link" href={explorerUrl} target="_blank" rel="noreferrer noopener">
              View on Cardanoscan
              <Icon icon="external" size={14} />
            </a>
          ) : null}
          {onCheck && isTxUnsettled(state) ? (
            <button type="button" className="link" onClick={onCheck}>
              Check again
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
