import { KoiosProvider, mConStr0, mConStr1, serializeData } from "@meshsdk/core";
import { getDeployment, openVenture, protocolSettingsData, settingsRefFor, type Rules } from "cardao-build-off-chain";
import { expect, it, vi } from "vitest";

import { address, wallet } from "./memberWallet.fixture";
import * as providers from "./provider";
import { VentureReviewError } from "./ventureActions";
import { backingLimit, loadVentureOpening, readVentureTerms, ventureBudget, ventureUnitOptions } from "./ventureForms";

const prices = { unitPrice: "25", price: "100", perSale: "40" };

it("previews fees at the minimum approval and at full approval, including the 2 tADA cutoff", () => {
  expect(ventureBudget(5, 4, prices, 200)).toMatchObject({
    target: 125_000_000n, minimumGross: 100_000_000n, minimumFee: 2_000_000n, fullFee: 2_500_000n,
    developerPerSale: 60_000_000n, perSale: 40_000_000n,
  });
  expect(ventureBudget(5, 4, { ...prices, unitPrice: "24.999999" }, 200)).toMatchObject({
    minimumGross: 99_999_996n, minimumFee: 0n, fullFee: 2_499_999n,
  });
  expect(ventureBudget(5, 4, prices, undefined)).toMatchObject({ minimumFee: null, fullFee: null });
});

it("keeps unit options within the active contributor cap, strict majority and key quorum", () => {
  expect(ventureUnitOptions({ minQuorum: 1, maxContributors: 12 }, 5, 4)).toMatchObject({
    goals: [2, 3, 4, 5, 6, 7], approvals: [3, 4, 5], goal: 5, minimumYes: 4, quorum: 2,
  });
  expect(ventureUnitOptions({ minQuorum: 4, maxContributors: 4 }, 5, 3)).toMatchObject({
    goals: [4], approvals: [4], goal: 4, minimumYes: 4, quorum: 4,
  });
  expect(ventureUnitOptions({ minQuorum: 3, maxContributors: 2 }, 5, 4).goals).toEqual([]);
  expect(ventureUnitOptions(null, 6, 3).approvals).toEqual([4, 5, 6]);
});

it("leaves a whole unit for each additional key needed to reach quorum", () => {
  const terms = { goal: 5, quorum: 3 };
  expect(backingLimit(terms, 0, 0)).toBe(3);
  expect(backingLimit(terms, 1, 1)).toBe(3);
  expect(backingLimit(terms, 2, 4)).toBe(1);
});

it.each([
  ["unitPrice", "2,5"], ["unitPrice", "1.999999"], ["unitPrice", "20000000.000001"],
  ["price", "11.999999"], ["price", "100000000.000001"], ["perSale", "9.999999"],
  ["perSale", "98.000001"], ["perSale", "4e1"], ["perSale", "10.0000001"],
])("rejects an invalid %s of %s before showing a payout", (field, value) => {
  expect(ventureBudget(5, 4, { ...prices, [field]: value }, 200).field).toBe(field);
});

const rules: Rules = { open: true, minQuorum: 3, maxContributors: 5, fee: 225, feeTo: address(15) };

it("reads the Settings NFT for public and connected budgets and fails closed without it", async () => {
  const settings = settingsRefFor(getDeployment("preprod")!.settings, 0);
  const plan = { kind: "koios-proxy", network: "preprod", transport: "koios", endpoint: "/chain", label: "", detail: "" } as const;
  const provider = new KoiosProvider(plan.endpoint);
  const source = {
    input: { txHash: "de".repeat(32), outputIndex: 0 },
    output: {
      address: settings.address,
      amount: [{ unit: "lovelace", quantity: "3000000" }, { unit: settings.policyId + settings.tokenName, quantity: "1" }],
      plutusData: serializeData(mConStr0([protocolSettingsData(rules), mConStr1([]), mConStr1([])])),
    },
  };
  const read = vi.spyOn(provider, "fetchAddressUTxOs").mockResolvedValue([source]);
  const create = vi.spyOn(providers, "createMeshProvider").mockResolvedValue(provider);
  try {
    for (const session of [null, wallet(1).session]) {
      expect(await loadVentureOpening(plan, session, settings)).toEqual({ rules, reserve: 15_000_000n });
    }
    read.mockResolvedValue([{ ...source, output: { ...source.output, address: address(1) } }]);
    await expect(loadVentureOpening(plan, null, settings)).rejects.toThrow(VentureReviewError);
  } finally {
    create.mockRestore();
  }
});

function opening(overrides: Record<string, string> = {}) {
  const form = new FormData();
  for (const [name, value] of Object.entries({
    title: "  CSV reports ", brief: "Generate a CSV from public data", offer: "One CSV export", contact: "@reports",
    developer: address(3), feeTo: address(4), quorum: "1", fee: "0",
    fundingDeadline: "2027-01-02T11:45", deliveryDeadline: "2027-01-10T12:30", voteClose: "2027-01-12T12:30",
    duration: "3", durationUnit: "days", ...overrides,
  })) form.set(name, value);
  return readVentureTerms(form, ventureBudget(5, 4, prices, rules.fee), address(1), rules);
}

it("uses the wallet, current settings and UTC times even if the browser sends other values", () => {
  const start = Date.UTC(2027, 0, 1);
  const project = openVenture(opening(), rules, start, start + 1);
  expect(project.terms).toMatchObject({
    title: "CSV reports", offer: "One CSV export · Contact @reports", developer: address(1),
    fee: 225, feeTo: address(15), quorum: 3, fundingDeadline: Date.UTC(2027, 0, 2, 11, 45),
    deliveryDeadline: Date.UTC(2027, 0, 10, 12, 30), voteClose: Date.UTC(2027, 0, 12, 12, 30),
    saleWindow: 259_200_000,
  });
  expect(opening({ durationUnit: "minutes", duration: "2" }).saleWindow).toBe(120_000);
});

it.each([
  ["title", "🙂".repeat(17)], ["brief", "a\u202eb"], ["contact", "  "], ["offer", "a".repeat(120)],
  ["duration", "1.5"], ["durationUnit", "years"], ["voteClose", "2027-02-29T12:30"],
])("rejects an invalid %s before opening", (field, value) => {
  expect(() => opening({ [field]: value })).toThrow(VentureReviewError);
});
