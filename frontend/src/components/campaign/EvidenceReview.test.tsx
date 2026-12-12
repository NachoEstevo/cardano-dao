import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { reviewEvidence, type EvidenceCheck } from "../../chain/evidenceReview";
import { EvidenceReview, useEvidenceReview } from "./EvidenceReview";

const text = "https://github.com/team/repo/blob/579225e/docs/proof.md";

function render(status: EvidenceCheck["status"], cosigner = false) {
  const review = reviewEvidence(text, "tx", { text, scope: "tx", status });
  return renderToStaticMarkup(
    <EvidenceReview review={{ ...review, verify: vi.fn(), confirm: vi.fn() }} disabled={false} cosigner={cosigner} />,
  );
}

describe("Evidence review before signing", () => {
  it("shows the exact link and an explicit non-submit check before enabling payment", () => {
    function Payment() {
      const review = useEvidenceReview(text, "tx");
      return <><EvidenceReview review={review} disabled={false} /><button disabled={!review.ready}>Pay</button></>;
    }
    const html = renderToStaticMarkup(<Payment />);
    expect(html).toContain(`href="${text}"`);
    expect(html).toMatch(/<button type="button"[^>]*>Check file on GitHub/);
    expect(html).toContain('<button disabled="">Pay');
    expect(html).not.toContain('type="checkbox"');
  });

  it("offers manual confirmation only for service failure, never for a missing or mismatched file", () => {
    expect(render("unavailable")).toContain('type="checkbox"');
    for (const status of ["missing", "invalid", "checking", "available"] as const) {
      expect(render(status)).not.toContain('type="checkbox"');
    }
    expect(render("missing", true)).toContain("Ask for a new payment");
    expect(render("available")).toContain("compare the delivery with the brief");
  });
});
