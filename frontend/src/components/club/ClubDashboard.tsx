import type { CampaignProtocol } from "cardao-build-off-chain";

import { clubTasks } from "../../chain/clubDashboard";
import { clubPhase, clubSummary, liveClubs } from "../../chain/clubs";
import type { ProviderPlan } from "../../chain/config";
import { formatUtcDateTime, sanitizeOnChainText } from "../../chain/format";
import { useDashboardRead } from "../../chain/useDashboardRead";
import { Button, Icon } from "../../ui";
import type { WalletIdentity } from "../campaign/campaignRoles";

async function loadClubs(plan: ProviderPlan, campaign: CampaignProtocol) {
  const clubs = await liveClubs(plan, campaign);
  return Promise.all(clubs.map(async ({ id, club }) => ({ id, club, summary: await clubSummary(club) })));
}

export function useClubDashboard(
  plan: ProviderPlan, campaign: CampaignProtocol | null, identity: WalletIdentity | null, now: number,
) {
  const { rows, ...read } = useDashboardRead(plan, campaign, now, loadClubs, ({ club }, time) => clubPhase(club, time));
  return { ...read, tasks: identity ? clubTasks(rows, identity, now) : [] };
}

export function ClubDashboard({ status, tasks, refresh, refreshing }: ReturnType<typeof useClubDashboard>) {
  return (
    <section className="tasks stack-sm" aria-labelledby="club-tasks-title">
      <h2 id="club-tasks-title" className="section-title">Your backer clubs</h2>
      {status === "loading" || refreshing ? <p role="status">Looking up live clubs…</p>
        : status === "error" ? <p role="alert">Could not check your clubs on Preprod. Try refreshing.</p>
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
        {status !== "loading" && <Button size="sm" onClick={() => void refresh()} disabled={refreshing}>Refresh clubs</Button>}
        <a className="link" href="#/clubs">Explore backer clubs</a>
      </div>
    </section>
  );
}
