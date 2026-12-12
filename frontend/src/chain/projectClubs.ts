import type { CampaignProtocol, Club } from "cardao-build-off-chain";
import { loadOffChainLibrary } from "../lib/offchain";
import { liveClubs, loadClubProtocol } from "./clubs";
import type { ProviderPlan } from "./config";
import { discover } from "./history";
import { publicReader, receiptSource } from "./receiptSource";

type Settlement = { id: string; club: Club; archived: boolean };

/** A mint is only a hint. Match the source in a validated live output or a replayed settlement. */
export async function readProjectClubs(
  plan: ProviderPlan, campaign: CampaignProtocol, campaignId: string, offset: number,
) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 99_999) throw new Error("Invalid club offset.");
  const read = publicReader(plan);
  const [lib, protocol] = await Promise.all([loadOffChainLibrary(), loadClubProtocol(campaign)]);
  const source = receiptSource("club", protocol.policyId);
  // Koios reads the entire address even for a single asset. Read it once per search.
  const [index, live] = await Promise.all([
    discover(protocol.policyId, source.ids, offset, read),
    liveClubs(plan, campaign).catch(() => null),
  ]);
  const active = live ?? [];
  const liveIds = new Set(active.map(c => c.id));
  const candidates = index.ids.filter(id => !liveIds.has(id));
  const settled: Settlement[] = [];
  let unverified = 0;
  async function replay(id: string) {
    return lib.readClubReceipt(protocol, id, await source.reader(id, read));
  }
  for (let i = 0; i < candidates.length; i += 2) {
    const receipts = await Promise.allSettled(candidates.slice(i, i + 2).map(replay));
    for (const result of receipts) {
      if (result.status === "rejected" || !result.value) {
        unverified++;
      } else if (result.value.club.terms.campaignId === campaignId) {
        const { id, club } = result.value;
        settled.push({ id, club, archived: source.archived(id) });
      }
    }
  }
  return {
    active: active.filter(c => c.club.terms.campaignId === campaignId), settled, unverified,
    next: index.next, unavailable: index.unavailable, liveUnavailable: live === null,
  };
}
