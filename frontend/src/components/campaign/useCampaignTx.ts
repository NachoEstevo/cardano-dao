import { useEffect, useState } from "react";
import type { LiveCampaign } from "cardao-build-off-chain";

import { isTxUnsettled, txBusyLabel, type TxLifecycleState, type TxReceipt } from "../../ui";

/** The transaction of a campaign page. Its forms share it, so only one can be under way. */
export interface CampaignTx {
  readonly state: TxLifecycleState;
  /** What the page is waiting for, or null. */
  readonly busyLabel: string | null;
  /** Under way or in doubt. Sending another one now could pay twice. */
  readonly locked: boolean;
  readonly report: (state: TxLifecycleState) => void;
}

export function useCampaignTx(
  live: LiveCampaign | null,
  onConfirmed: (receipt: TxReceipt) => void,
): CampaignTx {
  const [state, setState] = useState<TxLifecycleState>({ phase: "idle" });
  const busyLabel = txBusyLabel(state);
  const doubtful = isTxUnsettled(state) ? state : null;

  const report = (next: TxLifecycleState) => {
    setState(next);
    if (next.phase === "confirmed") onConfirmed(next);
  };

  // The campaign on chain came out of the transaction that was in doubt.
  const landed = doubtful !== null && live?.utxo.input.txHash === doubtful.txHash;
  useEffect(() => {
    if (landed && doubtful) report({ ...doubtful, phase: "confirmed" });
  }, [landed]);

  return { state, busyLabel, locked: busyLabel !== null || doubtful !== null, report };
}
