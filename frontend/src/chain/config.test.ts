import { describe, expect, it } from "vitest";

import {
  buildDemeterEndpoint,
  isValidDemeterKey,
  resolveProviderPlan,
} from "./config";

const baseConfig = {
  network: "preprod" as const,
  devnet: false,
  indexerUrl: "",
  demeterProxy: false,
  hasClientDemeterKey: false,
};

describe("chain provider resolution", () => {
  it("falls back to public Koios on Preprod with zero configuration", () => {
    const plan = resolveProviderPlan({
      buildConfig: baseConfig,
      origin: "http://localhost:5173",
    });

    expect(plan.kind).toBe("koios-proxy");
    expect(plan.transport).toBe("koios");
    expect(plan.endpoint).toBe("http://localhost:5173/chain");
    expect(plan.network).toBe("preprod");
  });

  it("prefers local devnet over Demeter and Koios when INDEXER_URL is set", () => {
    const plan = resolveProviderPlan({
      buildConfig: {
        ...baseConfig,
        devnet: true,
        indexerUrl: "http://localhost:8080/api/v1",
        demeterProxy: true,
      },
      clientDemeterKey: "clientkey",
      runtimeDemeterKey: "runtimekey",
      origin: "http://localhost:5173",
    });

    expect(plan.kind).toBe("devnet");
    expect(plan.transport).toBe("yaci");
    expect(plan.endpoint).toBe("http://localhost:5173/chain/");
    expect(plan.detail).toContain("http://localhost:8080/api/v1");
  });

  it("uses server-side Demeter proxy before VITE_DEMETER_API_KEY", () => {
    const plan = resolveProviderPlan({
      buildConfig: {
        ...baseConfig,
        demeterProxy: true,
      },
      clientDemeterKey: "clientkey",
      origin: "http://localhost:5173",
    });

    expect(plan.kind).toBe("demeter-proxy");
    expect(plan.transport).toBe("blockfrost");
    expect(plan.endpoint).toBe("http://localhost:5173/chain");
  });

  it("uses client VITE_DEMETER_API_KEY when no devnet or server proxy key exists", () => {
    const plan = resolveProviderPlan({
      buildConfig: baseConfig,
      clientDemeterKey: "mykey123",
      origin: "http://localhost:5173",
    });

    expect(plan.kind).toBe("demeter-direct");
    expect(plan.transport).toBe("blockfrost");
    expect(plan.endpoint).toBe(buildDemeterEndpoint("preprod", "mykey123"));
  });

  it("allows a session runtime Demeter key to override the default proxy", () => {
    const plan = resolveProviderPlan({
      buildConfig: {
        ...baseConfig,
        demeterProxy: true,
      },
      runtimeDemeterKey: "sessionkey9",
      origin: "http://localhost:5173",
    });

    expect(plan.kind).toBe("demeter-direct");
    expect(plan.endpoint).toBe(
      "https://sessionkey9.cardano-preprod.blockfrost-m1.demeter.run/api/v0",
    );
  });

  it("validates Demeter key format cleanly", () => {
    expect(isValidDemeterKey("abc12345_xyz")).toBe(true);
    expect(isValidDemeterKey("short")).toBe(false);
    expect(isValidDemeterKey("has spaces in key")).toBe(false);
    expect(isValidDemeterKey("https://bad/url")).toBe(false);
  });
});
