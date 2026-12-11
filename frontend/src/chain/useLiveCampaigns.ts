import { useMemo } from "react";

import type { ProviderPlan } from "./config";
import { fetchLiveCampaigns, type ResolvedProtocolState } from "./protocol";
import { useChainRead } from "./useChainRead";

/** Campaigns that are live on chain. Nothing is read while `enabled` is false. */
export function useLiveCampaigns(
  plan: ProviderPlan,
  protocolState: ResolvedProtocolState,
  enabled = true,
) {
  const read = useMemo(() => {
    if (!enabled || protocolState.status !== "ready") return null;
    const { protocol } = protocolState;
    return () => fetchLiveCampaigns(plan, protocol);
  }, [enabled, plan, protocolState]);
  return useChainRead(read);
}
