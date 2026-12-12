import type { Club, LiveClub } from "cardao-build-off-chain";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { ClubReview } from "./ClubTransaction";

it("shows the buyer the exact recipients, total with fee and delivery risk before signing", () => {
  const terms = {
    developer: "addr_test1seller", beneficiary: "addr_test1beneficiary", members: [],
    offer: "Hosting", price: 100_000_000n, perSale: 40_000_000n,
    proposal: "Report\u202E<script>", grant: 10_000_000n, salesClose: 1, voteClose: 2, campaignId: "cc".repeat(32),
  };
  const club: Club = { terms, ballots: [], sales: 0 };
  const html = renderToStaticMarkup(<ClubReview
    request={{ action: "buy", live: { club } as LiveClub }}
    amounts={{ gross: terms.price, incoming: 0n, otherRecipients: true, fee: 300_001n, validUntil: 1,
      collateral: undefined, change: [] }}
    summary={{
      action: "buy", campaignId: terms.campaignId, clubId: "bb".repeat(32), closed: false,
      validFrom: 0, validUntil: 1, nextClub: { ...club, sales: 1 }, fee: 300_001n,
      recipients: [
        { role: "club", address: "addr_test1club", lovelace: 50_000_000n },
        { role: "developer", address: terms.developer, lovelace: 60_000_000n },
      ],
    }}
  />);
  for (const visible of [
    terms.developer, terms.beneficiary, "Report&lt;script&gt;", "60 tADA", "40 tADA",
    "-100.300001 tADA", "0.300001 tADA", "no automatic refund",
  ]) expect(html).toContain(visible);
  expect(html).not.toContain("\u202E");
});
