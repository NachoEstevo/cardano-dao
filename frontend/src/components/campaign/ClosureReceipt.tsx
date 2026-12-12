import type { CampaignClosure } from "../../chain/campaignClosure";
import type { ProviderPlan } from "../../chain/config";
import { explorerTxUrl } from "../../chain/explorer";
import { adaUnitForNetwork, formatAda, sanitizeOnChainText } from "../../chain/format";
import { receiptLedger } from "../../chain/receiptLedger";
import { correctedProject } from "../../chain/history";
import { Evidence } from "./Evidence";
import { LedgerExport } from "./LedgerExport";
import { AddressText, Receipt, ReceiptRow } from "./Receipt";

interface Props {
  receipt: CampaignClosure;
  plan: ProviderPlan;
  archived: boolean;
}

export function ClosureReceipt({ receipt, plan, archived }: Props) {
  const { terms } = receipt.live.campaign;
  const { payments, outputs, soleSigner } = receipt;
  const unit = adaUnitForNetwork(plan.network);
  const amount = (value: bigint) => formatAda(value, { unit });
  const { positions, total, developer, fees, returned, topUp, reserveReturned, csv } = receiptLedger(receipt);
  const refunded = receipt.action === "refund";
  const link = (hash: string, label: string) => (
    <a className="link" href={explorerTxUrl(plan, hash)!} target="_blank" rel="noopener noreferrer">{label}</a>
  );
  return (
    <section className="stack-md" aria-label="Confirmed closing receipt">
      <p>{receipt.reason} {payments.length} of {terms.milestones.length} milestones paid.</p>
      {receipt.live.id === correctedProject && (
        <p>Our team approved the first payment with a broken evidence link. The original link remains on chain.
          {" "}<a className="link" href="https://github.com/NachoEstevo/cardano-dao/blob/579225ed561d826e6ed55d927d7d19bfc2e4ec91/docs/milestone-preprod.md"
            target="_blank" rel="noopener noreferrer">Read the later report</a>. We refunded the unpaid milestone.</p>
      )}
      <Receipt label="Where the contributions went">
        <ReceiptRow label="Contributed">{amount(total)}</ReceiptRow>
        {payments.length > 0 && <ReceiptRow label="To the developer">{amount(developer)}</ReceiptRow>}
        <ReceiptRow label="Protocol fee">{amount(fees)}</ReceiptRow>
        {topUp > 0n && <ReceiptRow label="Additional funds at close">{amount(topUp)}</ReceiptRow>}
        {refunded && <ReceiptRow label="Back to contributors">{amount(returned)}</ReceiptRow>}
      </Receipt>
      <LedgerExport csv={csv} label="Download payment ledger (CSV)" filename={`rally-preprod-${receipt.live.id}.csv`} />
      {refunded && positions.length > 0 && (
        <div className="stack-xs">
          <h2 className="section-title">Contributor refunds</h2>
          <Receipt label="Refunds by contribution">
            {positions.map((p, i) => (
              <ReceiptRow key={p.refundTo} label={`#${i + 1} contributed ${amount(p.contributed)}`}>
                {amount(p.refund)} back
              </ReceiptRow>
            ))}
          </Receipt>
        </div>
      )}
      {soleSigner?.independentRefund && (
        <p>A wallet outside the campaign activated this refund after the deadline. The contributors did not need to sign.</p>
      )}
      <div className="stack-xs">
        <h2 className="section-title">Transaction history</h2>
        <p>{archived ? "Archived Preprod receipt" : "Cardano Preprod"} · Closed {new Date(receipt.at).toISOString().slice(0, 19).replace("T", " ")} UTC</p>
        <p>{link(receipt.created, "Creation transaction")}</p>
        {payments.map(p => (
          <div className="stack-xs" key={p.txHash}>
            <p>{link(p.txHash, `Milestone ${p.milestone} payment`)} · {amount(p.developer + p.protocolFee)}</p>
            <p>{p.verifiedApprovers} of {terms.approvers.length} approver keys signed. The campaign required {terms.quorum}.</p>
            <details className="more">
              <summary>Brief, evidence and payment split</summary>
              <div className="more__body stack-xs">
                <p className="story__brief"><bdi>{sanitizeOnChainText(terms.brief)}</bdi></p>
                <Evidence text={p.evidence} />
                <p>Developer · {amount(p.developer)} · <AddressText address={terms.developer} /></p>
                {p.protocolFee > 0n && <p>Protocol · {amount(p.protocolFee)} · <AddressText address={terms.feeTo} /></p>}
              </div>
            </details>
          </div>
        ))}
        {refunded && <p>{link(receipt.closed, "Refund transaction")}</p>}
        <p>The sponsor recovered {amount(reserveReturned)} separately. The sender paid a network fee of {amount(receipt.fee)} to close the campaign.</p>
      </div>
      <details className="more">
        <summary>Contributions and closing outputs</summary>
        <div className="more__body stack-xs">
          {positions.length === 0 && <p>No contributions were recorded.</p>}
          {positions.map((p, i) => <p key={p.refundTo}>
            #{i + 1} · {amount(p.contributed)} · <AddressText address={p.refundTo} />
          </p>)}
          {outputs.map((out, index) => <p key={index}>
            Output {index} · {out.role} · <strong>{amount(out.amount)}</strong><br />
            <code className="receipt-address">{out.address}</code>
          </p>)}
          {soleSigner && <p>Signing key<br /><code className="receipt-address">{soleSigner.paymentKeyHash}</code></p>}
        </div>
      </details>
    </section>
  );
}
