import type { ClubProtocol, LiveCampaign, LiveClub } from "cardao-build-off-chain";

import { clubError, prepareClubTx, type ClubQuote, type ClubRequest } from "../../chain/clubActions";
import { formatAda, formatUtcDateTime } from "../../chain/format";
import { clubTransactions } from "../../chain/pendingClub";
import { Receipt, ReceiptRow } from "../campaign/Receipt";
import { ReviewText, useMemberTransaction, type MemberWalletProps } from "../MemberTransaction";
import { MemberWalletReview } from "../MemberWalletReview";

export type ClubWalletProps = MemberWalletProps<ClubProtocol>;

export function ClubReview({ request, summary, amounts }: {
  request: ClubRequest;
  summary: ClubQuote["tx"]["summary"];
  amounts: ClubQuote["amounts"];
}) {
  const { recipients, clubId, campaignId } = summary;
  const terms = request.action === "open" ? summary.nextClub!.terms : request.live.club.terms;
  const sale = request.action === "buy" || request.action === "open";
  const titles = { open: "Open club", buy: "Purchase", vote: "Vote", settle: "Settlement" };
  const roles = { club: "Club balance", developer: "Seller", reserve: "Reserve", grant: "Grant", member: "Member" };
  return (
    <div className="stack-sm">
      <strong>{titles[request.action]} · Preprod</strong>
      <Receipt label="Before you sign">
        <ReceiptRow label="Club ID">{clubId}</ReceiptRow>
        <ReceiptRow label="Campaign ID">{campaignId}</ReceiptRow>
        <ReceiptRow label="Offer"><ReviewText value={terms.offer} rawHex={terms.offerHex} /></ReceiptRow>
        <ReceiptRow label="Seller">{terms.developer}</ReceiptRow>
        {sale && <>
          <ReceiptRow label="Price">{formatAda(terms.price)}</ReceiptRow>
          <ReceiptRow label="Seller per sale">{formatAda(terms.price - terms.perSale)}</ReceiptRow>
          <ReceiptRow label="Club per sale">{formatAda(terms.perSale)}</ReceiptRow>
        </>}
        <ReceiptRow label="Proposal"><ReviewText value={terms.proposal} rawHex={terms.proposalHex} /></ReceiptRow>
        <ReceiptRow label="Proposed grant">{formatAda(terms.grant)}</ReceiptRow>
        <ReceiptRow label="Beneficiary">{terms.beneficiary}</ReceiptRow>
        {request.action === "settle" && (
          <ReceiptRow label="Grant paid">{formatAda(recipients.find(p => p.role === "grant")?.lovelace ?? 0n)}</ReceiptRow>
        )}
        {request.action === "open" && <>
          <ReceiptRow label="Sales close">{formatUtcDateTime(terms.salesClose)}</ReceiptRow>
          <ReceiptRow label="Voting closes">{formatUtcDateTime(terms.voteClose)}</ReceiptRow>
          {terms.members.map(member => (
            <ReceiptRow key={member.refundTo} label={`Member · ${member.units} units`}>{member.refundTo}</ReceiptRow>
          ))}
        </>}
        {request.action === "vote" && (
          <ReceiptRow label={`Vote ${request.approve ? "YES" : "NO"} with key`}>{request.voter}</ReceiptRow>
        )}
        {recipients.map(({ address, lovelace, role }) => (
          <ReceiptRow key={address} label={`${roles[role]} · ${formatAda(lovelace)}`}>{address}</ReceiptRow>
        ))}
        <MemberWalletReview amounts={amounts} />
      </Receipt>
      {request.action === "buy" && <p>The seller gets paid immediately. Delivery depends on the seller. There is no automatic refund.</p>}
      {request.action === "vote" && <p>Your public vote replaces any earlier vote from this key.</p>}
    </div>
  );
}

export function useClubTransaction(props: ClubWalletProps, source: LiveClub | LiveCampaign) {
  return useMemberTransaction(props, source, clubTransactions,
    (request, session) => prepareClubTx(request, props.protocol, props.providerPlan, session),
    clubError, quote => <ClubReview request={quote.request} summary={quote.tx.summary} amounts={quote.amounts} />);
}
