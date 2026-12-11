import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { App } from "./App";
import { TxStatus } from "./ui";

describe("Cardao Build landing page and UI primitives", () => {
  it("renders accessible landmarks, worked example numbers, and honest Preprod disclaimers", () => {
    const html = renderToStaticMarkup(<App />);

    expect(html).toContain("Skip to main content");
    expect(html).toContain("<header");
    expect(html).toContain("<nav");
    expect(html).toContain("<main");
    expect(html).toContain("<h1");
    expect(html).toContain("<footer");
    expect(html).toContain("<table");

    // Exact Ana & Bruno worked example values from spec/campaign.md
    expect(html).toContain("294");
    expect(html).toContain("175");
    expect(html).toContain("525");
    expect(html).toContain("980");
    expect(html).toContain("740");
    expect(html).toContain("750");

    // Honest status, Preprod disclaimers, and datum-accurate 0%-5% fee copy
    expect(html).toContain("Preprod");
    expect(html).not.toContain("Preprod connection and wallet readiness");
    expect(html).toContain("0% to 5%");

    // Terminology invariant: always approvers
    expect(html.toLowerCase()).toContain("approvers");
    const disallowed = new RegExp(
      "\\b(" + ["re" + "viewers?", "jud" + "ges?", "ju" + "ry"].join("|") + ")\\b",
      "i",
    );
    expect(html).not.toMatch(disallowed);
  });

  it("renders clear status messages across TxStatus phases", () => {
    const signedHtml = renderToStaticMarkup(
      <TxStatus
        state={{
          phase: "signed",
          txHash: "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
          feeLovelace: 175_000n,
        }}
      />,
    );
    expect(signedHtml).toContain("Transaction signed in wallet");
    expect(signedHtml).toContain("0.175 tADA");

    const failedHtml = renderToStaticMarkup(
      <TxStatus
        state={{
          phase: "failed",
          error: {
            kind: "user-declined",
            title: "Signature declined",
            message: "You cancelled the request in your Cardano wallet.",
            action: "Retry the action when you are ready to approve it in your wallet.",
          },
        }}
      />,
    );
    expect(failedHtml).toContain("Signature declined");
    expect(failedHtml).toContain('role="alert"');
  });
});
