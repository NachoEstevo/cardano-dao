import type { CampaignProtocol } from "cardao-build-off-chain";

import type { ProviderPlan } from "../../chain/config";
import { formatUtcDateTime, sanitizeOnChainText, shortenHash } from "../../chain/format";
import { liveTreasuries, loadTreasuryProtocol, treasuryPhase } from "../../chain/treasuries";
import { treasurySnapshot, treasuryTasks } from "../../chain/treasuryDashboard";
import { useDashboardRead } from "../../chain/useDashboardRead";
import { Button, Icon } from "../../ui";
import type { WalletIdentity } from "../campaign/campaignRoles";

async function loadTreasuries(plan: ProviderPlan, campaign: CampaignProtocol) {
  const treasuries = await liveTreasuries(plan, await loadTreasuryProtocol(campaign));
  return Promise.all(treasuries.map(treasurySnapshot));
}

export function useTreasuryDashboard(
  plan: ProviderPlan, campaign: CampaignProtocol | null, identity: WalletIdentity | null, now: number,
) {
  const { rows, ...read } = useDashboardRead(plan, campaign, now, loadTreasuries,
    ({ treasury }, time) => treasuryPhase(treasury, time));
  return { ...read, tasks: identity ? treasuryTasks(rows, identity, now) : [] };
}

export function TreasuryDashboard({ status, tasks, refresh, refreshing }: ReturnType<typeof useTreasuryDashboard>) {
  return (
    <section className="tasks stack-sm" aria-labelledby="treasury-tasks-title">
      <h2 id="treasury-tasks-title" className="section-title">Your treasuries</h2>
      {status === "loading" || refreshing ? <p role="status">Looking up live treasuries…</p>
        : status === "error" ? <p role="alert">Could not check your treasuries on Preprod. Try refreshing.</p>
        : !tasks.length ? <p>No live treasuries for this wallet.</p>
        : (
          <ul>
            {tasks.map(task => (
              <li key={task.id}>
                <a className="task" href={`#/treasury/${task.id}`}>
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
        {status !== "loading" && <Button size="sm" onClick={() => void refresh()} disabled={refreshing}>Refresh treasuries</Button>}
        <a className="link" href="#/treasuries">Explore treasuries</a>
      </div>
    </section>
  );
}
