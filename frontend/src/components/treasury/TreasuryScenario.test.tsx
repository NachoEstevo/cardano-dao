import { getDeployment, resolveCampaignProtocol, settingsRefFor, treasuryScenario } from "cardao-build-off-chain";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import { loadTreasuryDetail, loadTreasuryProtocol, treasuryExamples } from "../../chain/treasuries";
import { previewScenario } from "../../chain/treasuryForms";
import { TreasuryScenario } from "./TreasuryScenario";

async function example(id: string) {
  const offline = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network disabled"));
  const settings = settingsRefFor(getDeployment("preprod")!.settings, 0);
  const protocol = await loadTreasuryProtocol(resolveCampaignProtocol({ settings, networkId: 0 }));
  const detail = await loadTreasuryDetail({
    kind: "koios-proxy", network: "preprod", endpoint: "/chain", transport: "koios", label: "Preprod", detail: "Offline",
  }, protocol, id);
  expect(offline).not.toHaveBeenCalled();
  return detail;
}

afterEach(() => vi.restoreAllMocks());

it("compares paid shares to no sales without treating the live split as a payment", async () => {
  const detail = await example(treasuryExamples.invoices);
  const paid = renderToStaticMarkup(<TreasuryScenario detail={detail} calculate={treasuryScenario} />);
  expect(paid).toContain("Received");
  expect(paid).toMatch(/Founder.*27\.5.*22\.5.*Member 2.*82\.5.*67\.5/);
  expect(paid).toContain("1 sale needed");
  const live = renderToStaticMarkup(<TreasuryScenario detail={{ ...detail, receipt: null }} calculate={treasuryScenario} />);
  expect(live).toContain("Current split");
  expect(live).not.toContain("Received");

  const simulate = (sales: string, cost: string) => previewScenario(detail.treasury.terms, sales, cost, treasuryScenario);
  expect(simulate("2", "10.000001").result?.shares).toEqual([32_499_999n, 97_500_000n]);
  for (const value of ["", "1.5", "1e3", "-1", "5000001"]) expect(simulate(value, "0").salesError).toBeTruthy();
  for (const value of ["", "1,50", "1", "2.0000001", "25.000001"]) expect(simulate("0", value).expenseError).toBeTruthy();
  expect(simulate("0", "0").result?.pool).toBe(100_000_000n);
});

it("separates the actual refund from a test with all members present", async () => {
  const detail = await example(treasuryExamples.refund);
  const html = renderToStaticMarkup(<TreasuryScenario detail={detail} calculate={treasuryScenario} />);
  expect(html).toContain("The test assumes everyone joined");
  expect(html).toMatch(/Founder.*25.*Member 2.*Absent.*75/);
  expect(html).toContain("15 tADA founder reserve");
});
