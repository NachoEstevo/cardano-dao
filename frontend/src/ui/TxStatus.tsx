import { formatAda, shortenHash } from "../chain/format";
import type { MappedError } from "../wallet/errors";
import { Notice } from "./Notice";

export type TxLifecycleState =
  | { readonly phase: "idle" }
  | { readonly phase: "building"; readonly label: string }
  | { readonly phase: "awaiting-signature"; readonly label: string }
  | { readonly phase: "signed"; readonly txHash: string; readonly feeLovelace: bigint; readonly note?: string }
  | { readonly phase: "submitting"; readonly txHash: string }
  | { readonly phase: "confirming"; readonly txHash: string }
  | TxReceipt
  | { readonly phase: "failed"; readonly error: MappedError };

export type TxReceipt = {
  readonly phase: "confirmed" | "submitted" | "submission-uncertain" | "rejected";
  readonly txHash: string;
  readonly feeLovelace?: bigint;
  readonly walletSynced?: boolean;
  readonly closingAction?: "pay" | "refund";
};

export interface TxStatusProps {
  readonly state: TxLifecycleState;
}

export function TxStatus({ state }: TxStatusProps) {
  switch (state.phase) {
    case "idle":
      return null;
    case "building":
      return (
        <Notice tone="info" title="Building transaction">
          {state.label}
        </Notice>
      );
    case "awaiting-signature":
      return (
        <Notice tone="info" title="Waiting for wallet signature">
          {state.label}
        </Notice>
      );
    case "signed":
      return (
        <Notice tone="success" title="Transaction signed in wallet">
          <div className="stack-sm">
            <p>
              Tx hash: <span className="mono">{shortenHash(state.txHash, 12, 10)}</span>
            </p>
            <p className="tabular">Estimated fee: {formatAda(state.feeLovelace)}</p>
            {state.note ? <p>{state.note}</p> : null}
          </div>
        </Notice>
      );
    case "submitting":
      return (
        <Notice tone="info" title="Submitting transaction">
          Broadcasting <span className="mono">{shortenHash(state.txHash, 12, 10)}</span> to the network.
        </Notice>
      );
    case "confirming":
      return (
        <Notice tone="info" title="Waiting for chain confirmation">
          <p>Checking the transaction and waiting for your wallet to update.</p>
          <p className="mono">{state.txHash}</p>
        </Notice>
      );
    case "submitted":
    case "submission-uncertain":
      return (
        <Notice
          tone="warning"
          title={state.phase === "submitted" ? "Transaction submitted" : "Submission status unknown"}
        >
          <p>Check this transaction hash on chain before signing again.</p>
          <p className="mono">{state.txHash}</p>
        </Notice>
      );
    case "rejected":
      return (
        <Notice tone="danger" title="Transaction script failed on chain">
          <p>The chain used the transaction collateral. Refresh the campaign before trying again.</p>
          <p className="mono">{state.txHash}</p>
        </Notice>
      );
    case "confirmed":
      return (
        <Notice tone="success" title="Transaction confirmed">
          <p>
            Transaction hash <span className="mono">{state.txHash}</span>
            {state.feeLovelace !== undefined ? ` (fee ${formatAda(state.feeLovelace)})` : ""}
          </p>
          {state.walletSynced === false ? (
            <p>Your transaction confirmed. Refresh your wallet balance before signing again.</p>
          ) : null}
        </Notice>
      );
    case "failed":
      return (
        <Notice tone="danger" title={state.error.title}>
          <div className="stack-sm">
            <p>{state.error.message}</p>
            <p>{state.error.action}</p>
          </div>
        </Notice>
      );
  }
}
