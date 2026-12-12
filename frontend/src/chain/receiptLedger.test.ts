import { getDeployment, resolveCampaignProtocol, settingsRefFor } from "cardao-build-off-chain";
import { expect, it } from "vitest";
import { readPreprodClosure, type ReceiptReader } from "./campaignClosure";
import { workedReceiptId } from "./campaignLink";
import { receiptLedger } from "./receiptLedger";
import { clubDemoProject } from "./clubs";

const archives = import.meta.glob<Record<string, unknown[]>>("./receipts/*.json", { eager: true, import: "default" });
const protocol = resolveCampaignProtocol({ settings: settingsRefFor(getDeployment("preprod")!.settings, 0), networkId: 0 });

async function archived(id = workedReceiptId) {
  const proof = archives[`./receipts/${protocol.policyId}-${id}.json`]!;
  const read: ReceiptReader = async <T,>(path: string) => proof[path.split("?")[0]!] as T[];
  const receipt = await readPreprodClosure(protocol, id, read);
  if (!receipt) throw new Error("Missing receipt");
  return receipt;
}

it("exports the worked example by position, separating closing expenses from contributions", async () => {
  const receipt = await archived();
  const { id, campaign: { terms, positions } } = receipt.live;
  const paid = receipt.payments[0]!.txHash;
  const ledger = receiptLedger(receipt);
  expect(ledger).toMatchObject({
    total: 1_000_000_000n, developer: 294_000_000n, fees: 6_000_000n, returned: 700_000_000n, topUp: 0n,
  });
  expect(ledger.csv.split("\r\n")).toEqual([
    "campaign_id,entry,position,milestone,recipient_or_refund_address,amount_lovelace,included_top_up_lovelace,tx_hash",
    `${id},contribution_position,1,,${positions[0]!.refundTo},250000000,,`,
    `${id},contribution_position,2,,${positions[1]!.refundTo},750000000,,`,
    `${id},developer_payment,,1,${terms.developer},294000000,,${paid}`,
    `${id},protocol_fee,,1,${terms.feeTo},6000000,,${paid}`,
    `${id},refund,1,,${positions[0]!.refundTo},175000000,0,${receipt.closed}`,
    `${id},refund,2,,${positions[1]!.refundTo},525000000,0,${receipt.closed}`,
    `${id},reserve_return,,,${terms.sponsor},4853100,0,${receipt.closed}`,
    `${id},closing_network_fee,,,,299302,,${receipt.closed}`,
    "",
  ]);
});

it("replays the completed source project for both club rounds", async () => {
  const receipt = await archived(clubDemoProject);
  expect(receipt.action).toBe("pay");
  expect(receipt.live.campaign.terms).toMatchObject({ quorum: 2 });
  expect(receipt.live.campaign.terms.approvers).toHaveLength(3);
  expect(receipt.payments.map(p => [p.verifiedApprovers, p.evidence])).toEqual([
    [2, "https://github.com/NachoEstevo/cardano-dao/blob/579225ed561d826e6ed55d927d7d19bfc2e4ec91/docs/milestone-preprod.md"],
    [2, "https://github.com/NachoEstevo/cardano-dao/blob/9692061be1ddc72e7b5777ad67bdf128c7d6734e/frontend/src/chain/receiptLedger.ts"],
  ]);
  const ledger = receiptLedger(receipt);
  expect(ledger.positions.map(p => p.contributed)).toEqual([50_000_000n, 150_000_000n]);
  expect(ledger).toMatchObject({ total: 200_000_000n, developer: 196_000_000n, fees: 4_000_000n,
    returned: 0n, topUp: 0n, reserveReturned: 4_534_160n });
});

it.each([
  ["0a96a37aa87959c16281025ab3b15645f52f8a14036c3d384d903f9348346067", [4_000_000n, 6_000_000n], 3_823_010n],
  ["36bfedc5a28b2f0a511427f7dffc1382b259f5e630124607535ffd81239bd70a", [10_000_000n], 3_680_780n],
] as const)("returns all contributions for archived campaign %s", async (id, amounts, reserve) => {
  const ledger = receiptLedger(await archived(id));
  expect(ledger.positions.map(p => p.refund)).toEqual(amounts);
  expect(ledger).toMatchObject({ total: 10_000_000n, returned: 10_000_000n, topUp: 0n, reserveReturned: reserve });
  expect(ledger.csv).not.toMatch(/developer_payment|protocol_fee/);
});

it("counts the final payment once and omits a fee when there was no fee output", async () => {
  const receipt = await archived();
  const { terms } = receipt.live.campaign;
  terms.fee = 0;
  receipt.action = "pay";
  receipt.payments[0]!.developer = 300_000_000n;
  receipt.payments[0]!.protocolFee = 0n;
  receipt.payments.push({ milestone: 2, txHash: receipt.closed, evidence: "Done", developer: 700_000_000n,
    protocolFee: 0n, verifiedApprovers: 2 });
  receipt.outputs = [receipt.outputs[0]!, { role: "Developer payment", address: terms.developer, amount: 700_000_000n }];
  const ledger = receiptLedger(receipt);
  expect(ledger).toMatchObject({ total: 1_000_000_000n, developer: 1_000_000_000n, fees: 0n, returned: 0n, topUp: 0n });
  expect(ledger.csv.match(/,developer_payment,/g)).toHaveLength(2);
  expect(ledger.csv).toContain(`,developer_payment,,2,${terms.developer},700000000,,${receipt.closed}`);
  expect(ledger.csv).not.toMatch(/,refund,|,protocol_fee,/);
});

it("separates a reserve top-up from refunds even without contributors", async () => {
  const receipt = await archived();
  receipt.live.campaign.positions = [];
  receipt.live.campaign.evidence = [];
  receipt.payments = [];
  receipt.outputs = [receipt.outputs[0]!];
  receipt.outputs[0]!.amount += 12n;
  const ledger = receiptLedger(receipt);
  expect(ledger).toMatchObject({ total: 0n, returned: 0n, topUp: 0n, reserveReturned: 4_853_112n });
  expect(ledger.csv).toContain(`,reserve_return,,,${receipt.outputs[0]!.address},4853112,12,${receipt.closed}`);
  expect(ledger.csv.trim().split("\r\n")).toHaveLength(3);
});

it("preserves integers beyond Number precision and excludes free text and spreadsheet formulas", async () => {
  const receipt = await archived();
  receipt.outputs[1]!.amount = 9_007_199_254_740_993n;
  const text = '=SUM(1,2)\r\n"@data"';
  receipt.live.campaign.terms.title = receipt.live.campaign.terms.brief = text;
  receipt.reason = receipt.outputs[1]!.role = receipt.payments[0]!.evidence = text;
  const { csv } = receiptLedger(receipt);
  expect(csv).toContain(`,9007199254740993,9007199079740993,${receipt.closed}`);
  expect(csv).not.toMatch(/SUM|data|[=+@"-]/);
  receipt.live.campaign.positions[0]!.refundTo = text;
  expect(() => receiptLedger(receipt)).toThrow("Invalid ledger field");
});
