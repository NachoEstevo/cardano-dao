import { expect, it, vi } from "vitest";
import chain from "./hosting/api/chain.mjs";

it("forwards the block lookup Mesh makes after reading the Preprod tip", async () => {
  const hash = "ab".repeat(32);
  const blocks = [{ hash, block_time: 1750000100 }];
  const upstream = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(blocks));
  try {
    const url = "https://example.test/api/chain?resource=block_info";
    const response = await chain.fetch(new Request(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ _block_hashes: [hash] }),
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(blocks);
    const [target, options] = upstream.mock.calls[0];
    expect(target.href).toBe("https://preprod.koios.rest/api/v1/block_info");
    expect(JSON.parse(new TextDecoder().decode(options.body))).toEqual({ _block_hashes: [hash] });
    expect((await chain.fetch(new Request(url))).status).toBe(404);
    expect(upstream).toHaveBeenCalledTimes(1);
  } finally {
    upstream.mockRestore();
  }
});

it("forwards the exact signed bytes through the public Preprod transport", async () => {
  const bytes = Uint8Array.from([0x84, 0xff, 0, 0x81]);
  const upstream = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("receipt", { status: 202 }));
  try {
    const response = await chain.fetch(new Request("https://example.test/chain/submittx", {
      method: "POST", headers: { "Content-Type": "application/cbor" }, body: bytes,
    }));
    expect(response.status).toBe(202);
    const [url, options] = upstream.mock.calls[0];
    expect(url.href).toBe("https://preprod.koios.rest/api/v1/submittx");
    expect(new Uint8Array(options.body)).toEqual(bytes);
    expect(options.headers["Content-Type"]).toBe("application/cbor");
  } finally {
    upstream.mockRestore();
  }
});
