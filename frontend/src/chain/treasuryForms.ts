import type { InvoiceRequest, Treasury, TreasuryTerms } from "cardao-build-off-chain";

import { loadMeshCore, loadOffChainLibrary } from "../lib/offchain";
import type { ConnectedWalletSession } from "../wallet/cip30";
import { formatAdaNumber, parseAdaToLovelace, parseUtcDateTimeLocal, sanitizeOnChainText, utf8ByteLength } from "./format";
import { treasuryOwnsKey, TreasuryReviewError } from "./treasuryActions";

export type MemberInput = { refundTo: string; units: string };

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

function positiveAmount(raw: string) {
  // The shared parser accepts thousands separators. A comma can also mean a decimal point.
  const amount = raw.includes(",") || raw.length > 24 ? null : parseAdaToLovelace(raw);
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

export function openingBudget(rows: MemberInput[], unitPrice: string, limit: string) {
  const price = positiveAmount(unitPrice);
  const spend = positiveAmount(limit);
  if (price === null) return null;
  const deposits: bigint[] = [];
  let target = 0n;
  for (const { units } of rows) {
    const count = whole(units.trim());
    if (!count) return null;
    const deposit = BigInt(count) * price;
    deposits.push(deposit);
    target += deposit;
  }
  return {
    deposits, target, maxInvoice: target / 4n, maxLimit: target / 2n,
    remaining: spend !== null && spend <= target / 2n ? target - spend : null,
  };
}

export function invoiceCeiling(t: Treasury) {
  const remaining = t.terms.spendLimit - t.spent;
  return remaining < t.terms.maxInvoice ? remaining : t.terms.maxInvoice;
}

export function saleAllowed(t: Treasury) {
  return BigInt(t.sales + 1) * t.terms.price <= 100_000_000_000_000n;
}
