import type { CampaignProtocol } from "cardao-build-off-chain";
import { useEffect, useMemo, useRef } from "react";

import type { ProviderPlan } from "./config";
import { useChainRead } from "./useChainRead";

/** Only public data affects the read. Switching wallets just changes the local task list. */
export function useDashboardRead<Row>(
  plan: ProviderPlan, campaign: CampaignProtocol | null, now: number,
  load: (plan: ProviderPlan, campaign: CampaignProtocol) => Promise<Row[]>,
  phase: (row: Row, time: number) => string,
) {
  const read = useMemo(() => campaign ? () => load(plan, campaign) : null, [plan, campaign, load]);
  const { result, refresh, refreshing } = useChainRead(read);
  const previousTick = useRef(now);
  useEffect(() => {
    const last = previousTick.current;
    previousTick.current = now;
    if (result?.status === "ready" && result.data.some(row => phase(row, last) !== phase(row, now))) {
      void refresh();
    }
  }, [now, result, refresh, phase]);

  const rows = result?.status === "ready" && !refreshing ? result.data : [];
  return { status: result?.status ?? "loading", refresh, refreshing, rows };
}
