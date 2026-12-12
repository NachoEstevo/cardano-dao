import type { TreasuryReceipt } from "cardao-build-off-chain";
import { ledgerRow } from "./receiptLedger";

/** An invoice is an outflow only on an approved resolution. Voter choices,
 * external fees and proposal amounts must not increase the treasury balance. */
export function treasuryLedger(receipt: TreasuryReceipt) {
  const { id, events, payouts } = receipt;
  const reserve = payouts[0];
  if (reserve?.role !== "reserve") throw new Error("Missing treasury reserve.");
  const lines = [
    "treasury_id,entry,address_or_member_key,in_lovelace,out_lovelace,proposed_lovelace,network_fee_lovelace,tx_hash",
  ];
  let balance = 0n;
  let fees = 0n;
  let returned = 0n;
  for (const event of events) {
    const row = (entry: string, address: string, deposit = 0n, payout = 0n, request = 0n, fee = 0n) => {
      lines.push(ledgerRow([id, entry, address, deposit, payout, request, fee, event.txHash]));
      balance += deposit - payout;
    };
    switch (event.action) {
      case "open":
        row("reserve_locked", reserve.address, reserve.lovelace);
        row("member_deposit", event.member, event.amount);
        break;
      case "join":
        row("member_deposit", event.member, event.amount);
        break;
      case "buy":
        row("service_sale", "", event.amount);
        break;
      case "propose":
        row("invoice_proposed", event.invoice.recipient, 0n, 0n, event.invoice.amount);
        break;
      case "vote":
        row(event.approve ? "vote_yes" : "vote_no", event.voter);
        break;
      case "resolve":
        row(event.decision.approved ? "invoice_paid" : "invoice_declined", event.invoice.recipient, 0n, event.amount);
        break;
      case "settle":
        for (const p of payouts) {
          if (p.role === "member") returned += p.lovelace;
          row(p.role === "reserve" ? "reserve_returned" : "member_payout", p.address, 0n, p.lovelace);
        }
        break;
    }
    if (balance !== event.balance) throw new Error("The ledger does not reconcile at " + event.txHash);
    fees += event.fee;
    row("network_fee", "", 0n, 0n, 0n, event.fee);
  }
  if (balance || events.at(-1)?.action !== "settle") throw new Error("Incomplete treasury ledger.");
  return { fees, returned, csv: lines.join("\r\n") + "\r\n" };
}
