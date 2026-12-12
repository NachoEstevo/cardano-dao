import { useMemo, useState, type FormEvent } from "react";
import type { LiveVenture, VentureProtocol } from "cardao-build-off-chain";

import { clubCampaign } from "../chain/clubs";
import type { ProviderPlan } from "../chain/config";
import { formatAda, formatUtcDateTime, shortenHash } from "../chain/format";
import { discover, PAGE_SIZE } from "../chain/history";
import { ventureTransactions } from "../chain/pendingVenture";
import type { ResolvedProtocolState } from "../chain/protocol";
import { publicReader, receiptSource } from "../chain/receiptSource";
import { useChainRead } from "../chain/useChainRead";
import { useNow } from "../chain/useNow";
import {
  activeVentureHistory, liveVentures, loadVentureDetail, loadVentureProtocol,
  ventureDeadline, type VentureDetail, ventureExamples,
} from "../chain/ventures";
import { MemberRecovery } from "../components/MemberTransaction";
import { OpenVenture } from "../components/venture/OpenVenture";
import { ServiceProof } from "../components/venture/ServiceProof";
import { VentureActions } from "../components/venture/VentureActions";
import { projectTitle, VentureEvents, VentureStatement, ventureStatus } from "../components/venture/VentureStatement";
import type { AppRoute } from "../router";
import { Button, CopyButton, Field } from "../ui";
import type { UseWalletResult } from "../wallet/useWallet";

type Props = {
  route: Extract<AppRoute, { kind: "ventures" | "venture" | "new-venture" }>;
  providerPlan: ProviderPlan;
  protocolState: ResolvedProtocolState;
  wallet: UseWalletResult;
  onOpenWalletDialog: () => void;
};

type WalletProps = Pick<Props, "wallet" | "providerPlan" | "onOpenWalletDialog"> & { protocol: VentureProtocol };

const examples = [
  [ventureExamples.mixed, "Two backers approve, one gets a refund and a customer buys"],
  [ventureExamples.zero, "The work passes but nobody buys"],
  [ventureExamples.majority, "One key with 75% cannot approve alone"],
  [ventureExamples.missing, "The developer misses delivery"],
  [ventureExamples.short, "Funding falls short"],
] as const;

function FindProject() {
  const [invalid, setInvalid] = useState(false);
  function find(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("project") ?? "").trim();
    const match = /(?:^|#\/venture\/)([a-f0-9]{64})$/i.exec(value);
    setInvalid(!match);
    if (match) window.location.hash = "/venture/" + match[1]!.toLowerCase();
  }
  return (
    <form className="stack-sm" onSubmit={find}>
      <Field label="Look up a project or receipt" name="project" placeholder="Paste the project link or ID"
        spellCheck={false} required />
      {invalid && <p role="alert">Use a 64-character project ID or a link ending in #/venture/ and the ID.</p>}
      <div><Button type="submit">Find project</Button></div>
    </form>
  );
}

function Directory({ plan, protocol }: { plan: ProviderPlan; protocol: VentureProtocol }) {
  const now = useNow();
  const [offset, setOffset] = useState(0);
  const load = useMemo(() => () => liveVentures(plan, protocol), [plan, protocol]);
  const { result, refresh, refreshing } = useChainRead(load);
  const source = useMemo(() => receiptSource("venture", protocol.policyId), [protocol]);
  const index = useMemo(() => () => discover(protocol.policyId, source.ids, offset, publicReader(plan)),
    [protocol, source, offset, plan]);
  const recent = useChainRead(index);
  const page = recent.result?.status === "ready" ? recent.result.data : null;
  const featured = examples.filter(([id]) => source.archived(id));
  const ids = page?.ids.filter(id => !featured.some(([known]) => known === id) &&
    !(result?.status === "ready" && result.data.some(item => item.id === id))) ?? [];
  return (
    <div className="stack-md">
      <p className="lede">Help fund a tool you need. Review the work yourself. If you approve and the vote passes,
        you pay for the work and share in sales made here. Otherwise you get your deposit back at resolution.</p>
      <div className="row-actions">
        <a className="btn btn--primary btn--md" href="#/ventures/new">Start a backer project</a>
        <a className="link" href="#/treasuries">Run a service together</a>
      </div>
      <p className="field__hint">Preprod only. A yes vote can spend your whole deposit. There may be no sales.
        No equity or rights to payments made elsewhere. Any wallet can trigger the payments after the deadline.</p>
      {featured.length > 0 && <section className="stack-sm" aria-label="Project examples">
        <h2 className="section-title">Where did the money go?</h2>
        <p>Follow the receipts from our five test wallets. You can check every payment without connecting a wallet.</p>
        {featured.map(([id, label]) => <p key={id}><a className="link" href={`#/venture/${id}`}>{label}</a></p>)}
      </section>}
      <section className="stack-sm" aria-label="Live backer projects">
        <h2 className="section-title">Live projects</h2>
        {!result ? <p role="status">Looking up live projects…</p>
          : result.status === "error" ? <p role="alert">The live list is unavailable. You can still open archived receipts.</p>
          : !result.data.length ? <p>There are no open projects right now.</p>
          : result.data.map(({ venture: v, id }) => <div key={id} className="stack-xs">
            <p><a className="link" href={`#/venture/${id}`}><bdi>{projectTitle(v)}</bdi></a>
              {" · "}{ventureStatus(v, now)} · {formatUtcDateTime(ventureDeadline(v).ms)} · {shortenHash(id)}</p>
            <p>{v.positions.reduce((n, b) => n + b.units, 0)} of {v.terms.goal} units backed at {formatAda(v.terms.unitPrice)} each
              {" · "}{formatAda(v.terms.perSale)} shared per {formatAda(v.terms.price)} sale</p>
          </div>)}
        <div><Button disabled={refreshing || recent.refreshing} onClick={() => { void refresh(); void recent.refresh(); }}>Refresh</Button></div>
      </section>
      <FindProject />
      <section className="stack-sm" aria-label="More project records">
        <h2 className="section-title">More project records</h2>
        {page?.unavailable || recent.result?.status === "error"
          ? <p role="alert">The full index is unavailable. Use a direct link to check a receipt.</p>
          : !page ? <p role="status">Checking project history…</p>
          : !ids.length && <p>No additional IDs on this page.</p>}
        {ids.map(id => <p key={id}><a className="link mono" href={`#/venture/${id}`}>{shortenHash(id, 18, 12)}</a></p>)}
        <div className="row-actions">
          {offset > 0 && <Button onClick={() => setOffset(offset - PAGE_SIZE)}>Newer</Button>}
          {page?.next && offset + PAGE_SIZE <= 99_999 && <Button onClick={() => setOffset(offset + PAGE_SIZE)}>Older</Button>}
        </div>
      </section>
    </div>
  );
}

function Active({ detail, live, now, onRefresh, ...props }: WalletProps & {
  detail: VentureDetail; live: LiveVenture; now: number; onRefresh: () => void;
}) {
  const { providerPlan: plan, protocol } = props;
  const read = useMemo(() => () => activeVentureHistory(plan, protocol, live), [plan, protocol, live]);
  const { result, refresh, refreshing } = useChainRead(read);
  if (result?.status === "ready" && result.data.status !== "active") {
    return <>
      <MemberRecovery transactions={ventureTransactions} unit={live.unit} plan={plan} />
      {result.data.status === "settled"
        ? <>
          <VentureStatement detail={result.data.detail} plan={plan} now={now} />
          {result.data.detail.receipt && <ServiceProof history={result.data.detail.receipt} plan={plan}
            wallet={props.wallet.session} now={now} connect={props.onOpenWalletDialog} />}
        </>
        : <p role="alert">The index reports a closure but its payments could not be verified. Signing is paused.
            Refresh the project after the index catches up.</p>}
    </>;
  }
  return <>
    <VentureStatement detail={detail} plan={plan} now={now} />
    <VentureActions {...props} live={live} nowMs={now} summary={detail.summary} onRefresh={onRefresh} />
    {!result ? <p role="status">Checking the signed history…</p>
      : result.status === "error" ? <div className="stack-sm">
          <p role="alert">The latest balance is available. The full transaction history could not be verified.</p>
          <div><Button disabled={refreshing} onClick={() => void refresh()}>Check history again</Button></div>
        </div>
      : result.data.status === "active" && <>
          <ServiceProof history={result.data.history} plan={plan} wallet={props.wallet.session}
            now={now} connect={props.onOpenWalletDialog} />
          <VentureEvents history={result.data.history} plan={plan} />
        </>}
  </>;
}

function Detail({ id, ...props }: WalletProps & { id: string }) {
  const { protocol, providerPlan: plan } = props;
  const now = useNow();
  const read = useMemo(() => () => loadVentureDetail(plan, protocol, id), [plan, protocol, id]);
  const { result, refresh, refreshing } = useChainRead(read);
  const recovery = <MemberRecovery key={id} transactions={ventureTransactions} unit={protocol.policyId + id} plan={plan} />;
  if (!result) return <>{recovery}<p role="status">Checking the project and its transactions…</p></>;
  if (result.status === "error") return (
    <div className="stack-md">
      <p role="alert">We could not verify a project or receipt for this ID. Check the ID or retry after indexing.</p>
      {recovery}
      <div><Button disabled={refreshing} onClick={() => void refresh()}>Reload project</Button></div>
      <FindProject />
    </div>
  );
  const detail = result.data;
  const { live } = detail;
  const url = new URL(`#/venture/${id}`, window.location.origin + window.location.pathname).href;
  return (
    <div className="stack-md">
      <div className="row-actions">
        <CopyButton value={url} label={live ? "Copy project link" : "Copy receipt link"} />
        <span className="mono">{shortenHash(id)}</span>
        {live && <Button disabled={refreshing} onClick={() => void refresh()}>Refresh</Button>}
      </div>
      {live ? <Active {...props} detail={detail} live={live} now={now} onRefresh={() => void refresh()} />
        : <>
          <VentureStatement detail={detail} plan={plan} now={now} />
          {detail.receipt && <ServiceProof history={detail.receipt} plan={plan} wallet={props.wallet.session}
            now={now} connect={props.onOpenWalletDialog} />}
          {recovery}
        </>}
    </div>
  );
}

export function VenturesView({ route, protocolState, ...props }: Props) {
  const campaign = clubCampaign(props.providerPlan, protocolState);
  const read = useMemo(() => campaign ? () => loadVentureProtocol(campaign) : null, [campaign]);
  const { result } = useChainRead(read);
  const protocol = result?.status === "ready" ? result.data : null;
  const directory = route.kind === "ventures";
  const now = useNow();
  return (
    <section className="container page" aria-labelledby="projects-title">
      <header className="page__head">
        <h1 className="page__title" id="projects-title">
          {directory ? "Backer projects" : route.kind === "new-venture" ? "Start a backer project" : "Backer project"}
        </h1>
        <a className="link" href={directory ? "#/campaigns" : "#/ventures"}>{directory ? "Explore campaigns" : "All backer projects"}</a>
      </header>
      {protocolState.status === "loading" || (campaign && !result) ? <p role="status">Checking deployment…</p>
        : !campaign || !protocol ? <p role="alert">Backer projects require the registered Preprod deployment. Check network settings in Explore.</p>
        : directory ? <Directory plan={props.providerPlan} protocol={protocol} />
        : route.kind === "new-venture" ? <OpenVenture {...props} protocol={protocol} nowMs={now} onRefresh={() => {}} />
        : <Detail id={route.id} protocol={protocol} {...props} />}
    </section>
  );
}
