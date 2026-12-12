import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { getDeployment, resolveCampaignProtocol, settingsRefFor } from "cardao-build-off-chain";
import { readPreprodClosure, type ReceiptReader } from "../../chain/campaignClosure";
import { workedReceiptId } from "../../chain/campaignLink";
import { WORKED_EXAMPLE_OUTCOMES } from "../../chain/format";
import { ClosureReceipt } from "./ClosureReceipt";

it("reconciles the worked example with the actual signed Preprod receipt without a wallet", async () => {
  const deployment = getDeployment("preprod")!;
  const protocol = resolveCampaignProtocol({ settings: settingsRefFor(deployment.settings, 0), networkId: 0 });
  const archives = import.meta.glob<Record<string, unknown[]>>("../../chain/receipts/*.json", { import: "default" });
  const load = archives[`../../chain/receipts/${protocol.policyId}-${workedReceiptId}.json`];
  if (!load) throw new Error("Archive the signed Preprod receipt before publishing the example");
  const proof = await load();
  const read: ReceiptReader = async <T,>(path: string) => proof[path.split("?")[0]!] as T[];
  const receipt = await readPreprodClosure(protocol, workedReceiptId, read);
  if (!receipt) throw new Error("Missing the worked example receipt");
  const outcome = WORKED_EXAMPLE_OUTCOMES.find(o => o.id === "second-milestone-missed")!;
  expect(receipt.payments).toHaveLength(outcome.paidMilestones);
  const payment = receipt.payments[0]!;
  expect(payment).toMatchObject({
    developer: outcome.developerLovelace, protocolFee: outcome.protocolLovelace, verifiedApprovers: 2,
  });
  expect(receipt.outputs.map(o => o.amount)).toEqual([4_853_100n, outcome.anaRefundLovelace, outcome.brunoRefundLovelace]);
  expect(receipt.soleSigner?.independentRefund).toBe(true);
  const render = () => renderToStaticMarkup(<ClosureReceipt receipt={receipt} archived plan={{
    kind: "koios-proxy", network: "preprod", endpoint: "/chain", transport: "koios", label: "Koios", detail: "",
  }} />);
  const html = render();
  expect(html).toContain(`download="rally-preprod-${workedReceiptId}.csv"`);
  expect(html).toContain("Download payment ledger (CSV)");
  expect(html).toContain("Copy CSV");
  expect(html).toContain("View CSV");
  const csv = (markup: string) => decodeURIComponent(markup.match(/href="data:text\/csv;charset=utf-8,([^"]+)"/)![1]!);
  expect(csv(html)).toContain(`,developer_payment,,1,${receipt.live.campaign.terms.developer},294000000,,${payment.txHash}`);
  for (const value of [
    "Archived Preprod receipt", "1,000 tADA", "294 tADA", "6 tADA", "700 tADA", "2 of 3 approver keys signed",
    "175 tADA back", "525 tADA back", "4.8531 tADA", payment.evidence, payment.txHash, receipt.created, receipt.closed,
  ]) expect(html).toContain(value);
  expect(html).not.toContain("Additional funds at close");
  // The validator permits a sender to top up an individual refund.
  receipt.outputs[1]!.amount += 1_000_000n;
  const toppedUp = render();
  expect(toppedUp).toContain("Additional funds at close");
  expect(toppedUp).toContain("701 tADA");
  expect(toppedUp).toContain("176 tADA back");
  expect(csv(toppedUp)).toContain(`,refund,1,,${receipt.outputs[1]!.address},176000000,1000000,${receipt.closed}`);
});
