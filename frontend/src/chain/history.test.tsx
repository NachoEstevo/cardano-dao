import { getDeployment, resolveCampaignProtocol, settingsRefFor } from "cardao-build-off-chain";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ReceiptReader } from "./campaignClosure";
import { clubDemoProject } from "./clubs";
import { correctedProject, readHistory, summarizeHistory } from "./history";
import { publicReader, receiptSource } from "./receiptSource";
import { HistoryRows } from "../views/HistoryView";

const registry = getDeployment("preprod")!;
const campaign = resolveCampaignProtocol({ settings: settingsRefFor(registry.settings, 0), networkId: 0 });
const projectIds = receiptSource("campaign", campaign.policyId).ids;
const clubIds = receiptSource("club", registry.club!.scriptHash).ids;
const mint = (asset_name: string) => ({ asset_name, total_supply: "1", creation_time: 1797014537 });
const offline: ReceiptReader = async () => { throw new Error("Indexer unavailable"); };

it("uses asset IDs as hints even when the supply cache still reports one token", async () => {
  const queries: string[] = [];
  const report = await readHistory(campaign, 0, async <T,>(path: string) => {
    queries.push(path);
    return (path.includes(campaign.policyId) ? projectIds : clubIds).map(mint) as T[];
  });
  expect(queries).toHaveLength(2);
  expect(queries.every(q => q.startsWith("/policy_asset_mints?") && q.endsWith("limit=7&offset=0"))).toBe(true);
  expect(report.unavailable).toBe(false);
  expect(report.next).toBe(false);
  const exampleIds = new Set([
    clubDemoProject, correctedProject, "27e0ee0b3a624aaf5e6fdda354f032205b0788a7f66220b127c8061fdc6cb258",
    "0a96a37aa87959c16281025ab3b15645f52f8a14036c3d384d903f9348346067",
    "36bfedc5a28b2f0a511427f7dffc1382b259f5e630124607535ffd81239bd70a",
    "e714c41bd7c33788d66633c3ba082d0c3f929aafee0cb85728f19dbdede1981d",
  ]);
  const sample = report.entries.filter(e => e.kind === "campaign" ? exampleIds.has(e.receipt.live.id)
    : e.kind === "club" && e.receipt.club.terms.campaignId === clubDemoProject);
  const summary = summarizeHistory(sample, null);
  expect(summary.campaigns).toHaveLength(6);
  expect(summary.clubs).toHaveLength(2);
  expect(summary).toMatchObject({
    total: 1_520_000_000n, paid: 686_000_000n, fees: 14_000_000n, refunded: 820_000_000n, completed: 2,
    sales: 200_000_000n, grants: 10_000_000n, members: 70_000_000n, unknown: [],
  });
  const address = summary.clubs[0]!.receipt.club.terms.developer;
  const byAddress = summarizeHistory(sample, address);
  expect(byAddress.campaigns.every(p => p.receipt.live.campaign.terms.developer === address)).toBe(true);
  expect(byAddress.clubs).toHaveLength(2);
  expect(summarizeHistory(sample, "different address").total).toBe(0n);
  const html = renderToStaticMarkup(<HistoryRows entries={sample} developer={null} />);
  for (const id of exampleIds) expect(html).toContain(`#/campaign/${id}`);
  expect(html).toContain(`#/history/${address}`);
  expect(html).toContain("broken evidence link");
  expect(html).toContain("820 tADA");
  expect(html).toContain("70 tADA");
});

it("keeps the offline archive available without treating partial results as a complete index", async () => {
  const report = await readHistory(campaign, 0, offline);
  expect(report.unavailable).toBe(true);
  expect(report.entries).toHaveLength(projectIds.length + clubIds.length);
  expect(report.entries.every(e => "archived" in e && e.archived)).toBe(true);
  const later = await readHistory(campaign, 6, offline);
  expect(later).toEqual({ entries: [], unavailable: true, next: false });
});

it("bounds paging and keeps a missing burn or a failed lookup out of all totals", async () => {
  const ids = Array.from({ length: 7 }, (_, i) => String(i).repeat(64));
  const lookups: string[] = [];
  const report = await readHistory(campaign, 6, async <T,>(path: string) => {
    if (path.startsWith("/policy_asset_mints")) return (path.includes(campaign.policyId) ? ids.map(mint) : []) as T[];
    lookups.push(path);
    if (path.endsWith(ids[0]!)) throw new Error("Network interrupted");
    return [];
  });
  expect(report.next).toBe(true);
  expect(lookups).toHaveLength(6);
  expect(lookups.some(q => q.includes(ids[6]!))).toBe(false);
  const summary = summarizeHistory(report.entries, null);
  expect(summary.total).toBe(0n);
  expect(summary.unknown.filter(u => u.kind === "missing")).toHaveLength(5);
  expect(summary.unknown[0]).toMatchObject({ kind: "unverified", target: "campaign", id: ids[0] });
  await expect(readHistory(campaign, -1, offline)).rejects.toThrow("offset");
});

it("does not send a malformed asset ID to another endpoint or mix networks", async () => {
  const seen: string[] = [];
  const page = await readHistory(campaign, 6, async <T,>(path: string) => {
    seen.push(path);
    return [mint("not-a-project")] as T[];
  });
  expect(page).toEqual({ entries: [], unavailable: true, next: false });
  expect(seen).toHaveLength(2);
  expect(() => publicReader({ kind: "koios-proxy", network: "mainnet", endpoint: "", transport: "koios", label: "", detail: "" }))
    .toThrow("Preprod");
});
