import { core, type Data, mConStr0, mConStr1 } from "@meshsdk/core";

import type { Position } from "./campaign.js";
import type { Ballot } from "./club.js";
import {
  bool, decodeKeyAddress, decodeTextBytes, encodeAddressData, encodeBool, fields,
  hash, hexToUtf8Lossy, integer, list, lovelace, nonNegativeInt, option, parseAddress,
  parseDatum, type PlutusJson, positiveInt, requireHash28, requireHexBytes, utf8ToHex,
} from "./datum.js";

export const TREASURY_RESERVE = 15_000_000n;
const MIN_AMOUNT = 2_000_000n;
const MAX_AMOUNT = 100_000_000_000_000n;
const MAX_TERM_MS = 365 * 86_400_000;
const PROPOSAL_WINDOW_MS = 120_000;

export type TreasuryTerms = {
  name: string;
  /** Raw fields preserve on-chain bytes that cannot be represented as UTF-8. */
  nameHex?: string;
  purpose: string;
  purposeHex?: string;
  members: Position[];
  unitPrice: bigint;
  offer: string;
  offerHex?: string;
  price: bigint;
  maxInvoice: bigint;
  spendLimit: bigint;
  fundingDeadline: number;
  voteWindow: number;
  closesAt: number;
};

export type Invoice = {
  proposer: string;
  recipient: string;
  title: string;
  titleHex?: string;
  evidence: string;
  evidenceHex?: string;
  amount: bigint;
  voteClose: number;
  ballots: Ballot[];
};

export type InvoiceRequest = Omit<Invoice, "voteClose" | "ballots">;

export type Treasury = {
  terms: TreasuryTerms;
  joined: string[];
  sales: number;
  spent: bigint;
  proposers: string[];
  pending: Invoice | null;
};

function paymentKey(address: string): string {
  const parsed = parseAddress(address);
  if (parsed?.networkId !== 0 || parsed.payment.kind !== "key") {
    throw new Error("Treasury payouts require a testnet payment key address.");
  }
  return parsed.payment.hash;
}

function textBytes(text: string, raw: string | undefined, limit: number, label: string): string {
  const hex = raw === undefined ? utf8ToHex(text) : requireHexBytes(raw, label);
  if (!hex || hex.length > limit * 2 || hexToUtf8Lossy(hex) !== text) {
    throw new Error(`${label} must match its original bytes and contain 1 to ${limit} bytes.`);
  }
  return hex;
}

function validTime(time: number): boolean {
  return Number.isSafeInteger(time) && time >= 0;
}

function validateTerms(terms: TreasuryTerms) {
  const { members, unitPrice, price, maxInvoice, spendLimit, fundingDeadline, voteWindow, closesAt } = terms;
  const name = textBytes(terms.name, terms.nameHex, 64, "Name");
  const purpose = textBytes(terms.purpose, terms.purposeHex, 256, "Purpose");
  const offer = textBytes(terms.offer, terms.offerHex, 128, "Offer");
  if (
    !validTime(fundingDeadline) || !validTime(closesAt) || !Number.isSafeInteger(voteWindow) ||
    voteWindow < 120_000 || voteWindow > 604_800_000 ||
    closesAt - fundingDeadline < voteWindow + PROPOSAL_WINDOW_MS ||
    closesAt - fundingDeadline >= MAX_TERM_MS
  ) {
    throw new Error("Allow time for a proposal and 2 minutes to 7 days of voting within the term.");
  }
  if (!Array.isArray(members) || members.length < 2 || members.length > 8) {
    throw new Error("A treasury requires 2 to 8 members.");
  }
  if (typeof unitPrice !== "bigint" || unitPrice <= 0n) throw new Error("Invalid unit price.");
  const memberUnits = new Map<string, number>();
  let totalUnits = 0;
  for (const { refundTo, units } of members) {
    const key = paymentKey(refundTo);
    if (memberUnits.has(key)) throw new Error("Member payment keys must be distinct.");
    if (!Number.isSafeInteger(units) || units < 1 || totalUnits + units > 1_000_000_000) {
      throw new Error("Each member needs positive units, up to one billion in total.");
    }
    if (BigInt(units) * unitPrice < 4_000_000n) throw new Error("Each deposit must be at least 4 ada.");
    memberUnits.set(key, units);
    totalUnits += units;
  }
  const target = BigInt(totalUnits) * unitPrice;
  if (target > MAX_AMOUNT || typeof price !== "bigint" || price < MIN_AMOUNT || price > MAX_AMOUNT) {
    throw new Error("Price must be at least 2 ada. Price and target cannot exceed 100 million ada.");
  }
  if (
    typeof maxInvoice !== "bigint" || maxInvoice < MIN_AMOUNT || 4n * maxInvoice > target ||
    typeof spendLimit !== "bigint" || spendLimit < maxInvoice || 2n * spendLimit > target
  ) {
    throw new Error("Allow 2 ada to a quarter of the target per invoice and up to half in total.");
  }
  return { name, purpose, offer, memberUnits, totalUnits };
}

function validateSpending(terms: TreasuryTerms, spent: bigint, resolved: number) {
  if (typeof spent !== "bigint" || spent < 0n || spent > terms.spendLimit) {
    throw new Error("Treasury spending must stay within the lifetime limit.");
  }
  // Even if every resolved proposal paid, the recorded total must be attainable.
  const minPaid = (spent + terms.maxInvoice - 1n) / terms.maxInvoice;
  if (minPaid > BigInt(resolved) || minPaid * MIN_AMOUNT > spent) {
    throw new Error("Spending does not match the number of resolved invoices.");
  }
}

function validateInvoice(t: Treasury, memberUnits: Map<string, number>, proposers: string[]) {
  const { pending, spent, terms } = t;
  validateSpending(terms, spent, proposers.length - (pending === null ? 0 : 1));
  if (pending === null) return null;
  if (requireHash28(pending.proposer, "proposer") !== proposers[0]) {
    throw new Error("The pending invoice must come from the latest proposer.");
  }
  if (memberUnits.has(paymentKey(pending.recipient))) {
    throw new Error("An invoice cannot pay a member.");
  }
  const title = textBytes(pending.title, pending.titleHex, 128, "Title");
  const evidence = textBytes(pending.evidence, pending.evidenceHex, 128, "Evidence");
  if (
    typeof pending.amount !== "bigint" || pending.amount < MIN_AMOUNT ||
    pending.amount > terms.maxInvoice || spent + pending.amount > terms.spendLimit
  ) {
    throw new Error("An invoice must be at least 2 ada and fit both spending limits.");
  }
  if (!validTime(pending.voteClose) || pending.voteClose > terms.closesAt || pending.voteClose <= terms.voteWindow) {
    throw new Error("Voting must fit within the treasury term.");
  }
  if (!Array.isArray(pending.ballots)) throw new Error("Expected a list of ballots.");
  const voters = new Set<string>();
  let yesKeys = 0;
  let yesUnits = 0;
  for (const { voter, approve } of pending.ballots) {
    const key = requireHash28(voter, "voter");
    const units = memberUnits.get(key);
    if (units === undefined || voters.has(key) || typeof approve !== "boolean") {
      throw new Error("Only one yes or no ballot per member is allowed.");
    }
    voters.add(key);
    if (approve) {
      yesKeys++;
      yesUnits += units;
    }
  }
  return { title, evidence, yesKeys, yesUnits };
}

function salesReceipts(terms: TreasuryTerms, sales: number) {
  if (!Number.isSafeInteger(sales) || sales < 0 || BigInt(sales) * terms.price > MAX_AMOUNT) {
    throw new Error("Sales must be whole and receipts cannot exceed 100 million ada.");
  }
  return BigInt(sales) * terms.price;
}

function validateTreasury(t: Treasury) {
  const terms = validateTerms(t.terms);
  if (!Array.isArray(t.joined) || !Array.isArray(t.proposers)) {
    throw new Error("Expected lists of joined members and proposers.");
  }
  const joined = new Set<string>();
  let deposits = 0n;
  for (const member of t.joined) {
    const key = requireHash28(member, "member");
    const units = terms.memberUnits.get(key);
    if (units === undefined || joined.has(key)) throw new Error("Only members can join, once each.");
    joined.add(key);
    deposits += BigInt(units) * t.terms.unitPrice;
  }
  if (t.joined.at(-1)?.toLowerCase() !== paymentKey(t.terms.members[0].refundTo)) {
    throw new Error("The founder must join first.");
  }
  const funded = joined.size === terms.memberUnits.size;
  const gross = salesReceipts(t.terms, t.sales);
  if (!funded && (t.sales || t.spent || t.proposers.length || t.pending)) {
    throw new Error("The treasury must be fully funded before sales or invoices.");
  }
  const proposers = Array.from(t.proposers, (key) => requireHash28(key, "proposer"));
  if (new Set(proposers).size !== proposers.length || proposers.some((key) => !joined.has(key))) {
    throw new Error("Each member may propose once per term.");
  }
  const invoice = validateInvoice(t, terms.memberUnits, proposers);
  const pool = deposits + gross - t.spent;
  return { ...terms, joined, funded, pool, proposers, invoice };
}

/** Mesh Plutus Data in the field order of spec/treasury.md. */
export function treasuryDatum(t: Treasury): Data {
  const { name, purpose, offer, joined, proposers, invoice } = validateTreasury(t);
  const { terms, pending } = t;
  return mConStr0([
    mConStr0([
      name, purpose,
      terms.members.map(({ refundTo, units }) => mConStr0([encodeAddressData(refundTo), units])),
      terms.unitPrice, offer, terms.price, terms.maxInvoice, terms.spendLimit,
      terms.fundingDeadline, terms.voteWindow, terms.closesAt,
    ]),
    [...joined], t.sales, t.spent, proposers,
    pending && invoice ? mConStr0([mConStr0([
      pending.proposer.toLowerCase(), encodeAddressData(pending.recipient),
      invoice.title, invoice.evidence, pending.amount, pending.voteClose,
      pending.ballots.map(({ voter, approve }) => mConStr0([voter.toLowerCase(), encodeBool(approve)])),
    ])]) : mConStr1([]),
  ]);
}

function decodeInvoice(data: PlutusJson, networkId: 0): Invoice {
  const [proposer, recipient, rawTitle, rawEvidence, amount, voteClose, ballots] = fields(data, 7);
  const title = decodeTextBytes(rawTitle);
  const evidence = decodeTextBytes(rawEvidence);
  return {
    proposer: hash(proposer),
    recipient: decodeKeyAddress(recipient, networkId),
    title: title.text,
    ...(title.validUtf8 ? {} : { titleHex: title.rawHex }),
    evidence: evidence.text,
    ...(evidence.validUtf8 ? {} : { evidenceHex: evidence.rawHex }),
    amount: lovelace(amount),
    voteClose: integer(voteClose),
    ballots: list(ballots).map((item) => {
      const [voter, approve] = fields(item, 2);
      return { voter: hash(voter), approve: bool(approve) };
    }),
  };
}

export function decodeTreasuryDatum(cbor: string, networkId: 0): Treasury {
  if (networkId !== 0) throw new Error("Treasuries are testnet only.");
  const [rawTerms, joined, sales, spent, proposers, pending] = fields(parseDatum(cbor), 6);
  // Mesh decodes only the first CBOR item. Refuse a trailing item.
  const reader = new core.CborReader(core.HexBlob(cbor));
  reader.skipValue();
  if (reader.getBytesRemaining() !== 0) throw new Error("Unexpected bytes after the treasury datum.");
  const [
    rawName, rawPurpose, members, unitPrice, rawOffer, price, maxInvoice,
    spendLimit, fundingDeadline, voteWindow, closesAt,
  ] = fields(rawTerms, 11);
  const name = decodeTextBytes(rawName);
  const purpose = decodeTextBytes(rawPurpose);
  const offer = decodeTextBytes(rawOffer);
  const invoice = option(pending);
  const t: Treasury = {
    terms: {
      name: name.text,
      ...(name.validUtf8 ? {} : { nameHex: name.rawHex }),
      purpose: purpose.text,
      ...(purpose.validUtf8 ? {} : { purposeHex: purpose.rawHex }),
      members: list(members).map((item) => {
        const [address, units] = fields(item, 2);
        return { refundTo: decodeKeyAddress(address, networkId), units: positiveInt(units) };
      }),
      unitPrice: lovelace(unitPrice),
      offer: offer.text,
      ...(offer.validUtf8 ? {} : { offerHex: offer.rawHex }),
      price: lovelace(price),
      maxInvoice: lovelace(maxInvoice),
      spendLimit: lovelace(spendLimit),
      fundingDeadline: integer(fundingDeadline),
      voteWindow: integer(voteWindow),
      closesAt: integer(closesAt),
    },
    joined: list(joined).map(hash),
    sales: nonNegativeInt(sales),
    spent: lovelace(spent),
    proposers: list(proposers).map(hash),
    pending: invoice ? decodeInvoice(invoice, networkId) : null,
  };
  validateTreasury(t);
  return t;
}

export function treasuryBalance(t: Treasury): bigint {
  return TREASURY_RESERVE + validateTreasury(t).pool;
}

export function treasuryFunded(t: Treasury): boolean {
  return validateTreasury(t).funded;
}

/** Abstentions count against approval. A tie or a single key never wins. */
export function treasuryDecision(t: Treasury) {
  const { totalUnits, invoice } = validateTreasury(t);
  const yesKeys = invoice?.yesKeys ?? 0;
  const yesUnits = invoice?.yesUnits ?? 0;
  return { approved: yesKeys >= 2 && 2 * yesUnits > totalUnits, yesKeys, yesUnits, totalUnits };
}

export function openTreasury(terms: TreasuryTerms, from: number, until: number): Treasury {
  if (
    !validTime(from) || !validTime(until) || from >= until ||
    until >= terms.fundingDeadline || terms.closesAt - from > MAX_TERM_MS
  ) {
    throw new Error("Open before the funding deadline and close within 365 days of opening.");
  }
  validateTerms(terms);
  return {
    terms: { ...terms, members: terms.members.map(({ refundTo, units }) => ({ refundTo, units })) },
    joined: [paymentKey(terms.members[0].refundTo)],
    sales: 0,
    spent: 0n,
    proposers: [],
    pending: null,
  };
}

export function joinTreasury(t: Treasury, member: string, until: number): Treasury {
  const { memberUnits, joined } = validateTreasury(t);
  const key = requireHash28(member, "member");
  if (!validTime(until) || until > t.terms.fundingDeadline) throw new Error("Join by the funding deadline.");
  if (!memberUnits.has(key) || joined.has(key)) throw new Error("Only members can join, once each.");
  return { ...t, joined: [key, ...t.joined] };
}

export function buyFromTreasury(t: Treasury, until: number): Treasury {
  if (!validTime(until) || until > t.terms.closesAt || !treasuryFunded(t)) {
    throw new Error("Buy only after funding and before the treasury closes.");
  }
  const sales = t.sales + 1;
  if (BigInt(sales) * t.terms.price > MAX_AMOUNT) throw new Error("Sales would exceed 100 million ada.");
  return { ...t, sales };
}

export function proposeInvoice(t: Treasury, request: InvoiceRequest, from: number, until: number): Treasury {
  const { funded, memberUnits, proposers } = validateTreasury(t);
  if (!funded || t.pending) throw new Error("Proposals require full funding and no pending invoice.");
  if (!validTime(from) || !validTime(until) || until <= from || until - from > PROPOSAL_WINDOW_MS) {
    throw new Error("Use a nonempty proposal interval of at most 120 seconds.");
  }
  const proposer = requireHash28(request.proposer, "proposer");
  if (!memberUnits.has(proposer) || proposers.includes(proposer)) {
    throw new Error("Each member may propose once per term.");
  }
  const pending = { ...request, proposer, voteClose: until + t.terms.voteWindow, ballots: [] };
  const next = { ...t, proposers: [proposer, ...proposers], pending };
  validateInvoice(next, memberUnits, next.proposers);
  return next;
}

export function voteOnInvoice(t: Treasury, voter: string, approve: boolean, until: number): Treasury {
  const { memberUnits } = validateTreasury(t);
  const key = requireHash28(voter, "voter");
  if (!t.pending || !validTime(until) || until > t.pending.voteClose) {
    throw new Error("Vote before the pending invoice closes.");
  }
  if (!memberUnits.has(key) || typeof approve !== "boolean") throw new Error("A member must vote yes or no.");
  const others = t.pending.ballots.filter((ballot) => ballot.voter.toLowerCase() !== key);
  return { ...t, pending: { ...t.pending, ballots: [{ voter: key, approve }, ...others] } };
}

export function resolveInvoice(t: Treasury, from: number): Treasury {
  if (!t.pending || !validTime(from) || from < t.pending.voteClose) {
    throw new Error("Wait until the pending vote has closed.");
  }
  const spent = treasuryDecision(t).approved ? t.spent + t.pending.amount : t.spent;
  return { ...t, spent, pending: null };
}

function memberShares(members: Position[], totalUnits: number, pool: bigint) {
  let remaining = pool;
  return members.map(({ units }, index) => {
    if (index === members.length - 1) return remaining;
    const share = pool * BigInt(units) / BigInt(totalUnits);
    remaining -= share;
    return share;
  });
}

/** Full-term alternative assuming all members join. Ignores vote timing and prior activity. */
export function treasuryScenario(terms: TreasuryTerms, sales: number, spent: bigint) {
  const { totalUnits } = validateTerms(terms);
  const gross = salesReceipts(terms, sales);
  validateSpending(terms, spent, terms.members.length);
  const pool = BigInt(totalUnits) * terms.unitPrice + gross - spent;
  const salesToCover = Number((spent + terms.price - 1n) / terms.price);
  return { gross, pool, salesToCover, shares: memberShares(terms.members, totalUnits, pool) };
}

/** Settlement outputs in ledger order. The founder gets a separate reserve output. */
export function treasuryPayouts(t: Treasury, from: number) {
  const { funded, joined, totalUnits, pool } = validateTreasury(t);
  const { members, unitPrice, closesAt, fundingDeadline } = t.terms;
  if (t.pending || !validTime(from) || from < (funded ? closesAt : fundingDeadline)) {
    throw new Error("Settle after expiry or failed funding, resolving any pending invoice first.");
  }
  const payouts: { address: string; lovelace: bigint; role: "member" | "reserve" }[] = [
    { address: members[0].refundTo, lovelace: TREASURY_RESERVE, role: "reserve" },
  ];
  const shares = funded ? memberShares(members, totalUnits, pool) : null;
  for (const [index, { refundTo, units }] of members.entries()) {
    if (!joined.has(paymentKey(refundTo))) continue;
    const lovelace = shares ? shares[index] : BigInt(units) * unitPrice;
    payouts.push({ address: refundTo, lovelace, role: "member" });
  }
  return payouts;
}
