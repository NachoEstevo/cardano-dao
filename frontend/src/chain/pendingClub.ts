import { signClubTx, type ClubQuote } from "./clubActions";
import { memberTransactions } from "./pendingMember";

export const clubTransactions = memberTransactions<ClubQuote>("club", ({ request, tx }) =>
  request.action === "open"
    ? { unit: request.source.unit, openedId: tx.summary.clubId }
    : { unit: request.live.unit }, signClubTx);

export const {
  read: readPendingClub, clear: clearPendingClub, submit: submitReviewedClub, check: checkPendingClub,
} = clubTransactions;
