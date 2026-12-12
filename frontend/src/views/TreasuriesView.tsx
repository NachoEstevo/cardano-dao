import { useMemo, useState, type FormEvent } from "react";
import type { CampaignProtocol, TreasuryProtocol } from "cardao-build-off-chain";
import { clubCampaign, loadClubDetail } from "../chain/clubs";
import type { ProviderPlan } from "../chain/config";
import { sanitizeOnChainText, shortenHash } from "../chain/format";
import { discover, PAGE_SIZE } from "../chain/history";
import { treasuryTransactions } from "../chain/pendingTreasury";
import type { ResolvedProtocolState } from "../chain/protocol";
import { publicReader, receiptSource } from "../chain/receiptSource";
import { liveTreasuries, loadTreasuryDetail, loadTreasuryProtocol, treasuryExamples } from "../chain/treasuries";
import { useChainRead } from "../chain/useChainRead";
import { useNow } from "../chain/useNow";
import { MemberRecovery } from "../components/MemberTransaction";
import { OpenTreasury } from "../components/treasury/OpenTreasury";
import { TreasuryActions } from "../components/treasury/TreasuryActions";
import { LiveTreasuryEvents, TreasuryStatement, TreasuryStatus } from "../components/treasury/TreasuryStatement";
import type { AppRoute } from "../router";
import { Button, CopyButton, Field } from "../ui";
import type { UseWalletResult } from "../wallet/useWallet";

type Route = Extract<AppRoute, { kind: "treasury" | "treasuries" | "new-treasury" }>;
type Props = {
  route: Route;
  providerPlan: ProviderPlan;
  protocolState: ResolvedProtocolState;
  wallet: UseWalletResult;
  onOpenWalletDialog: () => void;
};

type WalletProps = Pick<Props, "wallet" | "providerPlan" | "onOpenWalletDialog"> & { protocol: TreasuryProtocol };

function FindTreasury() {
  const [invalid, setInvalid] = useState(false);
  function find(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("treasury") ?? "").trim();
    const match = /(?:^|#\/treasury\/)([a-f0-9]{64})$/i.exec(value);
    setInvalid(!match);
    if (match) window.location.hash = "/treasury/" + match[1]!.toLowerCase();
  }
  return (
    <form className="stack-sm" onSubmit={find}>
      <Field label="Open an invitation or receipt" name="treasury" placeholder="Paste a treasury link or ID"
        spellCheck={false} required />
      {invalid && <p role="alert">Enter a 64-character treasury ID or a link ending in #/treasury/ and the ID.</p>}
      <div><Button type="submit">Find treasury</Button></div>
    </form>
  );
}

function TreasuryList({ plan, protocol }: { plan: ProviderPlan; protocol: TreasuryProtocol }) {
  const now = useNow();
  const [offset, setOffset] = useState(0);
  const read = useMemo(() => () => liveTreasuries(plan, protocol), [plan, protocol]);
  const { result, refresh, refreshing } = useChainRead(read);
  const source = useMemo(() => receiptSource("treasury", protocol.policyId), [protocol]);
  const index = useMemo(() => () => discover(protocol.policyId, source.ids, offset, publicReader(plan)),
    [protocol, source, offset, plan]);
  const recent = useChainRead(index);
  const page = recent.result?.status === "ready" ? recent.result.data : null;
  const ids = page?.ids.filter(id => !source.archived(id) &&
    !(result?.status === "ready" && result.data.some(item => item.id === id))) ?? [];
  return (
    <div className="stack-md">
      <p className="lede">Share the cost of running a service. Agree on deposits, spending limits and an end date.
        Each team joins with its own wallet. Customers can buy the service and members can vote on invoices.</p>
      <div className="row-actions">
        <a className="btn btn--primary btn--md" href="#/treasuries/new">Start a treasury</a>
        <a className="link" href="#/clubs">Use members from a backer club</a>
      </div>
      <p className="field__hint">Test ada only. Members can lose part of their deposits to approved spending.
        There is no equity, guaranteed revenue or early individual withdrawal. An approved invoice pays a
        nonmember’s wallet. A treasury cannot yet back another campaign or receive its refunds directly.</p>
      <section className="stack-sm" aria-label="Example receipts">
        <h2 className="section-title">Two groups, two outcomes</h2>
        <p>Our team used five Preprod keys to test the rules. One group took a test payment and voted twice.
          The other never filled both seats. Follow each payment without connecting a wallet.</p>
        <div className="row-actions">
          <a className="link" href={`#/treasury/${treasuryExamples.invoices}`}>Follow two invoices</a>
          <a className="link" href={`#/treasury/${treasuryExamples.refund}`}>Check a missed deposit</a>
        </div>
      </section>
      <section className="stack-sm" aria-label="Live treasuries">
        <h2 className="section-title">Live treasuries</h2>
        {!result ? <p role="status">Looking up live treasuries…</p>
          : result.status === "error" ? <p role="alert">Could not load active treasuries. Archived receipts still work.</p>
          : !result.data.length ? <p>No treasuries are open right now.</p>
          : result.data.map(live => <p key={live.id}>
            <a className="link" href={`#/treasury/${live.id}`}><bdi>{sanitizeOnChainText(live.treasury.terms.name)}</bdi></a>
            {" · "}<TreasuryStatus live={live} now={now} /> · {shortenHash(live.id)}
          </p>)}
        <div><Button disabled={refreshing || recent.refreshing} onClick={() => { void refresh(); void recent.refresh(); }}>Refresh</Button></div>
      </section>
      <FindTreasury />
      <section className="stack-sm" aria-label="Treasury records">
        <h2 className="section-title">More treasury records</h2>
        {page?.unavailable || recent.result?.status === "error"
          ? <p role="alert">The full index is unavailable. Use a direct link to check a receipt.</p>
          : !page ? <p role="status">Loading treasury IDs…</p>
          : !ids.length && <p>There are no additional IDs on this page.</p>}
        {ids.length > 0 && <p>Open an ID to verify its current state or settlement.</p>}
        {ids.map(id => <p key={id}><a className="link mono" href={`#/treasury/${id}`}>{shortenHash(id, 18, 12)}</a></p>)}
        <div className="row-actions">
          {offset > 0 && <Button onClick={() => setOffset(offset - PAGE_SIZE)}>Newer</Button>}
          {page?.next && offset + PAGE_SIZE <= 99_999 && <Button onClick={() => setOffset(offset + PAGE_SIZE)}>Older</Button>}
        </div>
      </section>
    </div>
  );
}

function Setup({ campaign, clubId, ...props }: WalletProps & { campaign: CampaignProtocol; clubId: string | null }) {
  const now = useNow();
  const read = useMemo(() => clubId ? () => loadClubDetail(props.providerPlan, campaign, clubId) : null,
    [clubId, props.providerPlan, campaign]);
  const { result, refresh, refreshing } = useChainRead(read);
  if (clubId && !result) return <p role="status">Checking the original club and members…</p>;
  if (result?.status === "error") return (
    <div className="stack-sm">
      <p role="alert">We could not verify the selected club. No members were imported.</p>
      <div className="row-actions">
        <Button onClick={() => void refresh()} disabled={refreshing}>Retry</Button>
        <a className="link" href="#/treasuries/new">Start without a club</a>
      </div>
    </div>
  );
  const source = result?.status === "ready" ? result.data.club : null;
  return (
    <div className="stack-md">
      {source && <p>Addresses and units were copied from <a className="link" href={`#/club/${clubId}`}>the selected club</a>.
        Edit them before signing. This is a separate group. Each member must agree and deposit again.
        The club moves no funds and does not endorse these terms.</p>}
      <OpenTreasury {...props} nowMs={now} suggestedMembers={source?.terms.members} onRefresh={() => {}} />
    </div>
  );
}

function Detail({ id, ...props }: WalletProps & { id: string }) {
  const { protocol, providerPlan: plan } = props;
  const now = useNow();
  const read = useMemo(() => () => loadTreasuryDetail(plan, protocol, id), [plan, protocol, id]);
  const { result, refresh, refreshing } = useChainRead(read);
  const recovery = <MemberRecovery key={id} transactions={treasuryTransactions} unit={protocol.policyId + id} plan={plan} />;
  if (!result) return <>{recovery}<p role="status">Checking the treasury and its transactions…</p></>;
  if (result.status === "error") return (
    <div className="stack-md">
      <p role="alert">Could not verify the treasury or its settlement. Check the ID or retry after indexing.</p>
      {recovery}
      <div><Button disabled={refreshing} onClick={() => void refresh()}>Reload treasury</Button></div>
      <FindTreasury />
    </div>
  );
  const detail = result.data;
  const { live } = detail;
  const url = new URL(`#/treasury/${id}`, window.location.origin + window.location.pathname).href;
  return (
    <div className="stack-md">
      <div className="row-actions">
        <CopyButton value={url} label={live ? "Copy treasury link" : "Copy receipt link"} />
        <span className="mono">{shortenHash(id)}</span>
        {live && <Button disabled={refreshing} onClick={() => void refresh()}>Refresh</Button>}
      </div>
      {live ? (
        <LiveTreasuryEvents plan={plan} protocol={protocol} live={live} now={now} recovery={recovery}>
          <TreasuryStatement detail={detail} plan={plan} now={now} />
          <TreasuryActions {...props} live={live} nowMs={now} summary={detail.summary} onRefresh={() => void refresh()} />
        </LiveTreasuryEvents>
      ) : <>
        <TreasuryStatement detail={detail} plan={plan} now={now} />
        {recovery}
      </>}
    </div>
  );
}

export function TreasuriesView({ route, providerPlan, protocolState, wallet, onOpenWalletDialog }: Props) {
  const campaign = clubCampaign(providerPlan, protocolState);
  const read = useMemo(() => campaign ? () => loadTreasuryProtocol(campaign) : null, [campaign]);
  const { result } = useChainRead(read);
  const protocol = result?.status === "ready" ? result.data : null;
  const directory = route.kind === "treasuries";
  return (
    <section className="container page" aria-labelledby="treasuries-title">
      <header className="page__head">
        <h1 className="page__title" id="treasuries-title">
          {directory ? "Member treasuries" : route.kind === "new-treasury" ? "Start a treasury" : "Member treasury"}
        </h1>
        <a className="link" href={directory ? "#/campaigns" : "#/treasuries"}>{directory ? "Explore campaigns" : "All treasuries"}</a>
      </header>
      {protocolState.status === "loading" || (campaign && !result) ? <p role="status">Checking deployment…</p>
        : !campaign || !protocol ? <p role="alert">Treasuries require the registered Preprod deployment. Check network settings in Explore.</p>
        : directory ? <TreasuryList plan={providerPlan} protocol={protocol} />
        : route.kind === "new-treasury" ? <Setup clubId={route.clubId} campaign={campaign}
            providerPlan={providerPlan} wallet={wallet} onOpenWalletDialog={onOpenWalletDialog} protocol={protocol} />
        : <Detail id={route.id} protocol={protocol} providerPlan={providerPlan} wallet={wallet} onOpenWalletDialog={onOpenWalletDialog} />}
    </section>
  );
}
