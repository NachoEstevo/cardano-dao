import { core, type Data, mConStr0 } from "@meshsdk/core";

import { nextMilestone, paidCount, type Position, unitsLeft } from "./campaign.js";
import {
  bool,
  bytes,
  decodeKeyAddress,
  decodeTextBytes,
  encodeAddressData,
  encodeBool,
  fields,
  hash,
  hexToUtf8Lossy,
  integer,
  list,
  lovelace,
  nonNegativeInt,
  parseAddress,
  parseDatum,
  positiveInt,
  requireHash28,
  requireHexBytes,
  utf8ToHex,
} from "./datum.js";
import type { LiveCampaign } from "./protocol.js";

/** Lovelace returned to the developer at settlement. */
export const CLUB_RESERVE = 10_000_000n;
const MAX_ROUND_MS = 365 * 86_400_000;
const MIN_VOTING_MS = 120_000;
const MIN_PAYOUT = 2_000_000n;
const MAX_AMOUNT = 100_000_000_000_000n;

export type ClubTerms = {
  campaignId: string;
  developer: string;
  members: Position[];
  offer: string;
  /** Original bytes when the text on chain is not lossless UTF-8. */
  offerHex?: string;
  price: bigint;
  perSale: bigint;
  proposal: string;
  proposalHex?: string;
  beneficiary: string;
  grant: bigint;
  salesClose: number;
  voteClose: number;
};

export type Ballot = {
  /** Hex payment verification key hash, independent of stake credentials. */
  voter: string;
  approve: boolean;
};

export type Club = {
  terms: ClubTerms;
  sales: number;
  ballots: Ballot[];
};

function paymentKey(address: string): string {
  const parsed = parseAddress(address);
  if (parsed?.networkId !== 0 || parsed.payment.kind !== "key") {
    throw new Error("Club payouts require a testnet payment key address.");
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

function validateTerms(terms: ClubTerms) {
  const { salesClose, voteClose, members, price, grant, perSale } = terms;
  const campaignId = requireHexBytes(terms.campaignId, "campaign id");
  if (campaignId.length !== 64) throw new Error("Expected a 32-byte campaign id.");
  const offer = textBytes(terms.offer, terms.offerHex, 128, "Offer");
  const proposal = textBytes(terms.proposal, terms.proposalHex, 160, "Proposal");
  if (
    !Number.isSafeInteger(salesClose) || !Number.isSafeInteger(voteClose) ||
    voteClose - salesClose < MIN_VOTING_MS || voteClose - salesClose >= MAX_ROUND_MS
  ) {
    throw new Error("Voting must last at least 120 seconds and fit within a 365-day round.");
  }
  if (
    typeof price !== "bigint" || price > MAX_AMOUNT ||
    typeof perSale !== "bigint" || perSale <= 0n ||
    price - perSale < MIN_PAYOUT || 2n * perSale > price
  ) {
    throw new Error("Price cannot exceed 100 million ada. The developer keeps at least half and 2 ada.");
  }
  if (typeof grant !== "bigint" || grant < MIN_PAYOUT || grant > MAX_AMOUNT) {
    throw new Error("The proposed grant must be between 2 ada and 100 million ada.");
  }
  if (members.length < 2 || members.length > 8) {
    throw new Error("A club requires 2 to 8 members.");
  }
  const memberUnits = new Map<string, number>();
  let totalUnits = 0;
  for (const { refundTo, units } of members) {
    if (!Number.isSafeInteger(units) || units < 1 || totalUnits + units > 1_000_000_000) {
      throw new Error("Each member needs positive units, up to one billion in total.");
    }
    memberUnits.set(paymentKey(refundTo), units);
    totalUnits += units;
  }
  const keys = new Set([
    paymentKey(terms.developer),
    paymentKey(terms.beneficiary),
    ...memberUnits.keys(),
  ]);
  if (keys.size !== members.length + 2) {
    throw new Error("The developer, beneficiary and members must all use distinct payment keys.");
  }
  const minimumPool = 3n * perSale / 4n;
  for (const { units } of members) {
    if (minimumPool * BigInt(units) / BigInt(totalUnits) < MIN_PAYOUT) {
      throw new Error("A single sale must leave at least 2 ada per member after the maximum grant.");
    }
  }
  return { campaignId, offer, proposal, memberUnits, totalUnits };
}

function validateClub(club: Club) {
  const terms = validateTerms(club.terms);
  if (!Number.isSafeInteger(club.sales) || club.sales < 0) {
    throw new Error("Sales must be a nonnegative safe integer.");
  }
  const treasury = BigInt(club.sales) * club.terms.perSale;
  const funded = treasury >= 4n * club.terms.grant;
  if (club.ballots.length && !funded) {
    throw new Error("A vote requires a treasury of at least four times the grant.");
  }
  const voters = new Set<string>();
  let yesKeys = 0;
  let yesUnits = 0;
  for (const { voter, approve } of club.ballots) {
    const key = requireHash28(voter, "voter");
    const units = terms.memberUnits.get(key);
    if (units === undefined || voters.has(key) || typeof approve !== "boolean") {
      throw new Error("Only one yes or no ballot per club member is allowed.");
    }
    voters.add(key);
    if (approve) {
      yesKeys++;
      yesUnits += units;
    }
  }
  return { ...terms, treasury, funded, yesKeys, yesUnits };
}

/** Mesh Plutus Data in the exact constructor and field order of spec/club.md. */
export function clubDatum(club: Club): Data {
  const { campaignId, offer, proposal } = validateClub(club);
  const t = club.terms;
  return mConStr0([
    mConStr0([
      campaignId,
      encodeAddressData(t.developer),
      t.members.map(({ refundTo, units }) => mConStr0([encodeAddressData(refundTo), units])),
      offer,
      t.price,
      t.perSale,
      proposal,
      encodeAddressData(t.beneficiary),
      t.grant,
      t.salesClose,
      t.voteClose,
    ]),
    club.sales,
    club.ballots.map(({ voter, approve }) => mConStr0([voter.toLowerCase(), encodeBool(approve)])),
  ]);
}

/** Decode and validate the inline datum. Address data itself carries no network tag. */
export function decodeClubDatum(cbor: string, networkId: 0): Club {
  if (networkId !== 0) throw new Error("Clubs are testnet only.");
  const [rawTerms, sales, ballots] = fields(parseDatum(cbor), 3);
  // Mesh deserializes the first value even if another CBOR item follows it.
  const reader = new core.CborReader(core.HexBlob(cbor));
  reader.skipValue();
  if (reader.getBytesRemaining() !== 0) throw new Error("Unexpected bytes after the club datum.");
  const [
    campaignId, developer, members, rawOffer, price, perSale,
    rawProposal, beneficiary, grant, salesClose, voteClose,
  ] = fields(rawTerms, 11);
  const offer = decodeTextBytes(rawOffer);
  const proposal = decodeTextBytes(rawProposal);
  const club: Club = {
    terms: {
      campaignId: bytes(campaignId),
      developer: decodeKeyAddress(developer, networkId),
      members: list(members).map((item) => {
        const [address, units] = fields(item, 2);
        return { refundTo: decodeKeyAddress(address, networkId), units: positiveInt(units) };
      }),
      offer: offer.text,
      ...(offer.validUtf8 ? {} : { offerHex: offer.rawHex }),
      price: lovelace(price),
      perSale: lovelace(perSale),
      proposal: proposal.text,
      ...(proposal.validUtf8 ? {} : { proposalHex: proposal.rawHex }),
      beneficiary: decodeKeyAddress(beneficiary, networkId),
      grant: lovelace(grant),
      salesClose: integer(salesClose),
      voteClose: integer(voteClose),
    },
    sales: nonNegativeInt(sales),
    ballots: list(ballots).map((item) => {
      const [voter, approve] = fields(item, 2);
      return { voter: hash(voter), approve: bool(approve) };
    }),
  };
  validateClub(club);
  return club;
}

export function clubBalance(club: Club): bigint {
  return CLUB_RESERVE + validateClub(club).treasury;
}

/** Project settlement using the ballots that are currently confirmed. */
export function clubDecision(club: Club) {
  const { treasury, funded, totalUnits, yesKeys, yesUnits } = validateClub(club);
  const { members } = club.terms;
  const approved = funded && yesKeys >= 2 && 2 * yesUnits > totalUnits;
  const grant = approved ? club.terms.grant : 0n;
  const distributable = treasury - grant;
  let remaining = distributable;
  const shares = club.sales === 0 ? [] : members.map(({ refundTo, units }, i) => {
    const amount = i === members.length - 1
      ? remaining
      : distributable * BigInt(units) / BigInt(totalUnits);
    remaining -= amount;
    return { address: refundTo, amount };
  });
  return { treasury, funded, approved, yesKeys, yesUnits, totalUnits, grant, shares };
}

/** Snapshot a live campaign authenticated by the protocol reader. */
export function openClub(
  live: LiveCampaign,
  terms: Omit<ClubTerms, "developer" | "campaignId" | "members">,
  start: number,
  end: number,
): Club {
  const { campaign } = live;
  const next = nextMilestone(campaign);
  if (unitsLeft(campaign) !== 0 || paidCount(campaign) === 0 || !next) {
    throw new Error("A club needs a fully funded campaign with both paid and pending milestones.");
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end) {
    throw new Error("Opening requires a finite, nonempty validity interval.");
  }
  if (!Number.isSafeInteger(next.deadline) || end > next.deadline) {
    throw new Error("The opening interval must end by the next milestone deadline.");
  }
  if (end >= terms.salesClose || terms.voteClose - start > MAX_ROUND_MS) {
    throw new Error("Sales must close after opening and voting must end within 365 days.");
  }
  const club: Club = {
    terms: {
      campaignId: live.id,
      developer: campaign.terms.developer,
      members: campaign.positions.map(({ refundTo, units }) => ({ refundTo, units })),
      offer: terms.offer,
      ...(terms.offerHex === undefined ? {} : { offerHex: terms.offerHex }),
      price: terms.price,
      perSale: terms.perSale,
      proposal: terms.proposal,
      ...(terms.proposalHex === undefined ? {} : { proposalHex: terms.proposalHex }),
      beneficiary: terms.beneficiary,
      grant: terms.grant,
      salesClose: terms.salesClose,
      voteClose: terms.voteClose,
    },
    sales: 0,
    ballots: [],
  };
  validateTerms(club.terms);
  return club;
}

export function buyFromClub(club: Club, now: number): Club {
  if (!Number.isSafeInteger(now) || now >= club.terms.salesClose || club.ballots.length > 0) {
    throw new Error("Purchases must happen before sales close.");
  }
  validateClub(club);
  if (club.sales === Number.MAX_SAFE_INTEGER) throw new Error("Too many sales.");
  return { terms: club.terms, sales: club.sales + 1, ballots: [] };
}

/** Replace this payment key's prior ballot, preserving all other votes in order. */
export function voteInClub(club: Club, voter: string, approve: boolean, now: number): Club {
  if (!Number.isSafeInteger(now) || now < club.terms.salesClose || now >= club.terms.voteClose) {
    throw new Error("Voting starts at sales close and ends before the voting deadline.");
  }
  const { memberUnits, funded } = validateClub(club);
  const key = requireHash28(voter, "voter");
  if (!funded) throw new Error("A vote requires a treasury of at least four times the grant.");
  if (!memberUnits.has(key)) throw new Error("Only club members can vote.");
  if (typeof approve !== "boolean") throw new Error("A vote must be yes or no.");
  const others = club.ballots.filter((b) => b.voter.toLowerCase() !== key);
  return { terms: club.terms, sales: club.sales, ballots: [{ voter: key, approve }, ...others] };
}
