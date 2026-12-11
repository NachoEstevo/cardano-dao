import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { App, getRouteDocumentTitle } from "./App";
import { ProtocolConfigPanel } from "./components/ProtocolConfigPanel";
import { Dialog, getWrappedFocusIndex } from "./ui/Dialog";
import { getNextTabIndex } from "./ui/tabs";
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
    expect(signedHtml).toContain("Signed, not sent yet");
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

  it("exposes focusable main/section targets, route titles, and dialog focus wrapping", () => {
    const html = renderToStaticMarkup(<App />);
    expect(html).toContain('id="main-content"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('id="worked-example"');

    expect(getRouteDocumentTitle({ kind: "home", section: null })).toContain("Cardao Build");
    expect(getRouteDocumentTitle({ kind: "campaigns" })).toBe("Live campaigns | Cardao Build");
    expect(getRouteDocumentTitle({ kind: "campaign", id: "11".repeat(32) })).toBe(
      "Campaign detail | Cardao Build",
    );
    expect(getRouteDocumentTitle({ kind: "create" })).toBe("Create a campaign | Cardao Build");
    expect(getRouteDocumentTitle({ kind: "cosign", fragment: null })).toBe(
      "Inspect a campaign transaction | Cardao Build",
    );
    expect(getRouteDocumentTitle({ kind: "not-found", path: "/x" })).toBe(
      "Route not found | Cardao Build",
    );

    // Dialog aria-describedby links subtitle and Tab wraps cleanly across boundaries
    const dialogHtml = renderToStaticMarkup(
      <Dialog open title="Connect wallet" subtitle="Choose an extension" onClose={() => {}}>
        <button type="button">Check again</button>
      </Dialog>,
    );
    expect(dialogHtml).toContain('aria-labelledby="');
    expect(dialogHtml).toContain('aria-describedby="');
    expect(dialogHtml).toContain("Choose an extension");

    expect(getWrappedFocusIndex(2, 3, false)).toBe(0);
    expect(getWrappedFocusIndex(0, 3, true)).toBe(2);
    expect(getWrappedFocusIndex(-1, 3, false)).toBe(0);
    expect(getWrappedFocusIndex(0, 0, false)).toBe(-1);
  });

  it("supports roving tabindex, arrow-key wrapping, and tabpanel linkage on tablists", () => {
    expect(getNextTabIndex("ArrowRight", 0, 4)).toBe(1);
    expect(getNextTabIndex("ArrowRight", 3, 4)).toBe(0);
    expect(getNextTabIndex("ArrowLeft", 0, 4)).toBe(3);
    expect(getNextTabIndex("Home", 2, 4)).toBe(0);
    expect(getNextTabIndex("End", 1, 4)).toBe(3);
    expect(getNextTabIndex("Enter", 1, 4)).toBeNull();

    const landingHtml = renderToStaticMarkup(<App />);
    expect(landingHtml).toContain('aria-controls="worked-example-panel"');
    expect(landingHtml).toContain('aria-labelledby="worked-tab-second-milestone-missed"');
    expect(landingHtml).toContain('tabindex="0"');
    expect(landingHtml).toContain('tabindex="-1"');

    const configHtml = renderToStaticMarkup(
      <ProtocolConfigPanel
        protocolState={{
          status: "undeployed",
          network: "preprod",
          hasBlueprint: true,
          message: "No deployment configured.",
        }}
        override={null}
        onApplyOverride={() => {}}
        defaultExpanded
      />,
    );
    expect(configHtml).toContain('role="tabpanel"');
    expect(configHtml).toContain('aria-controls="');
    expect(configHtml).toContain('aria-describedby="protocol-json-input-hint"');
  });
});
