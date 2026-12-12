import type { CampaignProtocol } from "cardao-build-off-chain";

import type { ProviderPlan } from "../../chain/config";
import { formatUtcDateTime, sanitizeOnChainText, shortenHash } from "../../chain/format";
import { liveVentures, loadVentureProtocol, venturePhase } from "../../chain/ventures";
import { ventureSnapshot, ventureTasks } from "../../chain/ventureDashboard";
import { useDashboardRead } from "../../chain/useDashboardRead";
import { Button, Icon } from "../../ui";
import type { WalletIdentity } from "../campaign/campaignRoles";

async function loadVentures(plan: ProviderPlan, campaign: CampaignProtocol) {
  const ventures = await liveVentures(plan, await loadVentureProtocol(campaign));
  return Promise.all(ventures.map(ventureSnapshot));
}

export function useVentureDashboard(
  plan: ProviderPlan, campaign: CampaignProtocol | null, identity: WalletIdentity | null, now: number,
) {
  const { rows, ...read } = useDashboardRead(plan, campaign, now, loadVentures,
    ({ venture }, time) => venturePhase(venture, time));
  return { ...read, tasks: identity ? ventureTasks(rows, identity, now) : [] };
}

export function VentureDashboard({ status, tasks, refresh, refreshing }: ReturnType<typeof useVentureDashboard>) {
  return (
    <section className="tasks stack-sm" aria-labelledby="venture-tasks-title">
      <h2 id="venture-tasks-title" className="section-title">Your backer projects</h2>
      {status === "loading" || refreshing ? <p role="status">Looking up live backer projects…</p>
        : status === "error" ? <p role="alert">Could not check your backer projects on Preprod. Try refreshing.</p>
        : !tasks.length ? <p>No live backer projects for this wallet.</p>
        : (
          <ul>
            {tasks.map(task => (
              <li key={task.id}>
                <a className="task" href={`#/venture/${task.id}`}>
                  <span className="task__copy">
                    <strong className="task__title">{task.title}</strong>
                    <span className="task__campaign">
                      <bdi>{sanitizeOnChainText(task.name)}</bdi> · {shortenHash(task.id)}
                    </span>
                    <span>{task.roles.join(", ")} · {task.detail}</span>
                  </span>
                  <span className="task__time tabular">
                    {task.date.label}<br />{formatUtcDateTime(task.date.ms)}
                  </span>
                  <Icon icon="next" size={20} />
                </a>
              </li>
            ))}
          </ul>
        )}
      <div className="row-actions">
        {status !== "loading" && <Button size="sm" onClick={() => void refresh()} disabled={refreshing}>Refresh projects</Button>}
        <a className="link" href="#/ventures">Explore backer projects</a>
      </div>
    </section>
  );
}
