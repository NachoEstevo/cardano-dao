import type { CampaignProtocol, ClubReceipt } from "cardao-build-off-chain";
import { loadOffChainLibrary } from "../lib/offchain";
import type { CampaignClosure, ReceiptReader } from "./campaignClosure";
import { loadClubProtocol } from "./clubs";
import { receiptLedger } from "./receiptLedger";
import { campaignReceipt, receiptSource } from "./receiptSource";

export const PAGE_SIZE = 6;
export const correctedProject = "5447f764bd9c44577604cda96b0fe255d2782e73629c456fe4b7284f40aa6c29";
const idPattern = /^[0-9a-f]{64}$/;
type MintRow = { asset_name: string; creation_time: number };

type Index = { ids: string[]; next: boolean; unavailable: boolean };

/** The aggregate supply cache can lag behind actual burns. Use only asset IDs for discovery. */
export async function discover(
  policy: string, known: string[], offset: number, read: ReceiptReader,
): Promise<Index> {
  try {
    const query = `/policy_asset_mints?_asset_policy=${policy}&order=creation_time.desc,asset_name.asc&limit=${PAGE_SIZE + 1}&offset=${offset}`;
    const page = await read<MintRow>(query);
    if (page.length > PAGE_SIZE + 1 || page.some(row => !idPattern.test(row.asset_name) ||
        !Number.isSafeInteger(row.creation_time) || row.creation_time <= 0)) {
      throw new Error("Invalid project index.");
    }
    const ids = page.map(row => row.asset_name);
    if (new Set(ids).size !== ids.length) throw new Error("Duplicate project ID.");
    const next = ids.length > PAGE_SIZE;
    // A complete first page should contain every known mint, even when its supply is stale.
    if (offset === 0 && !next && known.some(id => !ids.includes(id))) {
      return { ids: [...new Set([...ids, ...known])], next, unavailable: true };
    }
    return { ids: ids.slice(0, PAGE_SIZE), next, unavailable: false };
  } catch {
    return { ids: offset === 0 ? known : [], next: false, unavailable: true };
  }
}

export type ProjectEntry = { kind: "campaign"; receipt: CampaignClosure; archived: boolean };
export type ClubEntry = { kind: "club"; receipt: ClubReceipt; archived: boolean };
type Problem = { kind: "missing" | "unverified"; target: "campaign" | "club"; id: string };
export type HistoryEntry = ProjectEntry | ClubEntry | Problem;

export async function readHistory(campaign: CampaignProtocol, offset: number, read: ReceiptReader) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 99_999) throw new Error("Invalid history offset.");
  const [lib, club] = await Promise.all([loadOffChainLibrary(), loadClubProtocol(campaign)]);
  const sources = {
    campaign: receiptSource("campaign", campaign.policyId),
    club: receiptSource("club", club.policyId),
  };
  const [projects, rounds] = await Promise.all([
    discover(campaign.policyId, sources.campaign.ids, offset, read),
    discover(club.policyId, sources.club.ids, offset, read),
  ]);
  const tasks = [
    ...projects.ids.map(id => ({ target: "campaign" as const, id })),
    ...rounds.ids.map(id => ({ target: "club" as const, id })),
  ];
  async function verify({ target, id }: typeof tasks[number]): Promise<HistoryEntry> {
    try {
      if (target === "campaign") {
        const { closure, archived } = await campaignReceipt(campaign, id, read);
        if (closure) return { kind: target, receipt: closure, archived };
      } else {
        const source = sources.club;
        const receipt = await lib.readClubReceipt(club, id, await source.reader(id, read));
        if (receipt) return { kind: target, receipt, archived: source.archived(id) };
      }
      return { kind: "missing", target, id };
    } catch {
      return { kind: "unverified", target, id };
    }
  }
  const entries: HistoryEntry[] = [];
  // Bound expensive history reads instead of issuing every chain request at once.
  for (let i = 0; i < tasks.length; i += 2) {
    entries.push(...await Promise.all(tasks.slice(i, i + 2).map(verify)));
  }
  return { entries, next: projects.next || rounds.next, unavailable: projects.unavailable || rounds.unavailable };
}

export function summarizeHistory(entries: HistoryEntry[], developer: string | null) {
  const projects = entries.filter((r): r is ProjectEntry =>
    r.kind === "campaign" && (!developer || r.receipt.live.campaign.terms.developer === developer));
  const clubs = entries.filter((r): r is ClubEntry =>
    r.kind === "club" && (!developer || r.receipt.club.terms.developer === developer));
  const unknown = entries.filter((r): r is Problem => r.kind === "unverified" || r.kind === "missing");
  let total = 0n, paid = 0n, fees = 0n, refunded = 0n, completed = 0;
  const campaigns = projects.map(({ receipt, archived }) => {
    const ledger = receiptLedger(receipt);
    total += ledger.total;
    paid += ledger.developer;
    fees += ledger.fees;
    refunded += ledger.returned - ledger.topUp;
    if (receipt.action === "pay") completed++;
    return { receipt, archived, ledger };
  }).sort((a, b) => b.receipt.at - a.receipt.at);
  let sales = 0n, grants = 0n, members = 0n;
  for (const { receipt } of clubs) {
    sales += BigInt(receipt.club.sales) * receipt.club.terms.price;
    grants += receipt.decision.grant;
    members += receipt.decision.shares.reduce((sum, p) => sum + p.amount, 0n);
  }
  return { campaigns, clubs, unknown, total, paid, fees, refunded, completed, sales, grants, members };
}
