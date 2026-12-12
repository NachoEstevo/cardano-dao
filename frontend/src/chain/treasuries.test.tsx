import { KoiosProvider, serializeData } from "@meshsdk/core";
import {
  getDeployment, parseLiveTreasury, resolveCampaignProtocol, settingsRefFor, treasuryBalance, treasuryDatum,
} from "cardao-build-off-chain";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { TreasuryStatement } from "../components/treasury/TreasuryStatement";
import type { ProviderPlan } from "./config";
import * as providers from "./provider";
import * as receipts from "./receiptSource";
import {
  activeTreasuryHistory, liveTreasuries, loadTreasuryDetail, loadTreasuryProtocol, treasuryExamples, treasuryPhase,
} from "./treasuries";
import { treasuryLedger } from "./treasuryLedger";

const plan: ProviderPlan = { kind: "koios-proxy", network: "preprod", endpoint: "https://example.invalid",
  transport: "koios", label: "Preprod", detail: "Offline" };
const registry = getDeployment("preprod")!;
const campaign = resolveCampaignProtocol({ settings: settingsRefFor(registry.settings, 0), networkId: 0 });

async function replay(id: string) {
  const offline = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network disabled"));
  const protocol = await loadTreasuryProtocol(campaign);
  const detail = await loadTreasuryDetail(plan, protocol, id);
  expect(offline).not.toHaveBeenCalled();
  expect(detail.archived).toBe(true);
  expect(detail.live).toBeNull();
  const receipt = detail.receipt!;
  const ledger = treasuryLedger(receipt);
  const html = renderToStaticMarkup(<TreasuryStatement detail={detail} plan={plan} now={0} />);
  expect(html).toContain("Archived Preprod receipt");
  expect(html).toContain("https://preprod.cardanoscan.io/transaction/" + receipt.settled);
  expect(html).toContain("Download treasury ledger (CSV)");
  expect(ledger.csv.match(/,network_fee,/g)).toHaveLength(receipt.events.length);
  expect(ledger.fees).toEqual(receipt.events.reduce((n, e) => n + e.fee, 0n));
  expect(ledger.csv).not.toContain(detail.treasury.terms.name);
  const rows = ledger.csv.trim().split("\r\n").slice(1).map(line => line.split(","));
  expect(rows.every(row => row.length === 8)).toBe(true);
  const total = (index: number) => rows.reduce((n, r) => n + BigInt(r[index]!), 0n);
  expect(total(3)).toBe(total(4));
  expect(total(6)).toBe(ledger.fees);
  return { ...detail, receipt, ledger, html, total };
}

afterEach(() => vi.restoreAllMocks());

it("replays the missed deposit with no provider and keeps the reserve separate", async () => {
  const { treasury, summary, receipt, ledger, html, total } = await replay(treasuryExamples.refund);
  expect(receipt.settled).toBe("7f1156b6bd3c5ee9db31ac27a95a2850ff3a4f721a5397af9f9da1c9183ccd5d");
  expect(receipt.events.map(e => e.action)).toEqual(["open", "settle"]);
  expect(summary.funded).toBe(false);
  expect(summary.deposits).toBe(25_000_000n);
  expect(summary.members.map(m => m.joined)).toEqual([true, false]);
  expect(ledger.returned).toBe(25_000_000n);
  expect(total(3)).toBe(40_000_000n);
  expect(receipt.payouts).toEqual([
    { role: "reserve", lovelace: 15_000_000n, address: treasury.terms.members[0]!.refundTo },
    { role: "member", lovelace: 25_000_000n, address: treasury.terms.members[0]!.refundTo },
  ]);
  expect(treasuryPhase(treasury, treasury.terms.fundingDeadline - 1)).toBe("funding");
  expect(treasuryPhase(treasury, treasury.terms.fundingDeadline)).toBe("refund");
  expect(html).toContain("deposits refunded");
  expect(html).toContain("Did not join");
  const modified = { ...receipt, payouts: receipt.payouts.slice(0, 1) };
  expect(() => treasuryLedger(modified)).toThrow(/reconcile/);
});

it("reconciles a sale, changed vote, approved and rejected invoices, two payouts and reserve offline", async () => {
  const { treasury, summary, receipt, ledger, html, total } = await replay(treasuryExamples.invoices);
  expect(receipt.settled).toBe("0a35ef9781e28b95ab76d8512ab7ad3be8684050aa54d5042a3660f5a84d47aa");
  expect(receipt.events.map(e => e.action)).toEqual([
    "open", "join", "buy", "propose", "vote", "vote", "vote", "resolve", "propose", "vote", "resolve", "settle",
  ]);
  expect(receipt.events.filter(e => e.action === "vote").map(e => [e.voter, e.approve])).toEqual([
    [summary.members[1]!.key, true], [summary.members[0]!.key, false],
    [summary.members[0]!.key, true], [summary.members[1]!.key, true],
  ]);
  expect(receipt.events.filter(e => e.action === "resolve")).toMatchObject([
    { txHash: "4ea0bda57b7cd901a1e9f103beb857366b421a445a064e7128da159e0c91366c", amount: 10_000_000n,
      decision: { approved: true, yesKeys: 2, yesUnits: 4, totalUnits: 4 } },
    { txHash: "3a3118af490394d63595d579e5806ebc7ee67c49d05b452355769732e0fc0626", amount: 0n,
      invoice: { amount: 15_000_000n }, decision: { approved: false, yesKeys: 1, yesUnits: 3, totalUnits: 4 } },
  ]);
  expect(summary).toMatchObject({ funded: true, deposits: 100_000_000n, gross: 20_000_000n, balance: 125_000_000n });
  expect(treasury.spent).toBe(10_000_000n);
  expect(ledger).toMatchObject({ fees: 4_256_753n, returned: 110_000_000n });
  expect(total(4)).toBe(135_000_000n);
  expect(total(5)).toBe(25_000_000n);
  expect(receipt.payouts).toEqual([
    { role: "reserve", lovelace: 15_000_000n, address: treasury.terms.members[0]!.refundTo },
    { role: "member", lovelace: 27_500_000n, address: treasury.terms.members[0]!.refundTo },
    { role: "member", lovelace: 82_500_000n, address: treasury.terms.members[1]!.refundTo },
  ]);
  expect(html).toContain("A second key was required");
  expect(html).toContain("All 12 signed transactions");
  expect(treasuryPhase(treasury, treasury.terms.closesAt - 1)).toBe("operating");
  expect(treasuryPhase(treasury, treasury.terms.closesAt)).toBe("settle");
});

it("keeps a stale opening out of the directory and distinguishes a verified close, conflict and outage", async () => {
  const { protocol, receipt, treasury } = await replay(treasuryExamples.refund);
  const source = receipts.receiptSource("treasury", protocol.policyId);
  const { id, opened } = receipt;
  const row = {
    input: { txHash: opened, outputIndex: 0 },
    output: {
      address: protocol.address, plutusData: serializeData(treasuryDatum(treasury)),
      amount: [
        { unit: protocol.policyId + id, quantity: "1" },
        { unit: "lovelace", quantity: String(treasuryBalance(treasury)) },
      ],
    },
  };
  const active = parseLiveTreasury(row, protocol)!;
  const provider = new KoiosProvider("https://example.invalid");
  vi.spyOn(provider, "fetchAddressUTxOs").mockResolvedValue([row]);
  vi.spyOn(providers, "createMeshProvider").mockResolvedValue(provider);
  expect(await liveTreasuries(plan, protocol)).toEqual([]);
  const lookup = vi.spyOn(receipts, "publicReader");
  const history = await source.reader(id, async () => { throw new Error("Missing fixture"); });
  lookup.mockReturnValue(history);
  await expect(activeTreasuryHistory(plan, protocol, active)).resolves.toMatchObject({
    status: "settled", detail: { live: null, archived: false, receipt: { settled: receipt.settled } },
  });
  lookup.mockReturnValue((path, body) => path.startsWith("/tx_cbor") ? Promise.resolve([]) : history(path, body));
  await expect(activeTreasuryHistory(plan, protocol, active)).resolves.toEqual({ status: "conflict" });
  lookup.mockReturnValue(async () => { throw new Error("Index offline"); });
  await expect(activeTreasuryHistory(plan, protocol, active)).rejects.toThrow("Index offline");
});

it("refuses a mismatched registry or malformed treasury ID before a lookup", async () => {
  const offline = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network disabled"));
  const protocol = await loadTreasuryProtocol(campaign);
  await expect(loadTreasuryDetail(plan, protocol, "../")).rejects.toThrow("Invalid treasury ID");
  const settings = { ...campaign.settings, tokenName: "abcd" };
  await expect(loadTreasuryProtocol({ ...campaign, settings })).rejects.toThrow(/treasury/i);
  expect(offline).not.toHaveBeenCalled();
});
