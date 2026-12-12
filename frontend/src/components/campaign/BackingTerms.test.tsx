import type { Campaign } from "cardao-build-off-chain";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { BackingTerms } from "./BackingTerms";
import { computeContributionPreview } from "./campaignViewModel";

const campaign: Campaign = {
  terms: {
    title: "Reporting", brief: "Publish an export tool", sponsor: "addr_sponsor", developer: "addr_dev",
    reserve: 6_000_000n, fee: 200, feeTo: "addr_fee", goal: 100, minimum: 10, fundingDeadline: 10,
    milestones: [{ unitPrice: 3_000_000n, deadline: 20 }, { unitPrice: 7_000_000n, deadline: 30 }],
    approvers: ["aa", "bb", "cc"], quorum: 2,
  },
  positions: [{ refundTo: "addr_sponsor_other", units: 15 }, { refundTo: "addr_sponsor", units: 25 }],
  evidence: [],
};

function render(source: Campaign, keyHashes: string[] | null) {
  const check = computeContributionPreview(source, 10, source.terms.sponsor);
  if (!check.ok) throw new Error(check.error);
  const identity = keyHashes && { keyHashes, addresses: [source.terms.sponsor] };
  return renderToStaticMarkup(
    <BackingTerms campaign={source} identity={identity} preview={check.preview} unit="tADA" />,
  );
}

it("separates actual sponsor backing, the reserve and the first payment on new units", () => {
  const html = render(campaign, ["aa"]);
  expect(html).toContain("250 tADA");
  expect(html).toContain("6 tADA");
  expect(html).toContain("30 tADA");
  expect(html).toContain("2 of 3");
  expect(html).toContain("cannot block");
  expect(html).toContain("No equity or guaranteed revenue");
  expect(html).toContain("vote on club funds");
});

it("describes the wallet's actual power and keeps an unknown wallet distinct", () => {
  expect(render(campaign, null)).toContain("Connect a wallet");
  expect(render(campaign, [])).toContain("no payment keys to check");
  expect(render(campaign, ["dd"])).toContain("no matching key and cannot block");
  const majority = render(campaign, ["aa", "cc"]);
  expect(majority).toContain("approve alone");
  expect(majority).toContain("can block");
});

it("distinguishes a wallet with both roles from a single key approving its own work", () => {
  const terms = {
    ...campaign.terms, developer: campaign.terms.sponsor, milestones: campaign.terms.milestones.slice(0, 1),
    approvers: ["aa"], quorum: 1,
  };
  const html = render({ ...campaign, terms, positions: campaign.positions.slice(0, 1) }, ["aa", "dd"]);
  expect(html).toContain(">0 tADA<");
  expect(html).toContain("sponsor and developer share a payment key");
  expect(html).not.toContain("signed");
  expect(html).toContain("also lists the developer address");
  expect(html).toContain("One approval key");
  expect(html).not.toContain("club");
});
