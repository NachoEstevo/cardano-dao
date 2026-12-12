import { afterEach, describe, expect, it, vi } from "vitest";
import { checkGitHubFile, reviewEvidence } from "./evidenceReview";

const missing = "https://github.com/NachoEstevo/cardano-dao/blob/f80c5a2/docs/milestone-preprod.md";
const current = "https://github.com/NachoEstevo/cardano-dao/blob/579225e/docs/milestone-preprod.md";
const document = {
  type: "file",
  path: "docs/milestone-preprod.md",
  html_url: current,
  sha: "cb8feb84256aa8fd9c896cc39fd5b2bac29eac55",
};

describe("GitHub delivery evidence", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("blocks the original Preprod link when the document is missing at that commit", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    const status = await checkGitHubFile(missing);
    expect(status).toBe("missing");
    expect(reviewEvidence(missing, "tx", { text: missing, scope: "tx", status }).ready).toBe(false);
  });

  it("checks only the exact public file, with no credentials, redirects, referrer or wallet data", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json(document));
    vi.stubGlobal("fetch", fetcher);
    expect(reviewEvidence(current, "tx", null).ready).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    const status = await checkGitHubFile(current);
    expect(status).toBe("available");
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      "https://api.github.com/repos/NachoEstevo/cardano-dao/contents/docs/milestone-preprod.md?ref=579225e",
      {
        credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
        headers: { Accept: "application/vnd.github.object+json" }, signal: expect.any(AbortSignal),
      },
    );
    const check = { text: current, scope: "tx", status };
    expect(reviewEvidence(current, "tx", check).ready).toBe(true);
    expect(reviewEvidence(missing, "tx", check).ready).toBe(false);
    expect(reviewEvidence(current, "other-tx", check).ready).toBe(false);
  });

  it.each([
    { type: "dir" }, { sha: "" }, { path: "other.md" }, { html_url: missing },
    { html_url: current.replace("NachoEstevo", "another-owner") },
  ])("rejects a mismatched GitHub response %j", async override => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...document, ...override })));
    expect(await checkGitHubFile(current)).toBe("invalid");
  });

  it("rejects a successful response with no readable file identity", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not-json")));
    expect(await checkGitHubFile(current)).toBe("invalid");
  });

  it.each([
    "http://github.com/a/b/blob/main/f", "https://github.com@other.test/a/b/blob/main/f",
    "https://github.com.other.test/a/b/blob/main/f", "https://user@github.com/a/b/blob/main/f",
    "https://github.com/a/b/BLOB/main/f",
    "https://github.com/a/b/blob/main/docs/../f", "https://github.com/a/b/blob/main/docs/%2e%2e/f",
    "https://github.com/a/b/blob/main/docs//f", "https://github.com/a/b/blob/main/docs%2Ff",
    "https://github.com/a/b/blob/main/file?ref=other", "https://github.com/a/b/blob/main/docs\\f",
  ])("never requests an unsafe or noncanonical location %s", async link => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(await checkGitHubFile(link)).toBe("invalid");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([403, 429, 503, "timeout"])("requires a deliberate manual review after %s", async code => {
    const fetcher = vi.fn();
    if (code === "timeout") fetcher.mockRejectedValue(new DOMException("Timeout", "TimeoutError"));
    else fetcher.mockResolvedValue(new Response(null, { status: Number(code) }));
    vi.stubGlobal("fetch", fetcher);
    const status = await checkGitHubFile(current);
    expect(status).toBe("unavailable");
    const check = { text: current, scope: "tx", status };
    expect(reviewEvidence(current, "tx", check).ready).toBe(false);
    expect(reviewEvidence(current, "tx", { ...check, status: "manual" }).ready).toBe(true);
    expect(reviewEvidence(missing, "tx", { ...check, status: "manual" }).ready).toBe(false);
  });

  it.each(["", "delivery note", "https://example.org/f", "https://github.com/a/b/releases/tag/v1"])(
    "preserves other evidence %s without a GitHub check", text => {
      expect(reviewEvidence(text, "tx", null).ready).toBe(true);
    },
  );
});
