import { core, type Data, mConStr0, mConStr1, serializeData } from "@meshsdk/core";

import {
  FEE_DENOMINATOR, MAX_FEE_BPS, MIN_FEE_LOVELACE, type Position, type Rules,
} from "./campaign.js";
import type { Ballot } from "./club.js";
import {
  bool, decodeAddress, decodeKeyAddress, decodeTextBytes, encodeAddressData, encodeBool,
  fields, hash, hexToUtf8Lossy, list, lovelace, nonNegativeInt, option, parseAddress,
  parseDatum, positiveInt, requireHash28, requireHexBytes, sameAddress, utf8ToHex,
} from "./datum.js";

export const VENTURE_RESERVE = 15_000_000n;
const MIN_AMOUNT = 2_000_000n;
const MAX_AMOUNT = 100_000_000_000_000n;
const MIN_WINDOW_MS = 120_000;
const MAX_TERM_MS = 365 * 86_400_000;
const MAX_INTERVAL_MS = 6 * 3_600_000;

export type VentureTerms = {
  title: string;
  /** Exact bytes when the corresponding on-chain text is not lossless UTF-8. */
  titleHex?: string;
  brief: string;
  briefHex?: string;
  developer: string;
  goal: number;
  unitPrice: bigint;
  minimumYes: number;
  quorum: number;
  fundingDeadline: number;
  deliveryDeadline: number;
  voteClose: number;
  offer: string;
  offerHex?: string;
  price: bigint;
  perSale: bigint;
  saleWindow: number;
  fee: number;
  feeTo: string;
};

export type Venture = {
  terms: VentureTerms;
  positions: Position[];
  evidence: string | null;
  evidenceHex?: string;
  ballots: Ballot[];
  salesClose: number | null;
  sales: number;
};

export type VenturePayout = {
  address: string;
  lovelace: bigint;
  role: "reserve" | "developer" | "fee" | "refund" | "share";
};

function paymentKey(address: string): string {
  const parsed = parseAddress(address);
  if (parsed?.networkId !== 0 || parsed.payment.kind !== "key") {
    throw new Error("Developers and backers must use testnet payment key addresses.");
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
  return Number.isSafeInteger(time) && time > 0;
}

export function validateVentureInterval(from: number, until: number): void {
  if (!validTime(from) || !validTime(until) || from >= until || until - from > MAX_INTERVAL_MS) {
    throw new Error("Use a nonempty validity interval of at most six hours.");
  }
}

function validateTerms(terms: VentureTerms) {
  const { goal, minimumYes, quorum, unitPrice, price, perSale, fee } = terms;
  const { fundingDeadline, deliveryDeadline, voteClose, saleWindow } = terms;
  const developerKey = paymentKey(terms.developer);
  const title = textBytes(terms.title, terms.titleHex, 64, "Title");
  const brief = textBytes(terms.brief, terms.briefHex, 384, "Brief");
  const offer = textBytes(terms.offer, terms.offerHex, 128, "Offer");
  if (!Number.isSafeInteger(goal) || goal < 2 || goal > 7) {
    throw new Error("The funding goal must be 2 to 7 whole units.");
  }
  if (!Number.isSafeInteger(minimumYes) || 2 * minimumYes <= goal || minimumYes > goal) {
    throw new Error("Approval must require a strict majority of the funding goal.");
  }
  if (!Number.isSafeInteger(quorum) || quorum < 2 || quorum > minimumYes) {
    throw new Error("Require at least two distinct approvals and at most the minimum yes units.");
  }
  if (typeof unitPrice !== "bigint" || unitPrice < MIN_AMOUNT || BigInt(goal) * unitPrice > MAX_AMOUNT) {
    throw new Error("A unit must cost at least 2 tADA and the goal cannot exceed 100 million tADA.");
  }
  if (
    typeof price !== "bigint" || price > MAX_AMOUNT || typeof perSale !== "bigint" ||
    perSale < BigInt(goal) * MIN_AMOUNT || price - perSale < MIN_AMOUNT
  ) {
    throw new Error("Allow at least 2 tADA per unit and 2 tADA for the developer per sale, up to 100 million tADA.");
  }
  if (!Number.isSafeInteger(fee) || fee < 0 || fee > MAX_FEE_BPS || parseAddress(terms.feeTo)?.networkId !== 0) {
    throw new Error("Use a fee of 0 to 500 basis points and a testnet fee address.");
  }
  if (
    !validTime(fundingDeadline) || !validTime(deliveryDeadline) || !validTime(voteClose) ||
    fundingDeadline >= deliveryDeadline || voteClose - deliveryDeadline < MIN_WINDOW_MS ||
    voteClose - fundingDeadline >= MAX_TERM_MS || !Number.isSafeInteger(saleWindow) ||
    saleWindow < MIN_WINDOW_MS || saleWindow > MAX_TERM_MS || !validTime(voteClose + saleWindow)
  ) {
    throw new Error("Allow time for funding, delivery and at least two minutes of voting, then 2 minutes to 365 days of sales.");
  }
  return { developerKey, title, brief, offer };
}

function validateSales(terms: VentureTerms, sales: number) {
  if (!Number.isSafeInteger(sales) || sales < 0 || BigInt(sales) * terms.price > MAX_AMOUNT) {
    throw new Error("Sales must be whole and receipts cannot exceed 100 million tADA.");
  }
}

function validateVenture(v: Venture) {
  const { terms, positions, ballots, salesClose, sales } = v;
  const { goal, quorum, minimumYes } = terms;
  const bytes = validateTerms(terms);
  if (!Array.isArray(positions) || !Array.isArray(ballots) || positions.length > goal || ballots.length > positions.length) {
    throw new Error("Expected at most one position per funded unit and one ballot per position.");
  }
  // Map insertion order is the required refund and settlement order.
  const backers = new Map<string, Position>();
  let fundedUnits = 0;
  for (const position of positions) {
    const key = paymentKey(position.refundTo);
    if (key === bytes.developerKey || backers.has(key)) {
      throw new Error("Each backer needs a distinct payment key other than the developer's.");
    }
    if (!Number.isSafeInteger(position.units) || position.units < 1 || position.units >= goal) {
      throw new Error("Back at least one whole unit and fewer than the funding goal.");
    }
    fundedUnits += position.units;
    backers.set(key, position);
  }
  if (fundedUnits > goal || backers.size + goal - fundedUnits < quorum) {
    throw new Error("Stay within the funding goal and leave enough units to reach quorum.");
  }
  const evidence = v.evidence === null ? null : textBytes(v.evidence, v.evidenceHex, 128, "Evidence");
  if (evidence === null && (v.evidenceHex !== undefined || ballots.length)) {
    throw new Error("Evidence must be present before voting.");
  }
  if (evidence !== null && fundedUnits !== goal) throw new Error("Delivery requires full funding.");

  const voters = new Set<string>();
  const yes = new Set<string>();
  let yesUnits = 0;
  for (const { voter, approve } of ballots) {
    const key = requireHash28(voter, "voter");
    const position = backers.get(key);
    if (!position || voters.has(key) || typeof approve !== "boolean") {
      throw new Error("Only one yes or no ballot per backer is allowed.");
    }
    voters.add(key);
    if (approve) {
      yes.add(key);
      yesUnits += position.units;
    }
  }
  const approved = yes.size >= quorum && yesUnits >= minimumYes;
  const decision = { approved, yesKeys: yes.size, yesUnits, totalUnits: goal, fundedUnits };
  validateSales(terms, sales);
  if (salesClose === null) {
    if (sales !== 0) throw new Error("Resolve the project before recording sales.");
  } else if (!approved || !validTime(salesClose) || salesClose <= terms.voteClose + terms.saleWindow) {
    throw new Error("Sales require approval and a full sales window after voting.");
  }
  return { bytes, evidence, backers, yes, decision };
}

/** Plutus data in spec/venture.md field order. No signed text is re-normalized. */
export function ventureDatum(v: Venture): Data {
  const { bytes, evidence } = validateVenture(v);
  const { terms, positions, ballots, salesClose, sales } = v;
  return mConStr0([
    mConStr0([
      bytes.title, bytes.brief, encodeAddressData(terms.developer),
      terms.goal, terms.unitPrice, terms.minimumYes, terms.quorum,
      terms.fundingDeadline, terms.deliveryDeadline, terms.voteClose,
      bytes.offer, terms.price, terms.perSale, terms.saleWindow,
      terms.fee, encodeAddressData(terms.feeTo),
    ]),
    positions.map(({ refundTo, units }) => mConStr0([encodeAddressData(refundTo), units])),
    evidence === null ? mConStr1([]) : mConStr0([evidence]),
    ballots.map(({ voter, approve }) => mConStr0([voter.toLowerCase(), encodeBool(approve)])),
    salesClose === null ? mConStr1([]) : mConStr0([salesClose]),
    sales,
  ]);
}

export function encodeVentureDatum(v: Venture): string {
  return serializeData(ventureDatum(v), "Mesh");
}

export function decodeVentureDatum(cbor: string, networkId: 0): Venture {
  if (networkId !== 0) throw new Error("Backer projects are testnet only.");
  const [rawTerms, positions, rawEvidence, ballots, rawClose, sales] = fields(parseDatum(cbor), 6);
  // Mesh decodes only the first CBOR item.
  const reader = new core.CborReader(core.HexBlob(cbor));
  reader.skipValue();
  if (reader.getBytesRemaining() !== 0) throw new Error("Unexpected bytes after the venture datum.");
  const [
    rawTitle, rawBrief, developer, goal, unitPrice, minimumYes, quorum,
    fundingDeadline, deliveryDeadline, voteClose, rawOffer, price, perSale, saleWindow, fee, feeTo,
  ] = fields(rawTerms, 16);
  const title = decodeTextBytes(rawTitle);
  const brief = decodeTextBytes(rawBrief);
  const offer = decodeTextBytes(rawOffer);
  const reference = option(rawEvidence);
  const evidence = reference === null ? null : decodeTextBytes(reference);
  const close = option(rawClose);
  const v: Venture = {
    terms: {
      title: title.text,
      ...(title.validUtf8 ? {} : { titleHex: title.rawHex }),
      brief: brief.text,
      ...(brief.validUtf8 ? {} : { briefHex: brief.rawHex }),
      developer: decodeKeyAddress(developer, networkId),
      goal: positiveInt(goal),
      unitPrice: lovelace(unitPrice),
      minimumYes: positiveInt(minimumYes),
      quorum: positiveInt(quorum),
      fundingDeadline: positiveInt(fundingDeadline),
      deliveryDeadline: positiveInt(deliveryDeadline),
      voteClose: positiveInt(voteClose),
      offer: offer.text,
      ...(offer.validUtf8 ? {} : { offerHex: offer.rawHex }),
      price: lovelace(price),
      perSale: lovelace(perSale),
      saleWindow: positiveInt(saleWindow),
      fee: nonNegativeInt(fee),
      feeTo: decodeAddress(feeTo, networkId),
    },
    positions: list(positions).map((item) => {
      const [address, units] = fields(item, 2);
      return { refundTo: decodeKeyAddress(address, networkId), units: positiveInt(units) };
    }),
    evidence: evidence?.text ?? null,
    ...(evidence && !evidence.validUtf8 ? { evidenceHex: evidence.rawHex } : {}),
    ballots: list(ballots).map((item) => {
      const [voter, approve] = fields(item, 2);
      return { voter: hash(voter), approve: bool(approve) };
    }),
    salesClose: close === null ? null : positiveInt(close),
    sales: nonNegativeInt(sales),
  };
  validateVenture(v);
  return v;
}

export function ventureBalance(v: Venture): bigint {
  const { decision } = validateVenture(v);
  const pool = v.salesClose === null
    ? BigInt(decision.fundedUnits) * v.terms.unitPrice
    : BigInt(v.sales) * v.terms.perSale;
  return VENTURE_RESERVE + pool;
}

/** Both the weighted threshold and distinct affirmative key count must be met. */
export function ventureDecision(v: Venture) {
  return validateVenture(v).decision;
}

/** Settings bind creation only. Later transitions use the terms locked in the datum. */
export function openVenture(terms: VentureTerms, rules: Rules, from: number, until: number): Venture {
  validateVentureInterval(from, until);
  validateTerms(terms);
  if (until >= terms.fundingDeadline || terms.voteClose - from > MAX_TERM_MS) {
    throw new Error("Open before the funding deadline and finish voting within 365 days of opening.");
  }
  if (
    rules.open !== true || !Number.isSafeInteger(rules.maxContributors) || terms.goal > rules.maxContributors ||
    !Number.isSafeInteger(rules.minQuorum) || terms.quorum !== Math.max(2, rules.minQuorum) ||
    terms.fee !== rules.fee || !sameAddress(terms.feeTo, rules.feeTo)
  ) {
    throw new Error("Check that Settings allow new projects and that the goal, quorum and fee follow their rules.");
  }
  return { terms: { ...terms }, positions: [], evidence: null, ballots: [], salesClose: null, sales: 0 };
}

export function backVenture(v: Venture, refundTo: string, units: number, until: number): Venture {
  if (!validTime(until) || until > v.terms.fundingDeadline || v.evidence !== null) {
    throw new Error("Back the project by its funding deadline and before delivery.");
  }
  validateVenture(v);
  const next = { ...v, positions: [...v.positions, { refundTo, units }] };
  validateVenture(next);
  return next;
}

export function deliverVenture(v: Venture, evidence: string, until: number, evidenceHex?: string): Venture {
  if (!validTime(until) || until > v.terms.deliveryDeadline || v.evidence !== null || typeof evidence !== "string") {
    throw new Error("Submit one evidence reference by the delivery deadline.");
  }
  validateVenture(v);
  const next = { ...v, evidence, ...(evidenceHex === undefined ? {} : { evidenceHex }) };
  validateVenture(next);
  return next;
}

export function voteOnVenture(v: Venture, voter: string, approve: boolean, until: number): Venture {
  const { backers } = validateVenture(v);
  const key = requireHash28(voter, "voter");
  if (v.evidence === null || v.salesClose !== null || !validTime(until) || until > v.terms.voteClose) {
    throw new Error("Vote after delivery and by the voting deadline.");
  }
  if (!backers.has(key) || typeof approve !== "boolean") throw new Error("Only backers may vote yes or no.");
  const others = v.ballots.filter((ballot) => ballot.voter.toLowerCase() !== key);
  return { ...v, ballots: [{ voter: key, approve }, ...others] };
}

function resolutionDeadline(v: Venture, fundedUnits: number): number {
  if (v.salesClose !== null) throw new Error("The project has already been resolved.");
  if (fundedUnits < v.terms.goal) return v.terms.fundingDeadline;
  return v.evidence === null ? v.terms.deliveryDeadline : v.terms.voteClose;
}

/** Earliest validity start for permissionless resolution of this state. */
export function ventureResolutionDeadline(v: Venture): number {
  return resolutionDeadline(v, ventureDecision(v).fundedUnits);
}

function reserve(terms: VentureTerms): VenturePayout {
  return { address: terms.developer, lovelace: VENTURE_RESERVE, role: "reserve" };
}

/** A failed project closes. On success the reserve remains at output zero. */
export function resolveVenture(v: Venture, from: number, until: number): {
  next: Venture | null;
  payouts: VenturePayout[];
} {
  validateVentureInterval(from, until);
  const { backers, decision, yes } = validateVenture(v);
  if (from < resolutionDeadline(v, decision.fundedUnits)) {
    throw new Error("Wait until the funding, delivery or voting deadline to resolve this project.");
  }
  const { terms } = v;
  let next: Venture | null = null;
  const payouts: VenturePayout[] = [];
  if (decision.approved) {
    const salesClose = until + terms.saleWindow;
    if (!validTime(salesClose)) throw new Error("The sales deadline exceeds the supported time range.");
    next = { ...v, salesClose };
    const gross = BigInt(decision.yesUnits) * terms.unitPrice;
    const rawFee = gross * BigInt(terms.fee) / FEE_DENOMINATOR;
    const fee = rawFee >= MIN_FEE_LOVELACE ? rawFee : 0n;
    payouts.push({ address: terms.developer, lovelace: gross - fee, role: "developer" });
    if (fee) payouts.push({ address: terms.feeTo, lovelace: fee, role: "fee" });
  } else {
    payouts.push(reserve(terms));
  }
  for (const [key, { refundTo, units }] of backers) {
    if (decision.approved && yes.has(key)) continue;
    payouts.push({ address: refundTo, lovelace: BigInt(units) * terms.unitPrice, role: "refund" });
  }
  return { next, payouts };
}

export function buyFromVenture(v: Venture, until: number): { next: Venture; payouts: VenturePayout[] } {
  validateVenture(v);
  if (v.salesClose === null || !validTime(until) || until > v.salesClose) {
    throw new Error("Buy after approval and by the sales deadline.");
  }
  const sales = v.sales + 1;
  validateSales(v.terms, sales);
  const { developer, price, perSale } = v.terms;
  return {
    next: { ...v, sales },
    payouts: [{ address: developer, lovelace: price - perSale, role: "developer" }],
  };
}

/** Final settlement in position order. The last paying backer receives any rounding remainder. */
export function venturePayouts(v: Venture, from: number): VenturePayout[] {
  const { backers, decision, yes } = validateVenture(v);
  if (v.salesClose === null || !validTime(from) || from < v.salesClose) {
    throw new Error("Settle after the sales window closes.");
  }
  const payouts = [reserve(v.terms)];
  if (!v.sales) return payouts;
  const pool = BigInt(v.sales) * v.terms.perSale;
  let remaining = pool;
  let eligible = yes.size;
  for (const [key, { refundTo, units }] of backers) {
    if (!yes.has(key)) continue;
    eligible--;
    const share = eligible === 0 ? remaining : pool * BigInt(units) / BigInt(decision.yesUnits);
    remaining -= share;
    payouts.push({ address: refundTo, lovelace: share, role: "share" });
  }
  return payouts;
}
