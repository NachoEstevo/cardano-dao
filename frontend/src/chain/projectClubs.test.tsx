import { KoiosProvider, serializeData } from "@meshsdk/core";
import { clubBalance, clubDatum, getDeployment, resolveCampaignProtocol, settingsRefFor } from "cardao-build-off-chain";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectRounds } from "../components/club/ProjectClubs";
import { ClubStatement } from "../views/ClubsView";
import { clubDemoProject, demoClubs, loadClubDetail } from "./clubs";
import { readProjectClubs } from "./projectClubs";
import * as providers from "./provider";
import * as receipts from "./receiptSource";

const plan = {
  kind: "koios-proxy", network: "preprod", transport: "koios", endpoint: "/chain", label: "", detail: "",
} as const;
const registry = getDeployment("preprod")!;
const campaign = resolveCampaignProtocol({ settings: settingsRefFor(registry.settings, 0), networkId: 0 });
const anotherProject = "cc".repeat(32);

afterEach(() => vi.restoreAllMocks());

it("replays archived settlements for their source campaign when both public reads fail", async () => {
  vi.spyOn(providers, "createMeshProvider").mockRejectedValue(new Error("No live service"));
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("No index"));
  const page = await readProjectClubs(plan, campaign, clubDemoProject, 0);
  expect(page).toMatchObject({ unavailable: true, liveUnavailable: true, unverified: 0, next: false });
  expect(page.settled.map(c => c.id).sort()).toEqual(demoClubs.map(c => c.id).sort());
  expect(page.settled.every(c => c.archived)).toBe(true);
  const html = renderToStaticMarkup(<ProjectRounds page={page} />);
  for (const { id } of demoClubs) expect(html).toContain(`href="#/club/${id}"`);
  expect(html).toContain("Archived settlement");
  expect(html).toContain("Some settlements may be missing");
  expect(html).toContain("Could not check live clubs");
  expect((await readProjectClubs(plan, campaign, anotherProject, 0)).settled).toEqual([]);
});

it("verifies a public settlement even if the club was never bundled with the app", async () => {
  const { id } = demoClubs[0];
  const archive = receipts.receiptSource("club", registry.club!.scriptHash);
  const rows = await archive.reader(id, async () => { throw new Error("Fixture missing"); });
  vi.spyOn(receipts, "receiptSource").mockReturnValue({
    ids: [], archived: () => false, reader: async (_, read) => read,
  });
  vi.spyOn(providers, "createMeshProvider").mockRejectedValue(new Error("No live service"));
  vi.spyOn(globalThis, "fetch").mockImplementation(async url => {
    const path = String(url).slice(plan.endpoint.length);
    return Response.json(path.startsWith("/policy_asset_mints")
      ? [{ asset_name: id, creation_time: 1 }] : await rows(path));
  });
  const page = await readProjectClubs(plan, campaign, clubDemoProject, 0);
  expect(page).toMatchObject({ unavailable: false, liveUnavailable: true, unverified: 0, settled: [{ id, archived: false }] });
});

it("checks live tokens once, filters by campaign ID and keeps failed verifications out of the links", async () => {
  const { club, protocol } = await loadClubDetail(plan, campaign, demoClubs[0].id);
  const ids = Array.from({ length: 7 }, (_, i) => String(i).repeat(64));
  const live = (id: string, campaignId: string) => ({
    input: { txHash: id, outputIndex: 0 },
    output: {
      address: protocol.address,
      plutusData: serializeData(clubDatum({ ...club, terms: { ...club.terms, campaignId } })),
      amount: [
        { unit: protocol.policyId + id, quantity: "1" },
        { unit: "lovelace", quantity: String(clubBalance(club)) },
      ],
    },
  });
  const provider = new KoiosProvider("https://example.invalid");
  const addressRead = vi.spyOn(provider, "fetchAddressUTxOs").mockResolvedValue([
    live(ids[0]!, anotherProject), live(ids[1]!, clubDemoProject),
  ]);
  vi.spyOn(providers, "createMeshProvider").mockResolvedValue(provider);
  const network = vi.spyOn(globalThis, "fetch").mockImplementation(async url => {
    if (String(url).includes("policy_asset_mints")) {
      return Response.json(ids.map(asset_name => ({ asset_name, creation_time: 1 })));
    }
    if (String(url).endsWith(ids[2]!)) throw new Error("History unavailable");
    return Response.json([]);
  });
  const page = await readProjectClubs(plan, campaign, anotherProject, 6);
  expect(addressRead).toHaveBeenCalledTimes(1);
  expect(network.mock.calls[0]![0]).toContain(`_asset_policy=${protocol.policyId}&order=creation_time.desc,asset_name.asc&limit=7&offset=6`);
  expect(network).toHaveBeenCalledTimes(5);
  expect(network.mock.calls.some(([url]) => String(url).includes(ids[6]!))).toBe(false);
  expect(page.active.map(c => c.id)).toEqual([ids[0]]);
  expect(page).toMatchObject({ next: true, unavailable: false, liveUnavailable: false, settled: [], unverified: 4 });
  const html = renderToStaticMarkup(<ProjectRounds page={page} />);
  expect(html).toContain(`href="#/club/${ids[0]}"`);
  expect(html.match(/href="#\/club\//g)).toHaveLength(1);
  expect(html).toContain("Some club IDs could not be verified");
  await expect(readProjectClubs(plan, campaign, anotherProject, -1)).rejects.toThrow("offset");
  await expect(readProjectClubs({ ...plan, network: "mainnet" }, campaign, anotherProject, 0)).rejects.toThrow("Preprod");
  expect(addressRead).toHaveBeenCalledTimes(1);
  const detail = await loadClubDetail(plan, campaign, ids[0]!);
  const statement = renderToStaticMarkup(<ClubStatement detail={detail} plan={plan} now={0} />);
  expect(statement).toContain(`href="#/treasuries/new/club/${ids[0]}"`);
});
