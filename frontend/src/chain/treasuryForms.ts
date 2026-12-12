import type { InvoiceRequest, Treasury, treasuryScenario, TreasuryTerms } from "cardao-build-off-chain";

import { loadMeshCore, loadOffChainLibrary } from "../lib/offchain";
import type { ConnectedWalletSession } from "../wallet/cip30";
import { formatAda, formatAdaNumber, parseAdaToLovelace, parseUtcDateTimeLocal, sanitizeOnChainText, utf8ByteLength } from "./format";
import { treasuryOwnsKey, TreasuryReviewError } from "./treasuryActions";

export type MemberInput = { refundTo: string; units: string };
const MAX_AMOUNT = 100_000_000_000_000n;

function field(data: FormData, name: string) {
  return String(data.get(name) ?? "").trim();
}

function publicText(data: FormData, name: string, maxBytes: number) {
  const text = field(data, name);
  if (!text || text !== sanitizeOnChainText(text) || utf8ByteLength(text) > maxBytes) {
    throw new TreasuryReviewError(`Use 1 to ${maxBytes} UTF-8 bytes for the ${name} without control characters.`);
  }
  return text;
}

function exactAmount(raw: string) {
  // The shared parser accepts thousands separators. A comma can also mean a decimal point.
  return raw.includes(",") || raw.length > 24 ? null : parseAdaToLovelace(raw);
}

function positiveAmount(raw: string) {
  const amount = exactAmount(raw);
  return amount !== null && amount > 0n ? amount : null;
}

function amount(data: FormData, name: string, label: string) {
  const value = positiveAmount(field(data, name));
  if (value === null) {
    throw new TreasuryReviewError(`Enter a positive ${label} in tADA with a decimal point and up to six decimal places.`);
  }
  return value;
}

function whole(raw: string) {
  const value = Number(raw);
  return /^\d+$/.test(raw) && Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function readTreasuryTerms(data: FormData, rows: MemberInput[]): TreasuryTerms {
  const fundingDeadline = parseUtcDateTimeLocal(field(data, "fundingDeadline"));
  const closesAt = parseUtcDateTimeLocal(field(data, "closesAt"));
  if (fundingDeadline === null || closesAt === null) {
    throw new TreasuryReviewError("Enter a funding deadline and closing time in UTC.");
  }
  const minutes = whole(field(data, "voteMinutes"));
  if (!minutes || minutes < 2 || minutes > 10_080) {
    throw new TreasuryReviewError("Enter a vote duration of 2 to 10,080 whole minutes.");
  }
  const members = rows.map(({ refundTo, units }, index) => {
    const count = whole(units.trim());
    if (!count) throw new TreasuryReviewError(`Enter positive whole units for member ${index + 1}.`);
    return { refundTo: refundTo.trim(), units: count };
  });
  return {
    name: publicText(data, "name", 64), purpose: publicText(data, "purpose", 256), members,
    unitPrice: amount(data, "unitPrice", "unit price"), offer: publicText(data, "offer", 128),
    price: amount(data, "price", "sale price"), maxInvoice: amount(data, "maxInvoice", "per-invoice limit"),
    spendLimit: amount(data, "spendLimit", "total spending limit"), fundingDeadline,
    closesAt, voteWindow: minutes * 60_000,
  };
}

export function readInvoice(data: FormData, proposer: string): InvoiceRequest {
  return {
    proposer, recipient: field(data, "recipient"), amount: amount(data, "amount", "payment amount"),
    title: publicText(data, "title", 128), evidence: publicText(data, "evidence", 128),
  };
}

export async function loadOpeningTools() {
  const [{ deserializeAddress }, { TREASURY_RESERVE: reserve }] = await Promise.all([
    loadMeshCore(), loadOffChainLibrary(),
  ]);
  function founderProblem(address: string, session: ConnectedWalletSession) {
    try {
      const key = deserializeAddress(address.trim()).pubKeyHash;
      if (address.trim().startsWith("addr_test1") && key) {
        return treasuryOwnsKey(session, key) ? null : "Connect the founder’s wallet or choose a founder address it controls.";
      }
    } catch {
      // A pasted address can be incomplete. Never echo a decoder's input or error.
    }
    return "Enter a Preprod payment key address for the founder.";
  }
  return { reserve, founderProblem };
}

/** Keep the same example budget when importing weights such as 1:3 or 25:75.
 * Leave the field blank if the original ratio would force a much larger pool. */
export function suggestedUnitPrice(rows: MemberInput[]) {
  const weights = rows.map(row => BigInt(whole(row.units) ?? 0));
  const total = weights.reduce((n, units) => n + units, 0n);
  if (!total || total > 1_000_000_000n) return "";
  const price = (100_000_000n + total - 1n) / total;
  if (price * total > 200_000_000n || weights.some(units => units * price < 4_000_000n)) return "";
  return formatAdaNumber(price);
}

export function openingBudget(rows: MemberInput[], unitPrice: string, limit: string, invoice: string, sale: string) {
  const price = positiveAmount(unitPrice);
  const spend = positiveAmount(limit);
  const cap = positiveAmount(invoice);
  const salePrice = positiveAmount(sale);
  const incomplete = (problem: string, field = "members") => ({
    problem, field, remaining: null, deposits: null, maxInvoice: null, maxLimit: null,
  });
  if (price === null) return incomplete("Enter a positive deposit per unit with up to six decimal places.", "unitPrice");
  const deposits: bigint[] = [];
  let target = 0n;
  let totalUnits = 0;
  let memberProblem: string | null = null;
  for (const [i, { units }] of rows.entries()) {
    const member = i === 0 ? "Founder" : `Member ${i + 1}`;
    const count = whole(units.trim());
    if (!count) return incomplete(`${member} needs positive whole units.`);
    totalUnits += count;
    const deposit = BigInt(count) * price;
    if (deposit < 4_000_000n) {
      memberProblem ??= `${member} would deposit ${formatAda(deposit)}. Increase the units or deposit per unit to reach 4 tADA.`;
    }
    deposits.push(deposit);
    target += deposit;
  }
  const maxInvoice = target / 4n;
  const maxLimit = target / 2n;
  const totals = { deposits, target, maxInvoice, maxLimit };
  const invalid = (problem: string, field = "members") => ({ ...totals, problem, field, remaining: null });
  if (rows.length < 2 || rows.length > 8) return invalid("Choose 2 to 8 members.");
  if (totalUnits > 1_000_000_000) return invalid("Reduce total units to one billion or fewer.");
  if (memberProblem) return invalid(memberProblem);
  if (target > MAX_AMOUNT) return invalid("Reduce total deposits to 100 million tADA or less.");
  if (!salePrice || salePrice < 2_000_000n || salePrice > MAX_AMOUNT) {
    return invalid("Set the price per sale between 2 and 100 million tADA.", "price");
  }
  if (!cap || cap < 2_000_000n || cap > maxInvoice) {
    return invalid(`Set the per-invoice limit between 2 tADA and ${formatAda(maxInvoice)}.`, "maxInvoice");
  }
  if (!spend || spend < cap || spend > maxLimit) {
    return invalid(`Set the total spending limit between ${formatAda(cap)} and ${formatAda(maxLimit)}.`, "spendLimit");
  }
  return {
    ...totals, field: null, problem: null, remaining: target - spend,
  };
}

export function invoiceCeiling(t: Treasury) {
  const remaining = t.terms.spendLimit - t.spent;
  return remaining < t.terms.maxInvoice ? remaining : t.terms.maxInvoice;
}

export function previewScenario(terms: TreasuryTerms, sales: string, expense: string, calculate: typeof treasuryScenario) {
  const count = Number(sales);
  const maxSales = MAX_AMOUNT / terms.price;
  if (!/^\d+$/.test(sales.trim()) || !Number.isSafeInteger(count) || count > maxSales) {
    return { salesError: `Enter a whole number of sales from 0 to ${maxSales}.` };
  }
  const spent = exactAmount(expense);
  if (spent === null || spent > terms.spendLimit) {
    return { expenseError: `Enter 0 to ${formatAda(terms.spendLimit)} with up to six decimal places.` };
  }
  try {
    return { result: calculate(terms, count, spent) };
  } catch {
    return { expenseError: `Use zero or a total that fits up to ${terms.members.length} invoices of 2 to ${formatAda(terms.maxInvoice)} each.` };
  }
}

export function saleAllowed(t: Treasury) {
  return BigInt(t.sales + 1) * t.terms.price <= MAX_AMOUNT;
}
