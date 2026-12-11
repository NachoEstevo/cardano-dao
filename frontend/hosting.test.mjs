import { expect, it, vi } from "vitest";
import chain from "./hosting/api/chain.mjs";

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
