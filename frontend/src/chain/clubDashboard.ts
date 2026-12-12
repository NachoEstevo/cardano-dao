import type { WalletIdentity } from "../components/campaign/campaignRoles";
import { clubPhase, type ClubDetail } from "./clubs";
import { formatAda } from "./format";

type ClubSnapshot = Pick<ClubDetail, "club" | "summary"> & { id: string };

/** Match public club data locally, even when one wallet controls several distinct roles. */
export function clubTasks(clubs: readonly ClubSnapshot[], wallet: WalletIdentity, now: number) {
  const ownsKey = (key: string) => wallet.keyHashes.includes(key.toLowerCase());
  const owns = (key: string, address: string) => ownsKey(key) || wallet.addresses.includes(address.toLowerCase());

  return clubs.map(({ id, club, summary }) => {
    const { terms } = club;
    const { members, decision, sellerKey, beneficiaryKey, reserve } = summary;
    const mine = members.filter(member => owns(member.key, member.refundTo));
    const seller = owns(sellerKey, terms.developer);
    const beneficiary = owns(beneficiaryKey, terms.beneficiary);
    const roles = [];
    if (mine.length) roles.push("Member");
    if (seller) roles.push("Seller");
    if (beneficiary) roles.push("Grant beneficiary");
    if (!roles.length) return null;

    const phase = clubPhase(club, now);
    const shares = mine.reduce((sum, member) => sum + member.amount, 0n);
    const payout = formatAda(shares + (seller ? reserve : 0n) + (beneficiary ? decision.grant : 0n));
    const fixed = phase === "Ready to settle" || (phase === "Voting window" && !decision.funded);
    const detail = seller && roles.length === 1 ? `Reserve returned at settlement · ${payout}`
      : fixed ? `At settlement · ${payout}`
      : beneficiary && roles.length === 1 ? `Grant · ${formatAda(terms.grant)} if approved`
      : phase === "Sales open" ? `Estimated payout · ${payout}, subject to final sales and votes`
      : `Estimated payout · ${payout}, subject to final votes`;
    const row = { id, offer: terms.offer, roles, detail };
    if (phase === "Ready to settle") {
      return { ...row, title: "Review settlement", date: null, priority: 1 };
    }
    if (phase === "Sales open") {
      return {
        ...row, title: seller ? "Share your club link" : "Track club sales",
        date: { label: "Sales close", ms: terms.salesClose }, priority: 2,
      };
    }
    const voters = mine.filter(member => ownsKey(member.key));
    const pending = voters.some(member => member.ballot === undefined);
    const title = !decision.funded ? "Voting unavailable · grant underfunded"
      : pending ? "Vote on the grant"
      : voters.length ? "Review or change your vote"
      : mine.length ? "Connect a member key to vote"
      : "Track the grant vote";
    return {
      ...row, title, priority: decision.funded && pending ? 0 : 2,
      date: { label: decision.funded ? "Voting closes" : "Settlement opens", ms: terms.voteClose },
    };
  }).filter(task => task !== null)
    .sort((a, b) => a.priority - b.priority || (a.date?.ms ?? 0) - (b.date?.ms ?? 0));
}
