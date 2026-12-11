import { describe, expect, it, vi } from "vitest";

import { createMeshProvider, fetchChainTip } from "./provider";

describe("chain tip fetcher", () => {
  it("parses a Koios Preprod /tip response", async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => [
        {
          hash: "144d0572d17fb996d9f35ba0511c525489b85ed9338e3342fa98a9804a4faad7",
          epoch_no: 330,
          abs_slot: 141264530,
          block_height: 5514519,
          block_time: 1796947730,
        },
      ],
    }) as unknown as typeof fetch;

    const tip = await fetchChainTip(
      {
        kind: "koios-proxy",
        network: "preprod",
        transport: "koios",
        endpoint: "http://localhost:5173/chain",
        label: "Koios public fallback",
        detail: "test",
      },
      fakeFetch,
    );

    expect(fakeFetch).toHaveBeenCalledWith(
      "http://localhost:5173/chain/tip",
      expect.objectContaining({ method: "GET" }),
    );
    expect(tip.epoch).toBe(330);
    expect(tip.height).toBe(5514519);
    expect(tip.slot).toBe(141264530);
    expect(tip.blockTimeMs).toBe(1796947730 * 1000);
  });

  it("parses a Blockfrost or Yaci /blocks/latest response", async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        hash: "abcd1234",
        epoch: 330,
        slot: 141264600,
        height: 5514521,
        time: 1796947800,
      }),
    }) as unknown as typeof fetch;

    const tip = await fetchChainTip(
      {
        kind: "devnet",
        network: "preprod",
        transport: "yaci",
        endpoint: "http://localhost:5173/chain/",
        label: "Local devnet",
        detail: "test",
      },
      fakeFetch,
    );

    expect(fakeFetch).toHaveBeenCalledWith(
      "http://localhost:5173/chain/blocks/latest",
      expect.objectContaining({ method: "GET" }),
    );
    expect(tip.blockHash).toBe("abcd1234");
    expect(tip.height).toBe(5514521);
  });

  it("throws when the provider returns an HTTP error status", async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({}),
    }) as unknown as typeof fetch;

    await expect(
      fetchChainTip(
        {
          kind: "koios-proxy",
          network: "preprod",
          transport: "koios",
          endpoint: "http://localhost:5173/chain",
          label: "Koios public fallback",
          detail: "test",
        },
        fakeFetch,
      ),
    ).rejects.toThrow(/HTTP 503/);
  });

  it("sends project_id header for direct Blockfrost project_id plans and instantiates BlockfrostProvider", async () => {
    const projectId = ["preprod", "UnitTest", "0123456789ab"].join("");
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        hash: "144d0572d17fb996d9f35ba0511c525489b85ed9338e3342fa98a9804a4faad7",
        epoch: 330,
        slot: 141264600,
        height: 5514521,
        time: Math.floor(Date.now() / 1000),
      }),
    }) as unknown as typeof fetch;

    const plan = {
      kind: "blockfrost-direct" as const,
      network: "preprod" as const,
      transport: "blockfrost" as const,
      endpoint: "https://cardano-preprod.blockfrost.io/api/v0",
      projectId,
      label: "Blockfrost (session key)",
      detail: "test",
    };

    const tip = await fetchChainTip(plan, fakeFetch);
    expect(tip.height).toBe(5514521);
    expect(fakeFetch).toHaveBeenCalledWith(
      "https://cardano-preprod.blockfrost.io/api/v0/blocks/latest",
      expect.objectContaining({
        headers: expect.objectContaining({ project_id: projectId }),
      }),
    );

    const meshProvider = await createMeshProvider(plan);
    expect(meshProvider).toBeDefined();
  }, 20_000);
});
