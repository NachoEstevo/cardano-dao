import { describe, expect, it } from "vitest";

import { inspectOffChainReadiness, loadMeshCore } from "./offchain";

describe("off-chain and Mesh lazy loaders", () => {
  it("loads cardao-build-off-chain without coupling to specific contract symbols", async () => {
    const status = await inspectOffChainReadiness();
    expect(status.loaded).toBe(true);
    expect(status.exportCount).toBeGreaterThan(0);
  }, 20_000);

  it("lazy-loads @meshsdk/core with TxBuilder and providers", async () => {
    const mesh = await loadMeshCore();
    expect(typeof mesh.TxBuilder).toBe("function");
    expect(typeof mesh.KoiosProvider).toBe("function");
    expect(typeof mesh.BlockfrostProvider).toBe("function");
    expect(typeof mesh.YaciProvider).toBe("function");
  }, 20_000);
});
