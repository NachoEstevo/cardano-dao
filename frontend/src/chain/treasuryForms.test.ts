import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { expect, it } from "vitest";
import type { ConnectedWalletSession } from "../wallet/cip30";
import { TreasuryReviewError } from "./treasuryActions";
import { loadOpeningTools, openingBudget, readInvoice, readTreasuryTerms, suggestedUnitPrice } from "./treasuryForms";

it("keeps a 100 tADA draft across club unit scales and never silently suggests huge deposits", () => {
  const rows = (a: number, b: number) => [a, b].map(n => ({ refundTo: "", units: String(n) }));
  for (const [a, b, expected] of [[1, 3, "25"], [25, 75, "1"], [25_000, 75_000, "0.001"]] as const) {
    const price = suggestedUnitPrice(rows(a, b));
    expect(price).toBe(expected);
    expect(openingBudget(rows(a, b), price, "25", "15", "20").deposits).toEqual([25_000_000n, 75_000_000n]);
  }
  expect(suggestedUnitPrice(rows(1, 2))).toBe("33.333334");
  expect(suggestedUnitPrice(rows(1, 99))).toBe("");
  expect(suggestedUnitPrice(rows(1, 999_999_999))).toBe("");
});

function opening() {
  const form = new FormData();
  for (const [field, value] of Object.entries({
    name: " Team ", purpose: "Integration maintenance", offer: "Installation",
    unitPrice: "1.000001", price: "20.009019", maxInvoice: "15", spendLimit: "25",
    fundingDeadline: "2027-03-01T12:30", closesAt: "2027-04-01T12:30", voteMinutes: "1440",
  })) form.set(field, value);
  return form;
}

const members = [{ refundTo: "first", units: "25" }, { refundTo: "second", units: "75" }];

it("withholds the projection and identifies the underfunded member before connecting", () => {
  const rows = [{ refundTo: "", units: "3" }, { refundTo: "", units: "1" }];
  const budget = openingBudget(rows, "3.999999", "6", "3", "20");
  expect(budget.remaining).toBeNull();
  expect(budget.problem).toMatch(/Member 2.*4 tADA/);
});

it("keeps member order, UTC deadlines and exact lovelace when creating a treasury", () => {
  expect(readTreasuryTerms(opening(), members)).toEqual({
    name: "Team", purpose: "Integration maintenance", offer: "Installation",
    members: [{ refundTo: "first", units: 25 }, { refundTo: "second", units: 75 }],
    unitPrice: 1_000_001n, price: 20_009_019n, maxInvoice: 15_000_000n, spendLimit: 25_000_000n,
    fundingDeadline: Date.UTC(2027, 2, 1, 12, 30), closesAt: Date.UTC(2027, 3, 1, 12, 30),
    voteWindow: 86_400_000,
  });
});

it("previews each deposit, floored ceilings and a no-sales balance in whole lovelace", () => {
  const rows = [{ ...members[0]!, units: "1" }, { ...members[1]!, units: "2" }];
  expect(openingBudget(rows, "4.000001", "6", "3", "2")).toEqual({
    deposits: [4_000_001n, 8_000_002n], target: 12_000_003n, remaining: 6_000_003n,
    maxInvoice: 3_000_000n, maxLimit: 6_000_001n, field: null, problem: null,
  });
  expect(openingBudget(rows, "4.000001", "6.000002", "3", "2").remaining).toBeNull();
  expect(openingBudget(rows, "4,1", "6", "3", "2").remaining).toBeNull();
});

it.each([
  ["25", "1.999999", "2", "per-invoice"],
  ["25", "25.000001", "2", "per-invoice"],
  ["14.999999", "15", "2", "total spending"],
  ["50.000001", "15", "2", "total spending"],
  ["25", "15", "1.999999", "price per sale"],
  ["25", "15", "100000000.000001", "price per sale"],
])("flags invalid budget with limit %s, invoice %s and sale %s", (limit, invoice, sale, field) => {
  const budget = openingBudget(members, "1", limit, invoice, sale);
  expect(budget.problem).toContain(field);
  expect(budget.remaining).toBeNull();
});

it("rejects fractional member units, ambiguous amounts, unsafe text and invalid timing inputs", () => {
  for (const [name, value] of [
    ["offer", "send \u202Eto me"], ["name", "😄".repeat(17)], ["purpose", "    "],
    ["maxInvoice", "1,50"], ["price", "3e1"], ["unitPrice", "0.0000001"], ["spendLimit", "-9"],
    ["voteMinutes", "1"], ["voteMinutes", "10081"], ["fundingDeadline", "later"],
  ] as const) {
    const form = opening();
    form.set(name, value);
    expect(() => readTreasuryTerms(form, members)).toThrow(TreasuryReviewError);
  }
  expect(() => readTreasuryTerms(opening(), [...members, { refundTo: "third", units: "1.5" }]))
    .toThrow(TreasuryReviewError);
});

it("checks the founder against every wallet key and rejects mainnet and invalid addresses", async () => {
  const { founderProblem } = await loadOpeningTools();
  const key = "ab".repeat(28);
  const wallet = { paymentKeyHash: "cd".repeat(28), paymentKeyHashes: [key] } as unknown as ConnectedWalletSession;
  const address = pubKeyAddress(key);
  expect(founderProblem(serializeAddressObj(address, 0), wallet)).toBeNull();
  expect(founderProblem(serializeAddressObj(address, 1), wallet)).toBeTruthy();
  expect(founderProblem(serializeAddressObj(pubKeyAddress("ef".repeat(28)), 0), wallet)).toBeTruthy();
  expect(founderProblem("addr_test1invalid", wallet)).toBeTruthy();
});

it("binds public evidence and exact amounts to the selected proposer", () => {
  const form = new FormData();
  const evidence = "https://github.com/org/repo/blob/version/README.md";
  form.set("recipient", " payee ");
  form.set("amount", "2.000001");
  form.set("title", "Installation");
  form.set("evidence", evidence);
  expect(readInvoice(form, "member")).toEqual({
    proposer: "member", recipient: "payee", amount: 2_000_001n, title: "Installation", evidence,
  });
  form.set("evidence", "😄".repeat(33));
  expect(() => readInvoice(form, "member")).toThrow(TreasuryReviewError);
  form.set("evidence", evidence);
  form.set("amount", "2.0000001");
  expect(() => readInvoice(form, "member")).toThrow(TreasuryReviewError);
});
