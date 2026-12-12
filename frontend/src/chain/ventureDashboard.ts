import type { LiveVenture } from "cardao-build-off-chain";
import type { WalletIdentity } from "../components/campaign/campaignRoles";
import { loadOffChainLibrary } from "../lib/offchain";
import { formatAda } from "./format";
import { safeVentureText } from "./ventureActions";
import { ventureDeadline, venturePhase, ventureSummary } from "./ventures";

export async function ventureSnapshot({ id, venture }: Pick<LiveVenture, "id" | "venture">) {
  const [lib, summary] = await Promise.all([loadOffChainLibrary(), ventureSummary(venture)]);
  const payouts = venture.salesClose === null ? [] : lib.venturePayouts(venture, venture.salesClose);
  return { id, venture, summary, payouts };
}

type Snapshot = Awaited<ReturnType<typeof ventureSnapshot>>;

export function ventureTasks(rows: readonly Snapshot[], wallet: WalletIdentity, now: number) {
  const key = (hash: string) => wallet.keyHashes.includes(hash.toLowerCase());
  const owns = (hash: string, address: string) => key(hash) || wallet.addresses.includes(address.toLowerCase());
  return rows.map(({ id, venture, summary, payouts }) => {
    const { terms } = venture;
    const { backers, developerKey, decision, reserve, pool } = summary;
    const developer = owns(developerKey, terms.developer);
    const mine = backers.filter(b => owns(b.key, b.refundTo));
    const roles: string[] = [];
    if (developer) roles.push("Developer");
    if (mine.length) roles.push("Backer");
    if (!roles.length) return null;

    const name = safeVentureText(terms.title, terms.titleHex) ? terms.title : "Unreadable project title";
    const phase = venturePhase(venture, now);
    const { label, ms } = ventureDeadline(venture);
    const date = { ms, label: ms <= now ? "Available since" : label };
    const task = (title: string, detail: string, priority: number, refund = 0n) =>
      ({ id, name, roles, title, detail, date, priority, refund });
    const deposit = mine.reduce((sum, b) => sum + b.deposit, 0n);
    const paying = mine.reduce((sum, b) => b.ballot ? sum + b.deposit : sum, 0n);
    switch (phase) {
      case "funding":
        return task("Share the project", `${formatAda(summary.deposits)} of ${formatAda(summary.target)} backed`, 2);
      case "delivery":
        return developer ? task(key(developerKey) ? "Submit delivery evidence" : "Connect the developer key",
          "Backers can vote as soon as you deliver", 0)
          : task("Waiting for the developer", `${formatAda(deposit)} deposited`, 2);
      case "voting": {
        const uncast = mine.filter(b => b.ballot === undefined);
        if (uncast.length) return task(uncast.some(b => key(b.key)) ? "Review the delivery and vote" : "Connect a backer key to vote",
          `No vote means a refund for that key · ${uncast.length} pending`, 0);
        return task(mine.length ? "Review or change your vote" : "Track the delivery vote",
          `${decision.yesKeys} keys approved · ${decision.yesUnits} of ${terms.minimumYes} required units`, 2);
      }
      case "resolve": {
        const refund = deposit - (decision.approved ? paying : 0n);
        const title = decision.approved ? "Release approved deposits" : "Return the deposits and reserve";
        const detail = refund ? `Your refund · ${formatAda(refund)}`
          : decision.approved ? "Open sales and return any other deposits" : `Reserve · ${formatAda(reserve)}`;
        return task(title, detail, 1, refund);
      }
      case "sales":
      case "settle": {
        if (!paying && !developer) return task("Refund sent at resolution", "No share of subsequent sales", 3);
        if (phase === "sales") return task("Follow service sales",
          `${venture.sales} sold · ${formatAda(pool)} in the backer pool`, 2);
        const share = payouts.filter(p => p.role === "share" && mine.some(m => m.refundTo === p.address))
          .reduce((sum, p) => sum + p.lovelace, 0n);
        return task("Settle the project", [paying ? `Your sales share · ${formatAda(share)}` : "",
          developer ? `Reserve · ${formatAda(reserve)}` : ""].filter(Boolean).join(" + "), 1);
      }
    }
  }).filter(t => t != null).sort((a, b) => a.priority - b.priority || a.date.ms - b.date.ms);
}
