import type { LaunchReceipt } from "cardao-build-off-chain";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { LaunchProof, type LaunchProofState } from "./LaunchProof";

const sponsor = "01".repeat(28);
const developer = "02".repeat(28);
const other = "03".repeat(28);
const plan = {
  kind: "koios-proxy", network: "preprod", transport: "koios", endpoint: "/chain", label: "", detail: "",
} as const;
const launch: LaunchReceipt = {
  id: "aa".repeat(32), opened: "bb".repeat(32), fee: 300_000n,
  sponsorKey: sponsor, developerKey: developer, developerSigned: false,
  reviewersSigned: [sponsor], required: [sponsor],
};

function render(proof: LaunchProofState) {
  return renderToStaticMarkup(
    <LaunchProof proof={proof} approvers={[sponsor, other]} plan={plan} onRetry={() => {}} />,
  );
}

it("shows a sponsor who also approves as one required key", () => {
  const html = render(launch);
  expect(html).toContain("Only the sponsor key was required");
  expect(html).toContain("Developer acceptance is unverified");
  expect(html).toContain("1 of 2 approval keys");
  expect(html).toContain("This includes the sponsor key");
  expect(html).toContain("Sponsor / Approver · Signed");
  expect(html).toContain("Developer · Signature not required");
  expect(html.split(sponsor)).toHaveLength(2);
  expect(html).toContain(`https://preprod.cardanoscan.io/transaction/${launch.opened}`);
});

it("distinguishes a shared key from a jointly signed opening and from payment approval", () => {
  const same = render({ ...launch, developerKey: sponsor, developerSigned: true });
  expect(same).toContain("One key signed for both sponsor and developer");
  expect(same).toContain("Sponsor / Developer / Approver · Signed");
  const joint = render({ ...launch, developerSigned: true, reviewersSigned: [sponsor, other],
    required: [sponsor, developer, other] });
  expect(joint).toContain("sponsor and developer keys both signed");
  expect(joint).toContain("2 of 2 approval keys");
  expect(joint).toContain("One person can hold several keys");
  expect(joint).toContain("Paying the fee alone does not show acceptance");
  expect(joint).toContain("Launch signatures do not approve a payment");
  expect(joint).not.toContain("unverified");
});

it("offers a retry without claiming any signature when verification fails", () => {
  const html = render("unverified");
  expect(html).toContain("could not verify who signed");
  expect(html).toContain("Retry verification");
  expect(html).not.toContain("sponsor");
  expect(html).not.toContain("cardanoscan");
});
