import { useCallback, useEffect, useRef } from "react";
import type { CampaignProtocol } from "cardao-build-off-chain";

import { clubTasks } from "../../chain/clubDashboard";
import { clubPhase, clubSummary, liveClubs } from "../../chain/clubs";
import type { ProviderPlan } from "../../chain/config";
import { formatUtcDateTime, sanitizeOnChainText } from "../../chain/format";
import { useChainRead } from "../../chain/useChainRead";
import { Button, Icon } from "../../ui";
import type { WalletIdentity } from "../campaign/campaignRoles";

interface Props {
  readonly plan: ProviderPlan;
  readonly campaign: CampaignProtocol;
  readonly identity: WalletIdentity;
  readonly now: number;
}

export function ClubDashboard({ plan, campaign, identity, now }: Props) {
  const read = useCallback(async () => {
    const clubs = await liveClubs(plan, campaign);
    return Promise.all(clubs.map(async ({ id, club }) => ({ id, club, summary: await clubSummary(club) })));
  }, [plan, campaign]);
  const { result, refresh, refreshing } = useChainRead(read);
  // Check for last-minute purchases and votes at public deadlines, independently of wallet roles.
  const previousTick = useRef(now);
  useEffect(() => {
    const last = previousTick.current;
    previousTick.current = now;
    if (result?.status === "ready" &&
        result.data.some(({ club }) => clubPhase(club, last) !== clubPhase(club, now))) {
      void refresh();
    }
  }, [now, result, refresh]);

  const tasks = result?.status === "ready" ? clubTasks(result.data, identity, now) : [];
  return (
    <section className="tasks stack-sm" aria-labelledby="club-tasks-title">
      <h2 id="club-tasks-title" className="section-title">Your backer clubs</h2>
      {!result || refreshing ? <p role="status">Looking up live clubs…</p>
        : result.status === "error" ? <p role="alert">Could not check your clubs on Preprod. Try refreshing.</p>
        : !tasks.length ? <p>No live clubs for this wallet.</p>
        : (
          <ul>
            {tasks.map(task => (
              <li key={task.id}>
                <a className="task" href={`#/club/${task.id}`}>
                  <span className="task__copy">
                    <strong className="task__title">{task.title}</strong>
                    <span className="task__campaign"><bdi>{sanitizeOnChainText(task.offer)}</bdi></span>
                    <span>{task.roles.join(", ")} · {task.detail}</span>
                  </span>
                  <span className="task__time tabular">
                    {task.date ? <>{task.date.label}<br />{formatUtcDateTime(task.date.ms)}</> : "Now"}
                  </span>
                  <Icon icon="next" size={20} />
                </a>
              </li>
            ))}
          </ul>
        )}
      <div className="row-actions">
        {result && <Button size="sm" onClick={() => void refresh()} disabled={refreshing}>Refresh clubs</Button>}
        <a className="link" href="#/clubs">Explore backer clubs</a>
      </div>
    </section>
  );
}
