import { useCallback, useEffect, useState } from "react";

export type AppRoute =
  | { readonly kind: "home"; readonly section: string | null }
  | { readonly kind: "campaigns" }
  | { readonly kind: "history"; readonly developer: string | null }
  | { readonly kind: "campaign"; readonly id: string }
  | { readonly kind: "clubs" }
  | { readonly kind: "club"; readonly id: string }
  | { readonly kind: "ventures" }
  | { readonly kind: "new-venture" }
  | { readonly kind: "venture"; readonly id: string }
  | { readonly kind: "treasuries" }
  | { readonly kind: "treasury"; readonly id: string }
  | { readonly kind: "new-treasury"; readonly clubId: string | null }
  | { readonly kind: "create" }
  | { readonly kind: "dashboard" }
  | { readonly kind: "cosign"; readonly fragment: string | null }
  | { readonly kind: "not-found"; readonly path: string };

const COSIGN_FRAGMENT_PREFIX = "cosign=";

/**
 * Parse a browser URL hash into a typed application route.
 * Recognizes `#/`, `#/campaigns`, `#/campaign/<id>`, `#/history[/<address>]`, `#/clubs`, `#/club/<id>`, `#/create`, `#/dashboard`,
 * `#/ventures`, `#/ventures/new`, `#/venture/<id>`,
 * `#/treasuries`, `#/treasuries/new[/club/<id>]`, `#/treasury/<id>`, `#/cosign`, and `#cosign=<base64url>` deep-links (preserving base64url case).
 */
export function parseRoute(rawHash: string): AppRoute {
  const trimmed = rawHash.trim();
  const stripped = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;

  if (!stripped || stripped === "/") {
    return { kind: "home", section: null };
  }

  if (stripped.slice(0, COSIGN_FRAGMENT_PREFIX.length).toLowerCase() === COSIGN_FRAGMENT_PREFIX) {
    const payload = stripped.slice(COSIGN_FRAGMENT_PREFIX.length).trim();
    if (payload.length > 0) {
      return { kind: "cosign", fragment: `#${COSIGN_FRAGMENT_PREFIX}${payload}` };
    }
    return { kind: "cosign", fragment: null };
  }

  if (!stripped.startsWith("/")) {
    return { kind: "home", section: stripped };
  }

  const withoutQuery = stripped.split("?")[0] ?? stripped;
  const normalized = withoutQuery.replace(/\/+$/, "") || "/";

  if (normalized === "/") {
    return { kind: "home", section: null };
  }
  if (normalized === "/campaigns") {
    return { kind: "campaigns" };
  }
  if (normalized === "/clubs") return { kind: "clubs" };
  const history = /^\/history(?:\/(addr_test1[0-9a-z]{40,110}))?$/.exec(normalized);
  if (history) return { kind: "history", developer: history[1] ?? null };
  const club = /^\/club\/([0-9a-fA-F]{64})$/.exec(normalized);
  if (club) return { kind: "club", id: club[1]!.toLowerCase() };
  if (normalized === "/ventures") return { kind: "ventures" };
  if (normalized === "/ventures/new") return { kind: "new-venture" };
  const venture = /^\/venture\/([0-9a-fA-F]{64})$/.exec(normalized);
  if (venture) return { kind: "venture", id: venture[1]!.toLowerCase() };
  if (normalized === "/treasuries") return { kind: "treasuries" };
  const start = /^\/treasuries\/new(?:\/club\/([0-9a-fA-F]{64}))?$/.exec(normalized);
  if (start) return { kind: "new-treasury", clubId: start[1]?.toLowerCase() ?? null };
  const treasury = /^\/treasury\/([0-9a-fA-F]{64})$/.exec(normalized);
  if (treasury) return { kind: "treasury", id: treasury[1]!.toLowerCase() };
  if (normalized === "/create") {
    return { kind: "create" };
  }
  if (normalized === "/dashboard") {
    return { kind: "dashboard" };
  }
  if (normalized === "/cosign") {
    return { kind: "cosign", fragment: null };
  }
  if (normalized.startsWith("/campaign/")) {
    const rawId = normalized.slice("/campaign/".length);
    let decoded = rawId;
    try {
      decoded = decodeURIComponent(rawId);
    } catch {
      decoded = rawId;
    }
    const id = decoded.trim().toLowerCase();
    if (id.length > 0 && !id.includes("/")) {
      return { kind: "campaign", id };
    }
  }

  return { kind: "not-found", path: normalized };
}

export function routeToHash(route: AppRoute): string {
  switch (route.kind) {
    case "home":
      return route.section ? `#${route.section}` : "#/";
    case "campaigns":
      return "#/campaigns";
    case "clubs":
      return "#/clubs";
    case "history":
      return route.developer ? `#/history/${route.developer}` : "#/history";
    case "club":
      return `#/club/${route.id}`;
    case "campaign":
      return `#/campaign/${encodeURIComponent(route.id)}`;
    case "ventures":
      return "#/ventures";
    case "new-venture":
      return "#/ventures/new";
    case "venture":
      return `#/venture/${route.id}`;
    case "treasuries":
      return "#/treasuries";
    case "treasury":
      return `#/treasury/${route.id}`;
    case "new-treasury":
      return route.clubId ? `#/treasuries/new/club/${route.clubId}` : "#/treasuries/new";
    case "create":
      return "#/create";
    case "dashboard":
      return "#/dashboard";
    case "cosign":
      return route.fragment ?? "#/cosign";
    case "not-found":
      return `#${route.path}`;
  }
}

export function navigateToHash(hash: string): void {
  if (typeof window === "undefined") return;
  const normalized = hash.startsWith("#") ? hash : `#${hash}`;
  if (window.location.hash !== normalized) {
    window.location.hash = normalized;
  }
}

export function useHashRoute(): {
  readonly route: AppRoute;
  readonly navigate: (hash: string) => void;
} {
  const [route, setRoute] = useState<AppRoute>(() =>
    typeof window !== "undefined" ? parseRoute(window.location.hash) : { kind: "home", section: null },
  );

  useEffect(() => {
    const handleHashChange = () => {
      setRoute(parseRoute(window.location.hash));
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => {
      window.removeEventListener("hashchange", handleHashChange);
    };
  }, []);

  const navigate = useCallback((hash: string) => {
    navigateToHash(hash);
    setRoute(parseRoute(hash));
  }, []);

  return { route, navigate };
}
