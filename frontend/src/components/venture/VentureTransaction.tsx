import type { LiveVenture, VentureProtocol } from "cardao-build-off-chain";

import { formatAda, formatFeePercent, formatSpan, formatUtcDateTime } from "../../chain/format";
import { ventureTransactions } from "../../chain/pendingVenture";
import { prepareVentureTx, safeVentureText, ventureError, type VentureQuote } from "../../chain/ventureActions";
import { Receipt, ReceiptRow } from "../campaign/Receipt";
import { ReviewText, useMemberTransaction, type MemberWalletProps } from "../MemberTransaction";
import { MemberWalletReview } from "../MemberWalletReview";

export type VentureWalletProps = MemberWalletProps<VentureProtocol>;

const titles = {
  open: "Open project", back: "Back project", deliver: "Publish evidence", vote: "Vote on delivery",
  resolve: "Resolve project", buy: "Buy service", settle: "Settle sales",
};
const roles = {
  venture: "Project balance after this action", reserve: "Developer reserve returned",
  developer: "Developer payment", fee: "Protocol fee", refund: "Backer refund", share: "Backer sales share",
};

function PublicText({ value, raw }: { value: string; raw?: string }) {
  return safeVentureText(value, raw)
    ? <ReviewText value={value} />
    : <em>Text hidden because it contains unreadable or invisible characters.</em>;
}

function salesPeriod(ms: number) {
  if (ms % 3_600_000 === 0) return formatSpan(ms);
  return ms % 60_000 === 0 ? `${ms / 60_000} minutes` : `${ms / 1000} seconds`;
}

export function VentureReview({ quote }: { quote: VentureQuote }) {
  const { request, tx, reserve, payment, amounts, position } = quote;
  const { ventureId, recipients, nextVenture, purchase } = tx.summary;
  const { action } = request;
  const venture = action === "open" ? nextVenture! : request.live.venture;
  const { terms } = venture;
  const funding = action === "open" || action === "back";
  const ballot = action === "vote" ? nextVenture!.ballots[0] : undefined;
  const previous = ballot && venture.ballots.find(b => b.voter === ballot.voter);
  const evidence = action === "deliver" ? nextVenture : venture;
  const salesClose = nextVenture?.salesClose ?? venture.salesClose;

  return (
    <div className="stack-sm">
      <strong>{titles[action]} · Preprod</strong>
      <Receipt label="Before you sign">
        <ReceiptRow label="Project"><PublicText value={terms.title} raw={terms.titleHex} /></ReceiptRow>
        <ReceiptRow label="Project ID">{ventureId}</ReceiptRow>
        {(funding || action === "deliver" || ballot) && <>
          <ReceiptRow label="Deliverable"><PublicText value={terms.brief} raw={terms.briefHex} /></ReceiptRow>
          <ReceiptRow label="Developer address">{terms.developer}</ReceiptRow>
        </>}
        {funding && <>
          <ReceiptRow label="Funding goal">{terms.goal} units · {formatAda(BigInt(terms.goal) * terms.unitPrice)}</ReceiptRow>
          <ReceiptRow label="Deposit per unit">{formatAda(terms.unitPrice)}</ReceiptRow>
          {action === "open" ? <ReceiptRow label="Separate developer reserve">{formatAda(reserve)}</ReceiptRow> : <>
            <ReceiptRow label="Units you back">{request.units} · {formatAda(payment)}</ReceiptRow>
            <ReceiptRow label="Your refund and sales address">{request.refundTo}</ReceiptRow>
          </>}
          <ReceiptRow label="Funding closes">{formatUtcDateTime(terms.fundingDeadline)}</ReceiptRow>
          <ReceiptRow label="Delivery due">{formatUtcDateTime(terms.deliveryDeadline)}</ReceiptRow>
        </>}
        {evidence?.evidence && (action === "deliver" || ballot || action === "resolve") && (
          <ReceiptRow label="Public evidence"><PublicText value={evidence.evidence} raw={evidence.evidenceHex} /></ReceiptRow>
        )}
        {ballot && position && <>
          <ReceiptRow label={`Vote ${ballot.approve ? "YES" : "NO"} with key`}>{ballot.voter}</ReceiptRow>
          {previous && <ReceiptRow label="Vote replaced">{previous.approve ? "YES" : "NO"}</ReceiptRow>}
          <ReceiptRow label="Your locked deposit">
            {position.units} {position.units === 1 ? "unit" : "units"} · {formatAda(BigInt(position.units) * terms.unitPrice)}
          </ReceiptRow>
          <ReceiptRow label="Your refund and sales address">{position.refundTo}</ReceiptRow>
        </>}
        {(funding || ballot || action === "deliver") && <>
          <ReceiptRow label="YES votes required">{terms.minimumYes} of {terms.goal} units from at least {terms.quorum} keys</ReceiptRow>
          <ReceiptRow label="Voting closes">{formatUtcDateTime(terms.voteClose)}</ReceiptRow>
        </>}
        {(funding || ballot) && <>
          <ReceiptRow label="Fee on approved deposits">{formatFeePercent(terms.fee)} · waived below 2 tADA</ReceiptRow>
          <ReceiptRow label="Protocol fee address">{terms.feeTo}</ReceiptRow>
          <ReceiptRow label="Sales period from resolution expiry">{salesPeriod(terms.saleWindow)}</ReceiptRow>
        </>}
        {action === "resolve" && (
          <ReceiptRow label="Decision">{nextVenture ? "Approved · open sales" : "Close and refund all deposits"}</ReceiptRow>
        )}
        {action === "resolve" && !recipients.some(p => p.role === "fee") && (
          <ReceiptRow label="Protocol fee">{formatAda(0n)}</ReceiptRow>
        )}
        {purchase && <ReceiptRow label="Buyer key for this service">{purchase.buyer}</ReceiptRow>}
        {(funding || ballot || purchase) && <>
          <ReceiptRow label="Service"><PublicText value={terms.offer} raw={terms.offerHex} /></ReceiptRow>
          <ReceiptRow label={purchase ? "Full price you pay" : "Price per sale"}>{formatAda(purchase?.price ?? terms.price)}</ReceiptRow>
          <ReceiptRow label="Added to the backer pool per sale">{formatAda(terms.perSale)}</ReceiptRow>
          {!purchase && <ReceiptRow label="Developer per sale">{formatAda(terms.price - terms.perSale)}</ReceiptRow>}
        </>}
        {salesClose !== null && <ReceiptRow label="Sales close">{formatUtcDateTime(salesClose)}</ReceiptRow>}
        {action === "settle" && (
          <ReceiptRow label="Sales pool">
            {venture.sales} {venture.sales === 1 ? "sale" : "sales"} · {formatAda(BigInt(venture.sales) * terms.perSale)}
          </ReceiptRow>
        )}
        {recipients.map(({ role, lovelace, address }) => (
          <ReceiptRow key={role + address} label={`${roles[role]} · ${formatAda(lovelace)}`}>{address}</ReceiptRow>
        ))}
        <MemberWalletReview amounts={amounts} />
      </Receipt>
      {action === "open" && <p>These terms become public and permanent. Your reserve stays locked until someone closes the project.</p>}
      {action === "back" && <p>Your deposit stays locked until someone resolves the project. If you vote YES and both
        thresholds pass, you spend the full deposit. You may receive nothing from sales.</p>}
      {action === "deliver" && <p>This evidence becomes public and cannot be replaced. It does not prove fulfillment or release funds.
        Backers decide whether to approve the work.</p>}
      {ballot && <>
        <p>Your vote is public. You can change it before voting closes. Only the last confirmed vote from this key counts.</p>
        {ballot.approve
          ? <p>If both thresholds pass, resolution spends your entire deposit permanently. You share only sales through this project.
              There may be no sales.</p>
          : <p>With a final NO, resolution returns your full deposit. You get no share of sales.</p>}
      </>}
      {action === "resolve" && nextVenture && <p>Only YES deposits pay for the work. The payment is irreversible.
        The reserve stays locked until someone settles sales.</p>}
      {purchase && <p>Payment is immediate and final. The buyer key identifies who can request this service. Arrange delivery with the developer.
        Delivery is not guaranteed. There is no automatic refund, vote or share of sales.</p>}
      {action === "settle" && <p>Settlement closes the project permanently. Only paying backers share the sales pool.</p>}
    </div>
  );
}

export function useVentureTransaction(props: VentureWalletProps, live: LiveVenture | null) {
  return useMemberTransaction(props, live, ventureTransactions,
    (request, session) => prepareVentureTx(request, props.protocol, props.providerPlan, session),
    ventureError, quote => <VentureReview quote={quote} />);
}
