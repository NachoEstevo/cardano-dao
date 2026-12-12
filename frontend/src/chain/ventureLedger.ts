import type { VentureEvent, VenturePayout, VentureReceipt } from "cardao-build-off-chain";
import { ledgerRow } from "./receiptLedger";

function payoutName(action: VentureEvent["action"], role: VenturePayout["role"]) {
  switch (role) {
    case "reserve": return "reserve_returned";
    case "developer": return action === "buy" ? "service_income" : "delivery_payment";
    case "fee": return "protocol_fee";
    case "refund": return "deposit_returned";
    case "share": return "sales_share";
  }
}

/** Reconcile each event, including refunds paid before the last transaction.
 * A sale enters at the full price. Its immediate developer payment leaves
 * on the same row group. Network fees belong to senders outside the project. */
export function ventureLedger(receipt: VentureReceipt) {
  const { id, events, opened, settled } = receipt;
  if (events[0]?.action !== "open" || events[0].txHash !== opened || events.at(-1)?.txHash !== settled) {
    throw new Error("Missing opening or closing project record.");
  }
  const lines = [
    "project_id,entry,address_or_payment_key,in_lovelace,out_lovelace,network_fee_lovelace,tx_hash",
  ];
  const totals = {
    backed: 0n, sales: 0n, payments: 0n, serviceIncome: 0n, protocolFee: 0n,
    reserve: 0n, returned: 0n, refunds: 0n, shares: 0n, networkFees: 0n,
  };
  let balance = 0n;
  const refunds = new Map<string, bigint>();
  const shares = new Map<string, bigint>();
  for (const e of events) {
    const row = (entry: string, address: string, received = 0n, sent = 0n, fee = 0n) => {
      lines.push(ledgerRow([id, entry, address, received, sent, fee, e.txHash]));
      balance += received - sent;
    };
    switch (e.action) {
      case "open":
        totals.reserve += e.balance;
        row("reserve_locked", e.developer, e.balance);
        break;
      case "back":
        totals.backed += e.amount;
        row("deposit", e.backer, e.amount);
        break;
      case "deliver": row("delivery", ""); break;
      case "vote": row(e.approve ? "vote_yes" : "vote_no", e.voter); break;
      case "resolve": row(e.decision.approved ? "accepted" : "declined", ""); break;
      case "buy":
        totals.sales += e.amount;
        row("service_sale", e.buyer, e.amount);
        break;
      case "settle": row("settlement", ""); break;
    }
    for (const p of e.payouts) {
      switch (p.role) {
        case "reserve": totals.returned += p.lovelace; break;
        case "fee": totals.protocolFee += p.lovelace; break;
        case "developer":
          if (e.action === "buy") totals.serviceIncome += p.lovelace;
          else totals.payments += p.lovelace;
          break;
        case "refund":
          totals.refunds += p.lovelace;
          refunds.set(p.address, p.lovelace);
          break;
        case "share":
          totals.shares += p.lovelace;
          shares.set(p.address, p.lovelace);
          break;
      }
      row(payoutName(e.action, p.role), p.address, 0n, p.lovelace);
    }
    if (balance !== e.balance) throw new Error("Project payments do not balance at " + e.txHash);
    totals.networkFees += e.fee;
    row("network_fee", "", 0n, 0n, e.fee);
  }
  if (balance !== 0n || totals.reserve !== totals.returned ||
      totals.payments + totals.protocolFee + totals.refunds !== totals.backed ||
      totals.serviceIncome + totals.shares !== totals.sales) {
    throw new Error("Incomplete project settlement.");
  }
  return { ...totals, refundByAddress: refunds, shareByAddress: shares, csv: lines.join("\r\n") + "\r\n" };
}
