import type { ResolvedProtocolState } from "./protocol";

export function campaignLink(id: string, state: ResolvedProtocolState): string {
  const route = `#/campaign/${id}`;
  if (state.status === "ready" && (state.source === "registry" || state.matchesPublicDeployment) && state.network === "preprod") {
    return `https://rally-cardano-preprod.vercel.app/${route}`;
  }
  return typeof window === "undefined" ? route : `${window.location.origin}${window.location.pathname}${route}`;
}
