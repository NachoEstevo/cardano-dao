import { describe, expect, it } from "vitest";

import { parseRoute, routeToHash } from "./router";

describe("hash router", () => {
  it("round-trips public project links without accepting an embedded transaction or extra action", () => {
    const id = "bc".repeat(32);
    for (const path of ["#/ventures", "#/ventures/new", "#/venture/" + id]) {
      expect(routeToHash(parseRoute(path))).toBe(path);
    }
    expect(parseRoute("#/venture/" + id.toUpperCase())).toEqual({ kind: "venture", id });
    for (const path of ["#/venture/1", "#/ventures/new/buy", "#/venture/" + id + "/approve"]) {
      expect(parseRoute(path).kind).toBe("not-found");
    }
  });

  it("round-trips a treasury invitation, setup and an optional source club", () => {
    const id = "be".repeat(32);
    for (const path of ["#/treasuries", "#/treasuries/new", "#/treasuries/new/club/" + id, "#/treasury/" + id]) {
      const route = parseRoute(path);
      expect(route.kind).not.toBe("not-found");
      expect(routeToHash(route)).toBe(path);
    }
    expect(parseRoute("#/treasury/" + id.toUpperCase())).toEqual({ kind: "treasury", id });
    for (const path of ["#/treasury/1", "#/treasuries/new/club/../", "#/treasury/" + id + "/join"]) {
      expect(parseRoute(path).kind).toBe("not-found");
    }
  });

  it("keeps the optional public developer address scoped to history", () => {
    const address = "addr_test1" + "a".repeat(98);
    expect(routeToHash(parseRoute("#/history"))).toBe("#/history");
    expect(routeToHash(parseRoute(`#/history/${address}`))).toBe(`#/history/${address}`);
    expect(parseRoute("#/history/https://invalid.example").kind).toBe("not-found");
    expect(parseRoute("#/history/addr1" + "a".repeat(98)).kind).toBe("not-found");
  });
  it("round-trips club IDs and refuses ambiguous links", () => {
    const id = "AB".repeat(32);
    expect(routeToHash(parseRoute("#/clubs"))).toBe("#/clubs");
    expect(routeToHash(parseRoute(`#/club/${id}`))).toBe(`#/club/${id.toLowerCase()}`);
    for (const ref of ["# /club", "#/club/test", `#/club/${id}/extra`, "#/club/%2F"]) {
      expect(parseRoute(ref).kind).not.toBe("club");
    }
  });
  it("parses overview routes and in-page anchors", () => {
    expect(parseRoute("")).toEqual({ kind: "home", section: null });
    expect(parseRoute("#")).toEqual({ kind: "home", section: null });
    expect(parseRoute("#/")).toEqual({ kind: "home", section: null });
    expect(parseRoute("#worked-example")).toEqual({ kind: "home", section: "worked-example" });
  });

  it("parses campaigns, campaign detail, create, dashboard, and cosign routes", () => {
    expect(parseRoute("#/campaigns")).toEqual({ kind: "campaigns" });
    expect(parseRoute("#/campaigns/")).toEqual({ kind: "campaigns" });
    expect(parseRoute("#/create")).toEqual({ kind: "create" });
    expect(parseRoute("#/dashboard")).toEqual({ kind: "dashboard" });
    expect(parseRoute("#/cosign")).toEqual({ kind: "cosign", fragment: null });

    const id = "ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789";
    expect(parseRoute(`#/campaign/${id}`)).toEqual({
      kind: "campaign",
      id: id.toLowerCase(),
    });
  });

  it("parses #cosign=<base64url> deep-links preserving exact payload casing", () => {
    const payload = "hKoA2QEChVgghA-_AbCdEf0123456789";
    expect(parseRoute(`#cosign=${payload}`)).toEqual({
      kind: "cosign",
      fragment: `#cosign=${payload}`,
    });
    expect(parseRoute("#cosign=")).toEqual({ kind: "cosign", fragment: null });
  });

  it("returns not-found for unknown slash routes", () => {
    expect(parseRoute("#/unknown/path")).toEqual({ kind: "not-found", path: "/unknown/path" });
    expect(parseRoute("#/campaign/")).toEqual({ kind: "not-found", path: "/campaign" });
  });

  it("serializes routes back to canonical hashes", () => {
    expect(routeToHash({ kind: "home", section: null })).toBe("#/");
    expect(routeToHash({ kind: "campaigns" })).toBe("#/campaigns");
    expect(routeToHash({ kind: "campaign", id: "abcd" })).toBe("#/campaign/abcd");
    expect(routeToHash({ kind: "create" })).toBe("#/create");
    expect(routeToHash({ kind: "dashboard" })).toBe("#/dashboard");
    expect(routeToHash({ kind: "cosign", fragment: null })).toBe("#/cosign");
    expect(routeToHash({ kind: "cosign", fragment: "#cosign=AbCd" })).toBe("#cosign=AbCd");
  });
});
