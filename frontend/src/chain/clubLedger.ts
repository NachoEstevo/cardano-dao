import type { ClubReceipt } from "cardao-build-off-chain";
import { ledgerRow } from "./receiptLedger";

/** Report the sale in two legs. Member and grant payouts are treasury outflows, not new revenue. */
export function clubLedger(receipt: ClubReceipt, reserve: bigint) {
  const { id, club, decision, events } = receipt;
  const { terms } = club;
  const lines = ["club_id,campaign_id,entry,address_or_member_key,amount_lovelace,tx_hash"];
  const row = (entry: string, who: string, amount: bigint | "", hash: string) =>
    lines.push(ledgerRow([id, terms.campaignId, entry, who, amount, hash]));
  for (const event of events) {
    const hash = event.txHash;
    switch (event.action) {
      case "open":
        row("reserve_locked", terms.developer, reserve, hash);
        break;
      case "buy":
        row("sale_seller", terms.developer, terms.price - terms.perSale, hash);
        row("sale_treasury", "", terms.perSale, hash);
        break;
      case "vote":
        row(event.approve ? "yes" : "no", event.voter, "", hash);
        break;
      case "settle":
        row("reserve_returned", terms.developer, reserve, hash);
        if (decision.approved) row("grant", terms.beneficiary, decision.grant, hash);
        for (const share of decision.shares) row("member", share.address, share.amount, hash);
        break;
    }
    row("network_fee", "", event.fee, hash);
  }
  return lines.join("\r\n") + "\r\n";
}
