import type { CampaignClosure } from "./campaignClosure";

/** Only protocol identifiers and non-negative integer fields. Never export user-authored text. */
export function ledgerRow(cells: (string | number | bigint)[]) {
  if (cells.some(cell => !/^[a-zA-Z0-9_]*$/.test(String(cell)))) throw new Error("Invalid ledger field.");
  return cells.join(",");
}

/** The verified receipt contains aggregate positions, not individual deposit transactions. */
export function receiptLedger(receipt: CampaignClosure) {
  const { live, action, payments, outputs, closed } = receipt;
  const { terms } = live.campaign;
  const price = terms.milestones.reduce((sum, m) => sum + m.unitPrice, 0n);
  const unpaid = terms.milestones.slice(payments.length).reduce((sum, m) => sum + m.unitPrice, 0n);
  const positions = live.campaign.positions.map(({ refundTo, units }, i) => {
    const contributed = BigInt(units) * price;
    const refund = action === "refund" ? outputs[i + 1]!.amount : 0n;
    return { refundTo, contributed, refund, topUp: refund - BigInt(units) * unpaid };
  });
  const total = positions.reduce((sum, p) => sum + p.contributed, 0n);
  const returned = positions.reduce((sum, p) => sum + p.refund, 0n);
  const topUp = positions.reduce((sum, p) => sum + p.topUp, 0n);
  const developer = payments.reduce((sum, p) => sum + p.developer, 0n);
  const fees = payments.reduce((sum, p) => sum + p.protocolFee, 0n);
  const reserveReturned = outputs[0]!.amount;

  const lines = [
    "campaign_id,entry,position,milestone,recipient_or_refund_address,amount_lovelace,included_top_up_lovelace,tx_hash",
  ];
  function row(entry: string, position: number | "", milestone: number | "", address: string,
    amount: bigint, includedTopUp: bigint | "", txHash: string) {
    lines.push(ledgerRow([live.id, entry, position, milestone, address, amount, includedTopUp, txHash]));
  }
  positions.forEach((p, i) => row("contribution_position", i + 1, "", p.refundTo, p.contributed, "", ""));
  for (const p of payments) {
    row("developer_payment", "", p.milestone, terms.developer, p.developer, "", p.txHash);
    if (p.protocolFee > 0n) row("protocol_fee", "", p.milestone, terms.feeTo, p.protocolFee, "", p.txHash);
  }
  // A final payment is already in payments. Only a refund has contributor outputs after the reserve.
  if (action === "refund") {
    positions.forEach((p, i) => row("refund", i + 1, "", p.refundTo, p.refund, p.topUp, closed));
  }
  row("reserve_return", "", "", terms.sponsor, reserveReturned, reserveReturned - terms.reserve, closed);
  row("closing_network_fee", "", "", "", receipt.fee, "", closed);
  return { positions, total, developer, fees, returned, topUp, reserveReturned, csv: lines.join("\r\n") + "\r\n" };
}
