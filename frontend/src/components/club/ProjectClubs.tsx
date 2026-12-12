import type { CampaignProtocol } from "cardao-build-off-chain";
import { useMemo, useState } from "react";
import { clubPhase } from "../../chain/clubs";
import type { ProviderPlan } from "../../chain/config";
import { sanitizeOnChainText, shortenHash } from "../../chain/format";
import { PAGE_SIZE } from "../../chain/history";
import { readProjectClubs } from "../../chain/projectClubs";
import { useChainRead } from "../../chain/useChainRead";
import { useNow } from "../../chain/useNow";
import { Button } from "../../ui";

export function ProjectClubs({ plan, campaign, campaignId }: {
  plan: ProviderPlan; campaign: CampaignProtocol; campaignId: string;
}) {
  const [offset, setOffset] = useState<number | null>(null);
  const read = useMemo(() => offset === null ? null : () => readProjectClubs(plan, campaign, campaignId, offset),
    [plan, campaign, campaignId, offset]);
  const { result, loading, refreshing, refresh } = useChainRead(read);
  if (offset === null) {
    return <button type="button" className="link" onClick={() => setOffset(0)}>Find this project’s backer clubs</button>;
  }
  const page = result?.status === "ready" ? result.data : null;
  return (
    <section className="stack-sm" aria-label="Backer clubs for this project">
      <h2 className="section-title">Backer clubs for this project</h2>
      {loading ? <p role="status">Checking club sales and settlements…</p>
        : page ? <ProjectRounds page={page} />
        : <p role="alert">Could not check this project’s clubs. Refresh to try again.</p>}
      <div className="row-actions">
        {offset > 0 && <Button disabled={refreshing} onClick={() => setOffset(offset - PAGE_SIZE)}>Newer clubs</Button>}
        <Button disabled={refreshing} onClick={() => void refresh()}>Refresh clubs</Button>
        {page?.next && offset + PAGE_SIZE <= 99_999 &&
          <Button disabled={refreshing} onClick={() => setOffset(offset + PAGE_SIZE)}>Older clubs</Button>}
      </div>
    </section>
  );
}

export function ProjectRounds({ page }: { page: Awaited<ReturnType<typeof readProjectClubs>> }) {
  const now = useNow();
  const round = (id: string, offer: string, status: string) => (
    <p key={id}>
      <a className="link" href={`#/club/${id}`}><bdi>{sanitizeOnChainText(offer) || "Backer club"}</bdi></a>
      {" · "}{status} · {shortenHash(id)}
    </p>
  );
  return (
    <>
      {page.liveUnavailable && <p role="alert">Could not check live clubs. Refresh to try again.</p>}
      {page.unavailable && <p role="alert">The club index is incomplete or unavailable. Some settlements may be missing.</p>}
      {page.unverified > 0 && <p role="alert">Some club IDs could not be verified. Refresh after indexing.</p>}
      {page.active.map(({ id, club }) => round(id, club.terms.offer, clubPhase(club, now)))}
      {page.settled.map(({ id, club, archived }) => round(id, club.terms.offer, archived ? "Archived settlement" : "Settled"))}
      {!page.active.length && !page.settled.length && <p>No verified matches on this page.</p>}
      {page.next && <p className="field__hint">Older clubs may have more settlements for this project.</p>}
    </>
  );
}
