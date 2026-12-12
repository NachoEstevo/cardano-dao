import { useMemo, useState, type FormEvent } from "react";
import type { CampaignProtocol } from "cardao-build-off-chain";
import {
  clubCampaign, clubDemoProject, clubPhase, demoClubs, liveClubs, loadClubDetail, loadClubProtocol, type ClubDetail,
} from "../chain/clubs";
import type { ProviderPlan } from "../chain/config";
import { clubLedger } from "../chain/clubLedger";
import { explorerTxUrl } from "../chain/explorer";
import { formatAda, formatUtcDateTime, sanitizeOnChainText, shortenHash } from "../chain/format";
import { clubTransactions } from "../chain/pendingClub";
import type { ResolvedProtocolState } from "../chain/protocol";
import { useChainRead } from "../chain/useChainRead";
import { useNow } from "../chain/useNow";
import { AddressText, Receipt, ReceiptRow } from "../components/campaign/Receipt";
import { LedgerExport } from "../components/campaign/LedgerExport";
import { ClubActions } from "../components/club/ClubActions";
import { MemberRecovery } from "../components/MemberTransaction";
import { Button, CopyButton, Field } from "../ui";
import type { UseWalletResult } from "../wallet/useWallet";

interface Props {
  id?: string | undefined;
  providerPlan: ProviderPlan;
  protocolState: ResolvedProtocolState;
  wallet: UseWalletResult;
  onOpenWalletDialog: () => void;
}

function FindClub() {
  const [invalid, setInvalid] = useState(false);
  const find = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("club") ?? "").trim();
    const match = /(?:^|#\/club\/)([a-f0-9]{64})$/i.exec(value);
    setInvalid(!match);
    if (match) window.location.hash = "/club/" + match[1]!.toLowerCase();
  };
  return (
    <form className="stack-sm" onSubmit={find}>
      <Field label="Open a club or its receipt" placeholder="Paste a club ID or link" name="club"
        spellCheck={false} required />
      {invalid && <p role="alert">Enter a 64-character club ID or a link ending in #/club/ and the ID.</p>}
      <div><Button type="submit">Open club</Button></div>
    </form>
  );
}

function ClubList({ plan, campaign }: { plan: ProviderPlan; campaign: CampaignProtocol }) {
  const now = useNow();
  const read = useMemo(() => () => liveClubs(plan, campaign), [plan, campaign]);
  const { result, refresh, refreshing } = useChainRead(read);
  return (
    <div className="stack-md">
      <p className="lede">
        Backers fund a project. The builder can share later sales with them.
        Members vote on one expense and split the rest in proportion to what they contributed.
      </p>
      <p><a className="link" href="#/treasuries">Explore shared treasuries</a> for groups that want to fund more than one expense.</p>
      <section className="stack-sm" aria-label="Compare two settled clubs">
        <h2 className="section-title">Can the biggest backer spend alone?</h2>
        <p>One project, two sales of 100 tADA. In each round the seller kept 60 and the club received 40.
          A 10 tADA grant needed a majority of units and two keys. See where the money went.</p>
        <div className="row-actions">
          {demoClubs.map(d => <a className="btn btn--secondary btn--md" key={d.id} href={`#/club/${d.id}`}>{d.label}</a>)}
        </div>
        <p><a className="link" href={`#/campaign/${clubDemoProject}`}>Original project and milestone payments</a></p>
        <p className="field__hint">Our team ran both tests on Cardano Preprod. All amounts are test ada.</p>
      </section>
      <section className="stack-sm" aria-label="Live clubs">
        <h2 className="section-title">Live clubs</h2>
        {result === null ? <p role="status">Looking up live clubs…</p>
          : result.status === "error" ? <p role="alert">Could not load live clubs. The two archived receipts above still work.</p>
          : result.data.length === 0 ? <p>No clubs are open. Builders can open one from a funded campaign after its first payment and before its last.</p>
          : result.data.map(({ id, club }) => (
            <p key={id}><a className="link" href={`#/club/${id}`}><bdi>{sanitizeOnChainText(club.terms.offer)}</bdi></a>
              {" · "}{clubPhase(club, now)} · {formatAda(club.terms.price)} · {shortenHash(id)}</p>
          ))}
        <div><Button onClick={() => void refresh()} disabled={refreshing}>Refresh live clubs</Button></div>
      </section>
      <FindClub />
    </div>
  );
}

export function ClubStatement({ detail, plan, now }: { detail: ClubDetail; plan: ProviderPlan; now: number }) {
  const { club, summary, receipt, archived, live } = detail;
  const { terms } = club;
  const { decision, members, gross, developer, reserve } = summary;
  const id = live?.id ?? receipt?.id;
  const closed = Boolean(receipt);
  const finalVote = closed || now >= terms.voteClose;
  const link = (hash: string, label: string) =>
    <a href={explorerTxUrl(plan, hash)!} target="_blank" rel="noopener noreferrer" className="link">{label}</a>;
  return (
    <div className="stack-md">
      <p className="campaign__stage">{closed ? "Settled" : clubPhase(club, now)} · Cardano Preprod</p>
      <h2 className="section-title"><bdi>{sanitizeOnChainText(terms.offer)}</bdi></h2>
      <p>Club ID · <span className="mono">{id}</span></p>
      <p><a className="link" href={`#/campaign/${terms.campaignId}`}>See the original campaign</a>
        {terms.campaignId === clubDemoProject && " · Run by the team with test ada"}</p>
      <p>On each {formatAda(terms.price)} purchase, the seller receives {formatAda(terms.price - terms.perSale)}
        {" "}and {formatAda(terms.perSale)} goes into the club. Only payments through this contract count.</p>
      <Receipt label="Club sales">
        <ReceiptRow label={`Sales (${club.sales})`}>{formatAda(gross)}</ReceiptRow>
        <ReceiptRow label="Paid to seller">{formatAda(developer)}</ReceiptRow>
        <ReceiptRow label={closed ? "Club received" : "Treasury"}>{formatAda(decision.treasury)}</ReceiptRow>
      </Receipt>
      <section className="stack-sm" aria-label="Grant decision">
        <h2 className="section-title">{formatAda(terms.grant)} proposal</h2>
        <p><bdi>{sanitizeOnChainText(terms.proposal)}</bdi></p>
        <p>Proposed recipient · <AddressText address={terms.beneficiary} /></p>
        <p>Approval needs two member keys and more than half the units. The grant can use at most a quarter of the treasury.</p>
        <p><strong>{decision.yesKeys} of {members.length} keys in favor · {decision.yesUnits} of {decision.totalUnits} units</strong></p>
        <p>{!decision.funded ? `Voting requires at least ${formatAda(terms.grant * 4n)} in the treasury.`
          : finalVote ? decision.approved ? "Grant approved." : "The grant did not pass. Members keep the entire treasury."
          : now < terms.salesClose ? "Voting begins when sales close." : "Members can change their votes until voting closes."}</p>
      </section>
      <section className="stack-sm" aria-label="Distribution">
        <h2 className="section-title">{closed ? "Paid at settlement" : "Projected distribution at current votes"}</h2>
        <Receipt label="Club distribution">
          <ReceiptRow label="Grant">{formatAda(decision.grant)}</ReceiptRow>
          {members.map((member, index) => (
            <ReceiptRow key={member.key} label={`Member ${index + 1} · ${member.units}/${decision.totalUnits} · ${member.ballot === undefined ? "No vote" : member.ballot ? "Yes" : "No"}`}>
              {formatAda(member.amount)}
            </ReceiptRow>
          ))}
          <ReceiptRow label="Seller’s separate reserve">{formatAda(reserve)}</ReceiptRow>
        </Receipt>
        <details className="more">
          <summary>Recipients and deadlines</summary>
          <div className="more__body stack-xs">
            <p>Seller · <AddressText address={terms.developer} /></p>
            {members.map((m, i) => <p key={m.key}>Member {i + 1} · <AddressText address={m.refundTo} /></p>)}
            <p>Sales close · {formatUtcDateTime(terms.salesClose)}</p>
            <p>Voting closes · {formatUtcDateTime(terms.voteClose)}</p>
            <p>Multiple keys can belong to the same person. Voting power comes from the original campaign only.</p>
          </div>
        </details>
      </section>
      {receipt && (
        <section className="stack-sm" aria-label="Club history">
          <h2 className="section-title">{archived ? "Archived Preprod receipt" : "Preprod receipt"}</h2>
          <p>The app replays signed transactions. Check block inclusion in the explorer. Network fees are separate.</p>
          <LedgerExport label="Download club ledger (CSV)" filename={`rally-club-${receipt.id}.csv`}
            csv={clubLedger(receipt, reserve)} />
          <p>{link(receipt.projectTx, "Project at opening")}</p>
          {receipt.events.map(e => {
            const label = e.action === "vote" ? `Member ${members.findIndex(m => m.key === e.voter) + 1} voted ${e.approve ? "yes" : "no"}`
              : { open: "Club opened", buy: "Customer payment", settle: "Settlement and token burn" }[e.action];
            return <p key={e.txHash}>{link(e.txHash, label)} · {formatAda(e.fee)} fee</p>;
          })}
        </section>
      )}
      {id && (
        <section className="stack-sm" aria-label="Shared treasury">
          <h2 className="section-title">Keep working together</h2>
          <p>The draft copies the original members and their units. No funds move.
            Each member chooses whether to sign a new deposit.</p>
          <p><a className="link" href={`#/treasuries/new/club/${id}`}>Draft a shared treasury with these members</a></p>
        </section>
      )}
    </div>
  );
}

function ClubPage({ id, providerPlan, campaign, wallet, onOpenWalletDialog }: Props & { id: string; campaign: CampaignProtocol }) {
  const now = useNow();
  const read = useMemo(() => () => loadClubDetail(providerPlan, campaign, id), [providerPlan, campaign, id]);
  const { result, refreshing, refresh, lastData } = useChainRead(read);
  const deployment = useMemo(() => lastData ? null : () => loadClubProtocol(campaign), [campaign, lastData]);
  const lookup = useChainRead(deployment);
  const policy = lastData?.protocol.policyId ?? (lookup.result?.status === "ready" ? lookup.result.data.policyId : null);
  const recovery = policy && <MemberRecovery key={id} transactions={clubTransactions} unit={policy + id} plan={providerPlan} />;
  if (!result) return <>{recovery}<p role="status">Checking the club on Preprod…</p></>;
  if (result.status === "error") return (
    <div className="stack-sm">
      <p role="alert">Could not verify a live club or settlement for this ID. Check the link or try again after indexing.</p>
      {recovery}
      <div><Button onClick={() => void refresh()} disabled={refreshing}>Reload club</Button></div>
      <FindClub />
    </div>
  );
  const { live, protocol } = result.data;
  const url = new URL(`#/club/${id}`, window.location.origin + window.location.pathname).href;
  return (
    <div className="stack-md">
      <ClubStatement detail={result.data} plan={providerPlan} now={now} />
      {live ? <ClubActions key={live.id} live={live} protocol={protocol} providerPlan={providerPlan}
        wallet={wallet} onOpenWalletDialog={onOpenWalletDialog} nowMs={now} onRefresh={() => void refresh()} /> : recovery}
      <div className="row-actions">
        <CopyButton value={url} label="Copy club link" />
        {live && <Button disabled={refreshing} onClick={() => void refresh()}>Refresh</Button>}
        {demoClubs.some(d => d.id === id) && demoClubs.filter(d => d.id !== id).map(d =>
          <a className="link" key={d.id} href={`#/club/${d.id}`}>Compare · {d.label}</a>)}
      </div>
    </div>
  );
}

export function ClubsView(props: Props) {
  const { id, providerPlan, protocolState } = props;
  const campaign = clubCampaign(providerPlan, protocolState);
  return (
    <section className="container page" aria-labelledby="clubs-title">
      <header className="page__head">
        <h1 className="page__title" id="clubs-title">{id ? "Backer club" : "Backer clubs"}</h1>
        <a className="link" href={id ? "#/clubs" : "#/campaigns"}>{id ? "All backer clubs" : "Explore campaigns"}</a>
      </header>
      {protocolState.status === "loading" ? <p role="status">Checking deployment…</p>
        : !campaign ? <p role="alert">Clubs require the public Preprod deployment. Check the network and campaign settings in Explore.</p>
        : id ? <ClubPage {...props} campaign={campaign} id={id} /> : <ClubList plan={providerPlan} campaign={campaign} />}
    </section>
  );
}
