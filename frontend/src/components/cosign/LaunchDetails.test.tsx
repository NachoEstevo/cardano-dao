import type { StrictLaunchReview } from "cardao-build-off-chain";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LaunchDetails, launchPicture, type LaunchPlan } from "./LaunchDetails";

const sponsor = "11".repeat(28);
const developer = "22".repeat(28);
const approver = "33".repeat(28);
const id = "bb".repeat(32);
const deadline = Date.UTC(2027, 1, 1);
const review = {
  terms: {
    title: "Open telemetry", brief: "Build <sensors> for two sites.", sponsor: "sponsor-address",
    developer: "developer-address", feeTo: "fee-address", fee: 200, reserve: 6_000_000n,
    goal: 100, minimum: 10, fundingDeadline: deadline, approvers: [sponsor, approver], quorum: 1,
    milestones: [
      { unitPrice: 3_000_000n, deadline: deadline + 86_400_000 },
      { unitPrice: 7_000_000n, deadline: deadline + 172_800_000 },
    ],
  },
  action: "create", network: "preprod", unit: sponsor + id, txHash: "ab".repeat(32),
  validFrom: deadline - 120_000, validUntil: deadline - 60_000, networkFee: 1_234_567n,
  collateralAtRisk: 5_000_000n, payer: "sponsor-address",
  launchKeys: [sponsor, developer, approver], signed: [sponsor], missing: [developer, approver], signer: developer,
} satisfies Partial<StrictLaunchReview>;

const plan = { review, developer, sponsor, price: 10_000_000n, myKeys: [developer] };
const complete = { ...review, signer: null, signed: review.launchKeys, missing: [] };

function render(changes: Partial<LaunchPlan> = {}, {
  now = deadline - 90_000, confirmed = false, busyLabel = null,
}: { now?: number; confirmed?: boolean; busyLabel?: string | null } = {}) {
  return renderToStaticMarkup(<LaunchDetails
    plan={{ ...plan, ...changes }} unit="tADA" now={now} confirmed={confirmed} busyLabel={busyLabel}
    onConnect={vi.fn()} onSign={vi.fn()} onSubmit={vi.fn()}
  />);
}

describe("Joint launch review", () => {
  it("distinguishes accepting the launch from approving delivery and shows all terms before signing", () => {
    const html = render();
    for (const value of [
      "Open telemetry", "Build &lt;sensors&gt; for two sites.", "1,000 tADA", "10 tADA", "100 tADA",
      "2027-02-01 00:00 UTC", "2027-02-02 00:00 UTC", "2027-02-03 00:00 UTC",
      "294 tADA", "686 tADA", "6 tADA", "14 tADA", "2%", "developer-address", "fee-address",
      "sponsor-address", "1.234567 tADA", "5 tADA", "2027-01-31 23:59 UTC", review.unit, review.txHash,
      "1 of 3 launch signatures", "1 of 2", "Sign launch as developer", "does not approve a payment",
      "No funds or collateral", "sponsor can approve alone", sponsor, developer, approver,
    ]) expect(html).toContain(value);
    expect(html).not.toContain("Send launch to Cardano");
    expect(html).not.toContain("Evidence for milestone");
    expect(launchPicture(plan)).toMatchObject({
      planFor: 1_000_000_000n, spec: { paid: 0, funded: 0, shares: [3_000_000, 7_000_000], seed: id },
    });
  });

  it("labels each missing role and warns when a wallet controls both delivery and release", () => {
    const next = { ...review, signer: approver, signed: [sponsor, developer], missing: [approver] };
    const html = render({ review: next, myKeys: [developer, approver] });
    expect(html).toContain("2 of 3 launch signatures");
    expect(html).toContain("Sign launch as approver");
    expect(html).toContain("It also holds the developer key.");
    expect(html).not.toContain("Send launch");
    expect(render({ review: next, myKeys: [approver] }, { busyLabel: "Preparing" })).toContain('disabled=""');
  });

  it("keeps future approvers distinct from launch signers and waits for an explicit relay", () => {
    const developerOnly = { ...review, launchKeys: [sponsor, developer], missing: [developer], signer: null };
    const disconnected = render({ review: developerOnly, myKeys: null });
    expect(disconnected).toContain("1 of 2 launch signatures");
    expect(disconnected).toContain("Not required");
    expect(disconnected).toContain("Connect wallet");
    const unrelated = render({ review: developerOnly, myKeys: [approver] });
    expect(unrelated).toContain("This wallet has no signature to add.");
    expect(unrelated).not.toContain("Sign launch");
    const relay = render({ review: complete, myKeys: null });
    expect(relay).toContain("Send launch to Cardano");
    expect(relay).not.toContain("Connect wallet");
    expect(relay).not.toContain("Open campaign");
    const receipt = render({ review: complete, myKeys: null }, { confirmed: true });
    expect(receipt).toContain(`href="#/campaign/${id}"`);
    expect(receipt).not.toContain("Send launch");
  });

  it("hides signing and relaying when the transaction expires", () => {
    for (const candidate of [review, complete]) {
      const html = render({ review: candidate }, { now: review.validUntil });
      expect(html).toContain("Launch expired");
      expect(html).not.toContain("<button");
    }
  });
});
