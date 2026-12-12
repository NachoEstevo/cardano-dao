import { memberTransactions } from "./pendingMember";
import { signVentureTx, type VentureQuote } from "./ventureActions";

export const ventureTransactions = memberTransactions<VentureQuote>("venture", ({ request, tx }) =>
  request.action === "open"
    ? { unit: "open", openedId: tx.summary.ventureId }
    : { unit: request.live.unit }, signVentureTx);
