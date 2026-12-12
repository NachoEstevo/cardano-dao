import type { LiveTreasury, TreasuryProtocol } from "cardao-build-off-chain";

import { formatAda, formatUtcDateTime } from "../../chain/format";
import { treasuryTransactions } from "../../chain/pendingTreasury";
import { prepareTreasuryTx, treasuryError, type TreasuryQuote } from "../../chain/treasuryActions";
import { Receipt, ReceiptRow } from "../campaign/Receipt";
import { ReviewText, useMemberTransaction, type MemberWalletProps } from "../MemberTransaction";
import { MemberWalletReview } from "../MemberWalletReview";

export type TreasuryWalletProps = MemberWalletProps<TreasuryProtocol>;

const titles = {
  open: "Open treasury", join: "Deposit", buy: "Purchase", propose: "Propose invoice",
  vote: "Vote on invoice", resolve: "Resolve invoice", settle: "Close treasury",
};
const roles = {
  treasury: "Treasury balance after this action", reserve: "Founder reserve returned",
  member: "Member payout", invoice: "Invoice paid",
};

export function TreasuryReview({ quote }: { quote: TreasuryQuote }) {
  const { request, tx, payment, reserve, amounts } = quote;
  const { treasuryId, recipients, nextTreasury } = tx.summary;
  const { action } = request;
  const treasury = action === "open" ? nextTreasury! : request.live.treasury;
  const { terms } = treasury;
  const invoice = action === "propose" ? nextTreasury!.pending
    : action === "vote" || action === "resolve" ? treasury.pending : null;
  const funding = action === "open" || action === "join";

  return (
    <div className="stack-sm">
      <strong>{titles[action]} · Preprod</strong>
      <Receipt label="Before you sign">
        <ReceiptRow label="Treasury"><ReviewText value={terms.name} rawHex={terms.nameHex} /></ReceiptRow>
        <ReceiptRow label="Treasury ID">{treasuryId}</ReceiptRow>
        {funding && <>
          <ReceiptRow label="Purpose"><ReviewText value={terms.purpose} rawHex={terms.purposeHex} /></ReceiptRow>
          <ReceiptRow label="Deposit per unit">{formatAda(terms.unitPrice)}</ReceiptRow>
          {terms.members.map(({ units, refundTo }, index) => (
            <ReceiptRow key={refundTo}
              label={`${index ? "Member" : "Founder"} · ${units} units · ${formatAda(BigInt(units) * terms.unitPrice)}`}>
              {refundTo}
            </ReceiptRow>
          ))}
          <ReceiptRow label="Your deposit">{formatAda(payment)}</ReceiptRow>
          {action === "open" && <ReceiptRow label="Separate founder reserve">{formatAda(reserve)}</ReceiptRow>}
          {action === "join" && <ReceiptRow label="Member key">{request.member}</ReceiptRow>}
          <ReceiptRow label="Funding deadline">{formatUtcDateTime(terms.fundingDeadline)}</ReceiptRow>
          <ReceiptRow label="Per-invoice limit">{formatAda(terms.maxInvoice)}</ReceiptRow>
          <ReceiptRow label="Total spending limit">{formatAda(terms.spendLimit)}</ReceiptRow>
          <ReceiptRow label="Voting time">{terms.voteWindow % 60_000 === 0
            ? `${terms.voteWindow / 60_000} minutes` : `${terms.voteWindow / 1000} seconds`}</ReceiptRow>
          <ReceiptRow label="Treasury closes">{formatUtcDateTime(terms.closesAt)}</ReceiptRow>
        </>}
        {(funding || action === "buy") && <>
          <ReceiptRow label="Service"><ReviewText value={terms.offer} rawHex={terms.offerHex} /></ReceiptRow>
          <ReceiptRow label={funding ? "Future sale price" : "Price paid to the treasury"}>
            {formatAda(terms.price)}
          </ReceiptRow>
        </>}
        {invoice && <>
          <ReceiptRow label="Invoice"><ReviewText value={invoice.title} rawHex={invoice.titleHex} /></ReceiptRow>
          <ReceiptRow label="Public evidence"><ReviewText value={invoice.evidence} rawHex={invoice.evidenceHex} /></ReceiptRow>
          <ReceiptRow label="Proposer key">{invoice.proposer}</ReceiptRow>
          <ReceiptRow label="Proposed amount">{formatAda(invoice.amount)}</ReceiptRow>
          <ReceiptRow label="Proposed recipient">{invoice.recipient}</ReceiptRow>
          <ReceiptRow label="Voting closes">{formatUtcDateTime(invoice.voteClose)}</ReceiptRow>
          {action === "vote" && (
            <ReceiptRow label={`Vote ${request.approve ? "YES" : "NO"} with key`}>{request.voter}</ReceiptRow>
          )}
          {action === "resolve" && !recipients.some(p => p.role === "invoice") && (
            <ReceiptRow label="Invoice declined">{formatAda(0n)} paid</ReceiptRow>
          )}
        </>}
        {recipients.map(({ role, lovelace, address }) => (
          <ReceiptRow key={role + address} label={`${roles[role]} · ${formatAda(lovelace)}`}>{address}</ReceiptRow>
        ))}
        <MemberWalletReview amounts={amounts} />
      </Receipt>
      {funding && <p>Deposits stay locked until settlement. The founder gets the reserve back separately.</p>}
      {action === "buy" && <p>The entire price goes to the treasury immediately. Delivery is not guaranteed.
        You get no membership or automatic refund.</p>}
      {action === "propose" && <p>This uses your only proposal for the term. The recipient is paid only after approval and resolution.</p>}
      {action === "vote" && <p>Your public vote replaces any earlier vote from this key.</p>}
    </div>
  );
}

export function useTreasuryTransaction(props: TreasuryWalletProps, live: LiveTreasury | null) {
  return useMemberTransaction(props, live, treasuryTransactions,
    (request, session) => prepareTreasuryTx(request, props.protocol, props.providerPlan, session),
    treasuryError, quote => <TreasuryReview quote={quote} />);
}
