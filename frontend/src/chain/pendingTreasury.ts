import { memberTransactions } from "./pendingMember";
import { signTreasuryTx, type TreasuryQuote } from "./treasuryActions";

export const treasuryTransactions = memberTransactions<TreasuryQuote>("treasury", ({ request, tx }) =>
  request.action === "open"
    ? { unit: "open", openedId: tx.summary.treasuryId }
    : { unit: request.live.unit }, signTreasuryTx);
