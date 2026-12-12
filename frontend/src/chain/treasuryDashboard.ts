import type { LiveTreasury } from "cardao-build-off-chain";

import type { WalletIdentity } from "../components/campaign/campaignRoles";
import { loadOffChainLibrary } from "../lib/offchain";
import { formatAda } from "./format";
import { treasuryPhase, treasurySummary } from "./treasuries";

export async function treasurySnapshot({ id, treasury }: Pick<LiveTreasury, "id" | "treasury">) {
  const [lib, summary] = await Promise.all([loadOffChainLibrary(), treasurySummary(treasury)]);
  // The library allocates the last lovelace and skips missing deposits. Only show these at settlement.
  const payouts = treasury.pending ? [] : lib.treasuryPayouts(treasury, treasury.terms.closesAt);
  return { id, treasury, summary, payouts };
}

type Snapshot = Awaited<ReturnType<typeof treasurySnapshot>>;

export function treasuryTasks(rows: readonly Snapshot[], wallet: WalletIdentity, now: number) {
  const ownsKey = (key: string) => wallet.keyHashes.includes(key.toLowerCase());
  const ownsAddress = (address: string) => wallet.addresses.includes(address.toLowerCase());

  return rows.map(({ id, treasury, summary, payouts }) => {
    const { terms, pending } = treasury;
    const { members, recipientKey, reserve } = summary;
    const mine = members.filter(m => ownsKey(m.key) || ownsAddress(m.refundTo));
    const founder = mine.some(m => m === members[0]);
    const roles: string[] = [];
    if (founder) roles.push("Founder");
    if (mine.some(m => m !== members[0])) roles.push("Member");
    if (pending && (ownsAddress(pending.recipient) || (recipientKey && ownsKey(recipientKey)))) roles.push("Payee");
    if (!roles.length) return null;

    const task = (title: string, detail: string, label: string, ms: number, priority: number) =>
      ({ id, name: terms.name, roles, title, detail, date: { label, ms }, priority });
    const phase = treasuryPhase(treasury, now);
    if (phase === "funding") {
      const missing = members.filter(m => !m.joined);
      const invited = mine.filter(m => !m.joined);
      if (invited.length) {
        const deposits = invited.map(m => formatAda(m.deposit));
        return task(invited.some(m => ownsKey(m.key)) ? "Join the treasury" : "Connect the invited key to join",
          deposits.length === 1 ? `Deposit ${deposits[0]}` : `Separate deposits · ${deposits.join(", ")}`,
          "Funding closes", terms.fundingDeadline, 0);
      }
      const numbers = missing.map(member => members.indexOf(member) + 1);
      return task(numbers.length === 1 ? `Follow up with member ${numbers[0]}` : `Follow up with members ${numbers.join(", ")}`,
        `${formatAda(summary.deposits)} of ${formatAda(summary.target)} deposited`,
        "Funding closes", terms.fundingDeadline, 2);
    }

    if (pending) {
      const amount = formatAda(pending.amount);
      if (phase === "resolve") {
        return task(now >= terms.closesAt ? "Resolve the invoice before settlement" : "Resolve the invoice",
          summary.decision.approved ? `Treasury pays ${amount} on resolution` : `Declined · ${amount} will not be paid`,
          "Voting ended", pending.voteClose, 1);
      }
      const voters = mine.filter(m => ownsKey(m.key));
      const uncast = voters.some(m => m.ballot === undefined);
      const title = uncast ? "Vote on the invoice"
        : voters.length ? "Review or change your vote"
        : mine.length ? "Connect a member key to vote" : "Track the invoice vote";
      return task(title, `Invoice · ${amount}`, "Voting closes", pending.voteClose, uncast ? 0 : 2);
    }

    if (phase === "operating") {
      return task("Track sales and invoices", `Balance including reserve · ${formatAda(summary.balance)}`,
        "Treasury closes", terms.closesAt, 2);
    }

    const refund = phase === "refund";
    const share = payouts.filter(p => p.role === "member" && mine.some(m => m.refundTo === p.address))
      .reduce((total, p) => total + p.lovelace, 0n);
    const detail = share ? `Your ${refund ? "refund" : "share"} · ${formatAda(share)}`
      : `No deposit to refund · ${formatAda(summary.deposits)} for other members`;
    return task(refund ? "Return deposits and the founder reserve" : "Settle the treasury",
      founder ? `${detail} + ${formatAda(reserve)} reserve` : detail,
      refund ? "Funding ended" : "Treasury closed", refund ? terms.fundingDeadline : terms.closesAt, share ? 1 : 2);
  }).filter(row => row !== null)
    .sort((a, b) => a.priority - b.priority || a.date.ms - b.date.ms);
}
