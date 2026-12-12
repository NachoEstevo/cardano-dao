import type { ResolvedProtocolState } from "./protocol";

const publicApp = "https://rally-cardano-preprod.vercel.app/";
export const workedReceiptId = "27e0ee0b3a624aaf5e6fdda354f032205b0788a7f66220b127c8061fdc6cb258";

function usesPublicDeployment(state: ResolvedProtocolState) {
  return state.status === "ready" && state.network === "preprod" &&
    (state.source === "registry" || state.matchesPublicDeployment);
}

// Keep the worked example on its original deployment, even on a local devnet.
export function workedReceiptLink(state: ResolvedProtocolState) {
  return `${usesPublicDeployment(state) ? "" : publicApp}#/campaign/${workedReceiptId}`;
}

export function campaignLink(id: string, state: ResolvedProtocolState): string {
  const route = `#/campaign/${id}`;
  if (usesPublicDeployment(state)) {
    return `${publicApp}${route}`;
  }
  return typeof window === "undefined" ? route : `${window.location.origin}${window.location.pathname}${route}`;
}
