import { useMemo, useState } from "react";
import type { ProviderPlan } from "../chain/config";
import { clubCampaign } from "../chain/clubs";
import { formatAda, formatUtcDateTime, sanitizeOnChainText, shortenHash } from "../chain/format";
import { correctedProject, PAGE_SIZE, readHistory, summarizeHistory, type HistoryEntry } from "../chain/history";
import type { ResolvedProtocolState } from "../chain/protocol";
import { publicReader } from "../chain/receiptSource";
import { useChainRead } from "../chain/useChainRead";
import { AddressText, Receipt, ReceiptRow } from "../components/campaign/Receipt";
import { Button } from "../ui";

export function HistoryRows({ entries, developer }: { entries: HistoryEntry[]; developer: string | null }) {
  const data = summarizeHistory(entries, developer);
  const { campaigns, clubs, unknown } = data;
  return (
    <div className="stack-md">
      {developer && <p>Developer address · <AddressText address={developer} /></p>}
      <p>These totals cover only the verified receipts on this page. One person can use several addresses.
        A payment records what approvers signed. It cannot prove the work was good.</p>
      {!campaigns.length && !clubs.length && <p>No matching verified closures on this page.</p>}
      {campaigns.length > 0 && (
        <section className="stack-sm" aria-label="Campaign outcomes">
          <h2 className="section-title">{data.completed} fully paid · {campaigns.length - data.completed} with refunds</h2>
          <Receipt label="Project funding on this page">
            <ReceiptRow label="Contributions">{formatAda(data.total)}</ReceiptRow>
            <ReceiptRow label="Paid to developers">{formatAda(data.paid)}</ReceiptRow>
            <ReceiptRow label="Protocol fees">{formatAda(data.fees)}</ReceiptRow>
            <ReceiptRow label="Contributions returned">{formatAda(data.refunded)}</ReceiptRow>
          </Receipt>
          <p className="field__hint">Sponsor reserves, top-ups and network fees are separate.</p>
          {campaigns.map(({ receipt, archived, ledger }) => {
            const { live, action, payments, at } = receipt;
            const { terms } = live.campaign;
            return (
              <article className="action stack-xs" key={live.id}>
                <h3><a className="link" href={`#/campaign/${live.id}`}><bdi>{sanitizeOnChainText(terms.title)}</bdi></a></h3>
                <p>{action === "pay" ? "All milestones paid" : payments.length ? "Partial refund" : "Closed without a payment"}
                  {" · "}{payments.length} of {terms.milestones.length} paid · {formatUtcDateTime(at)}</p>
                <p>{formatAda(ledger.total)} funded · {formatAda(ledger.developer)} to developer · {formatAda(ledger.fees)} fees
                  {" · "}{formatAda(ledger.returned - ledger.topUp)} refunded</p>
                <p>{archived ? "Archived Preprod receipt" : "Preprod"} · {shortenHash(live.id)}
                  {!developer && <> · <a className="link" href={`#/history/${terms.developer}`}>Compare this developer address</a></>}</p>
                {live.id === correctedProject && <p>The team signed a broken evidence link in this test. See the correction on the receipt.</p>}
              </article>
            );
          })}
        </section>
      )}
      {clubs.length > 0 && (
        <section className="stack-sm" aria-label="Club outcomes">
          <h2 className="section-title">Follow-on sales</h2>
          <Receipt label="Sales on this page">
            <ReceiptRow label="Through clubs">{formatAda(data.sales)}</ReceiptRow>
            <ReceiptRow label="To sellers">{formatAda(data.sales - data.grants - data.members)}</ReceiptRow>
            <ReceiptRow label="Approved grants">{formatAda(data.grants)}</ReceiptRow>
            <ReceiptRow label="To members">{formatAda(data.members)}</ReceiptRow>
          </Receipt>
          {clubs.map(({ receipt, archived }) => (
            <p key={receipt.id}>
              <a className="link" href={`#/club/${receipt.id}`}><bdi>{sanitizeOnChainText(receipt.club.terms.offer)}</bdi></a>
              {" · "}{receipt.decision.approved ? "Grant paid" : "No grant"} · {formatAda(receipt.decision.treasury - receipt.decision.grant)} to members
              {archived ? " · Archived Preprod receipt" : " · Preprod"}
            </p>
          ))}
        </section>
      )}
      {unknown.length > 0 && (
        <section className="stack-sm" aria-label="Outside the totals">
          <h2 className="section-title">Outside the totals</h2>
          <p>These IDs have no verified closing receipt. Some may still be active. We cannot match them to a developer here.</p>
          {unknown.map(({ id, target, kind }) => (
            <p key={target + id}><a className="link" href={`#/${target}/${id}`}>{target} · {shortenHash(id)}</a>
              {" · "}{kind === "unverified" ? "Verification unavailable" : "No settlement indexed"}</p>
          ))}
        </section>
      )}
    </div>
  );
}

interface Props {
  developer: string | null;
  plan: ProviderPlan;
  protocolState: ResolvedProtocolState;
}

export function HistoryView({ developer, plan, protocolState }: Props) {
  const [offset, setOffset] = useState(0);
  const campaign = clubCampaign(plan, protocolState);
  const read = useMemo(() => campaign ? () => readHistory(campaign, offset, publicReader(plan)) : null,
    [campaign, plan, offset]);
  const { result, loading, refreshing, refresh } = useChainRead(read);
  const page = result?.status === "ready" ? result.data : null;
  return (
    <section className="container page stack-md" aria-labelledby="history-title">
      <header className="page__head">
        <h1 className="page__title" id="history-title">Project history</h1>
        <a className="link" href={developer ? "#/history" : "#/campaigns"}>{developer ? "All addresses" : "Explore campaigns"}</a>
      </header>
      <p>Cardano Preprod · Test ada only. Each page checks up to {PAGE_SIZE} campaigns and {PAGE_SIZE} clubs by creation date.</p>
      {loading || protocolState.status === "loading" ? <p role="status">Checking signed receipts…</p>
        : !campaign ? <p role="alert">History requires the public Preprod deployment. Check Network settings in Explore.</p>
        : !page ? <p role="alert">Unable to load the project history. Please retry.</p>
        : <>
            {page.unavailable && <p role="alert">The live index is unavailable or incomplete. Results may include only the archived examples.</p>}
            <HistoryRows entries={page.entries} developer={developer} />
          </>}
      {campaign && <div className="row-actions">
        {offset > 0 && <Button onClick={() => setOffset(offset - PAGE_SIZE)}>Newer</Button>}
        <Button disabled={refreshing} onClick={() => void refresh()}>Refresh history</Button>
        {page?.next && offset + PAGE_SIZE <= 99_999 &&
          <Button onClick={() => setOffset(offset + PAGE_SIZE)}>Older</Button>}
      </div>}
    </section>
  );
}
