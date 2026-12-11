import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TxStatus, type TxLifecycleState } from "./TxStatus";

const TX = "9f".repeat(32);
const PREPROD = { kind: "koios-proxy", network: "preprod" } as const;

/** The step labels in order, each with its state. */
function steps(html: string): string[] {
  return [...html.matchAll(/data-step="(\w+)".*?class="tx__label">([^<]+)</g)].map(
    ([, state, label]) => `${label}:${state}`,
  );
}

function render(state: TxLifecycleState) {
  return renderToStaticMarkup(<TxStatus state={state} plan={PREPROD} />);
}

describe("TxStatus", () => {
  it("tells a sent transaction apart from a confirmed one in words", () => {
    const sent = render({ phase: "confirming", txHash: TX });
    expect(sent).toContain("Sent, not confirmed yet");
    expect(steps(sent)).toEqual(["Prepared:done", "Signed:done", "Sent:done", "Confirming:current"]);

    const confirmed = render({ phase: "confirmed", txHash: TX, feeLovelace: 312_645n });
    expect(confirmed).toContain("Confirmed on chain");
    expect(confirmed).not.toContain("not confirmed");
    expect(steps(confirmed)).toEqual(["Prepared:done", "Signed:done", "Sent:done", "Confirmed:done"]);
  });

  it("never claims a transaction was sent when the network did not answer", () => {
    const checking = render({ phase: "confirming", txHash: TX, acknowledged: false });
    expect(checking).toContain("Checking whether it was sent");
    expect(steps(checking)).toEqual(["Prepared:done", "Signed:done", "Sent?:unknown", "Confirming:current"]);

    const unknown = render({ phase: "submission-uncertain", txHash: TX });
    expect(steps(unknown)).toEqual(["Prepared:done", "Signed:done", "Sent?:unknown", "Not confirmed:unknown"]);
    expect(unknown).toContain("Check the transaction before signing again");
    expect(unknown).toContain('role="alert"');
  });

  it("separates a transaction the chain failed from one that was never sent", () => {
    const rejected = render({ phase: "rejected", txHash: TX });
    expect(rejected).toContain("Failed on chain");
    expect(steps(rejected)).toEqual(["Prepared:done", "Signed:done", "Sent:done", "Failed:failed"]);

    const declined = render({
      phase: "failed",
      error: { kind: "user-declined", title: "Signature declined", message: "You cancelled.", action: "Retry." },
    });
    expect(declined).toContain("No funds moved.");
    expect(declined).not.toContain("data-step");
  });

  it("keeps the amount and the recipient next to the status in every phase", () => {
    const states: Exclude<TxLifecycleState, { phase: "idle" }>[] = [
      { phase: "building", label: "Building" },
      { phase: "awaiting-signature", label: "Approve in Eternl." },
      { phase: "signed", txHash: TX, feeLovelace: 312_645n },
      { phase: "submitting", txHash: TX },
      { phase: "confirming", txHash: TX },
      { phase: "submitted", txHash: TX },
      { phase: "submission-uncertain", txHash: TX },
      { phase: "rejected", txHash: TX },
      { phase: "confirmed", txHash: TX },
    ];
    const summary = { what: "Contribution of 50 tADA", to: "this campaign's contract" };
    for (const state of states) {
      const html = render({ ...state, summary });
      expect(html, state.phase).toContain("Contribution of 50 tADA");
      expect(html, state.phase).toContain("this campaign&#x27;s contract");
    }
  });

  it("links to the explorer only where a public one exists", () => {
    const state = { phase: "confirmed", txHash: TX } as const;
    expect(render(state)).toContain(`https://preprod.cardanoscan.io/transaction/${TX}`);

    const devnet = renderToStaticMarkup(
      <TxStatus state={state} plan={{ kind: "devnet", network: "preprod" }} />,
    );
    expect(devnet).not.toContain("cardanoscan");
  });
});
