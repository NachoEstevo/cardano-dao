import {
  type Data, mConStr0, mConStr1, pubKeyAddress, scriptAddress, serializeAddressObj, serializeData,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { encodeAddressData } from "./datum.js";
import {
  buyFromTreasury,
  decodeTreasuryDatum,
  joinTreasury,
  openTreasury,
  proposeInvoice,
  resolveInvoice,
  treasuryBalance,
  treasuryDatum,
  treasuryDecision,
  treasuryFunded,
  treasuryPayouts,
  type TreasuryTerms,
  voteOnInvoice,
} from "./treasury.js";

const A = "aa".repeat(28);
const B = "bb".repeat(28);
const C = "cc".repeat(28);
const TEAM_A = serializeAddressObj(pubKeyAddress(A, "11".repeat(28)), 0);
const TEAM_B = serializeAddressObj(pubKeyAddress(B, "22".repeat(28), true), 0);
const TEAM_C = serializeAddressObj(pubKeyAddress(C), 0);
const REVIEWER = serializeAddressObj(pubKeyAddress("dd".repeat(28)), 0);
const START = 1_800_000_000_000;
const END = START + 60_000;
const DEADLINE = END + 60_000;
const CLOSE = DEADLINE + 600_000;
const TERMS: TreasuryTerms = {
  name: "Integration DAO",
  purpose: "Maintain the integration",
  members: [{ refundTo: TEAM_A, units: 25 }, { refundTo: TEAM_B, units: 75 }],
  unitPrice: 1_000_000n,
  offer: "Installation",
  price: 20_000_000n,
  maxInvoice: 15_000_000n,
  spendLimit: 25_000_000n,
  fundingDeadline: DEADLINE,
  voteWindow: 120_000,
  closesAt: CLOSE,
};

function open(changes: Partial<TreasuryTerms> = {}) {
  return openTreasury({ ...TERMS, ...changes }, START, END);
}

const REVIEW = {
  proposer: A,
  recipient: TEAM_C,
  title: "Compatibility review",
  evidence: "Report 1",
  amount: 10_000_000n,
};
const VOTE_CLOSE = DEADLINE + 120_000;

function funded(changes: Partial<TreasuryTerms> = {}) {
  return joinTreasury(open(changes), B, END);
}

it("collects a sale, pays the approved invoice and rejects a single-key majority", () => {
  const first = proposeInvoice(funded(), REVIEW, END, DEADLINE);
  expect(first.pending).toEqual({ ...REVIEW, voteClose: VOTE_CLOSE, ballots: [] });
  const one = voteOnInvoice(first, B, true, VOTE_CLOSE);
  const sold = buyFromTreasury(one, VOTE_CLOSE);
  expect(treasuryBalance(sold)).toBe(135_000_000n);
  const both = voteOnInvoice(sold, A, true, VOTE_CLOSE);
  expect(treasuryDecision(both)).toEqual({ approved: true, yesKeys: 2, yesUnits: 100, totalUnits: 100 });
  const paid = resolveInvoice(both, VOTE_CLOSE);
  expect(paid).toMatchObject({ spent: 10_000_000n, pending: null, proposers: [A] });
  expect(treasuryBalance(paid)).toBe(125_000_000n);
  const next = proposeInvoice(paid, { ...REVIEW, proposer: B, amount: 15_000_000n }, VOTE_CLOSE, VOTE_CLOSE + 1);
  const majority = voteOnInvoice(next, B, true, VOTE_CLOSE + 2);
  expect(treasuryDecision(majority)).toEqual({ approved: false, yesKeys: 1, yesUnits: 75, totalUnits: 100 });
  expect(() => treasuryPayouts(majority, CLOSE)).toThrow();
  const rejected = resolveInvoice(majority, CLOSE);
  expect(rejected).toMatchObject({ spent: 10_000_000n, pending: null, proposers: [B, A] });
  expect(treasuryPayouts(rejected, CLOSE)).toEqual([
    { address: TEAM_A, lovelace: 15_000_000n, role: "reserve" },
    { address: TEAM_A, lovelace: 27_500_000n, role: "member" },
    { address: TEAM_B, lovelace: 82_500_000n, role: "member" },
  ]);
});

describe("treasury deposits", () => {
  it("enforces time and UTF-8 byte limits when opening", () => {
    const last = START + 365 * 86_400_000;
    const name = "é".repeat(32);
    expect(open({ name, closesAt: last, voteWindow: 604_800_000 }).terms.name).toBe(name);
    expect(open({ closesAt: DEADLINE + 240_000 }).terms.closesAt).toBe(DEADLINE + 240_000);
    expect(() => openTreasury(TERMS, END, END)).toThrow();
    expect(() => openTreasury(TERMS, NaN, END)).toThrow();
    expect(() => openTreasury(TERMS, START, END + 0.5)).toThrow();
    for (const changes of [
      { name: name + "x" }, { purpose: "x".repeat(257) }, { offer: "é".repeat(65) }, { offer: "" },
      { fundingDeadline: END }, { voteWindow: 119_999 }, { voteWindow: 604_800_001, closesAt: last },
      { closesAt: DEADLINE + 239_999 }, { closesAt: last + 1 },
    ]) expect(() => open(changes)).toThrow();
  });

  it("bounds commitments and spending in exact lovelace, independently of future sales", () => {
    const max = 100_000_000_000_000n;
    const members = TERMS.members.map(({ refundTo }) => ({ refundTo, units: 500_000_000 }));
    expect(treasuryBalance(funded({ members, unitPrice: 100_000n, price: max }))).toBe(max + 15_000_000n);
    expect(() => open({ members, unitPrice: 100_001n })).toThrow();
    members[0].units++;
    expect(() => open({ members, unitPrice: 99_999n })).toThrow();
    const minimum = { unitPrice: 160_000n, maxInvoice: 4_000_000n, spendLimit: 8_000_000n };
    expect(treasuryBalance(open(minimum))).toBe(19_000_000n);
    expect(() => open({ ...minimum, unitPrice: 159_999n, maxInvoice: 2_000_000n, spendLimit: 4_000_000n })).toThrow();
    for (const changes of [
      { unitPrice: 0n }, { price: max + 1n }, { price: 1_999_999n },
      { maxInvoice: 1_999_999n }, { maxInvoice: 25_000_001n, spendLimit: 50_000_000n },
      { spendLimit: 14_999_999n }, { spendLimit: 50_000_001n },
    ]) expect(() => open(changes)).toThrow();
  });

  it("requires distinct testnet payment keys even when stake credentials differ", () => {
    expect(() => open({ members: [TERMS.members[0]] })).toThrow();
    for (const refundTo of [
      serializeAddressObj(pubKeyAddress(A), 0), serializeAddressObj(pubKeyAddress(B), 1),
      serializeAddressObj(scriptAddress(B), 0),
    ]) {
      expect(() => open({ members: [TERMS.members[0], { refundTo, units: 75 }] })).toThrow();
    }
  });

  it("locks only the founder's deposit and reserve, activating on the last join", () => {
    const members = TERMS.members.map((member) => ({ ...member }));
    const initial = open({ members });
    members[0].units = 1;
    expect(initial).toEqual({ terms: TERMS, joined: [A], sales: 0, spent: 0n, proposers: [], pending: null });
    expect(treasuryBalance(initial)).toBe(40_000_000n);
    expect(treasuryFunded(initial)).toBe(false);
    const active = joinTreasury(initial, B.toUpperCase(), DEADLINE);
    expect(active.joined).toEqual([B, A]);
    expect(treasuryFunded(active)).toBe(true);
    expect(treasuryBalance(active)).toBe(115_000_000n);
    expect(initial.joined).toEqual([A]);
    expect(() => joinTreasury(initial, B, DEADLINE + 1)).toThrow();
    expect(() => joinTreasury(initial, A, END)).toThrow();
    expect(() => joinTreasury(initial, C, END)).toThrow();
  });

  it("refunds only joined members when funding fails, skipping gaps in terms order", () => {
    const initial = open({ members: [...TERMS.members, { refundTo: TEAM_C, units: 5 }] });
    const partial = joinTreasury(initial, C, DEADLINE);
    expect(() => buyFromTreasury(partial, END)).toThrow();
    expect(() => proposeInvoice(partial, { ...REVIEW, recipient: REVIEWER }, END, DEADLINE)).toThrow();
    expect(() => treasuryPayouts(partial, DEADLINE - 1)).toThrow();
    expect(treasuryPayouts(partial, DEADLINE)).toEqual([
      { address: TEAM_A, lovelace: 15_000_000n, role: "reserve" },
      { address: TEAM_A, lovelace: 25_000_000n, role: "member" },
      { address: TEAM_C, lovelace: 5_000_000n, role: "member" },
    ]);
  });
});

describe("treasury activity", () => {
  it("caps cumulative receipts and allocates rounding dust to the last member at expiry", () => {
    const max = 100_000_000_000_000n;
    const capped = buyFromTreasury(funded({ price: max }), CLOSE);
    expect(treasuryBalance(capped)).toBe(max + 115_000_000n);
    expect(() => buyFromTreasury(capped, CLOSE)).toThrow();
    expect(() => buyFromTreasury(funded(), CLOSE + 1)).toThrow();
    const sold = buyFromTreasury(funded({ price: 2_000_003n }), CLOSE);
    expect(() => treasuryPayouts(sold, CLOSE - 1)).toThrow();
    expect(treasuryPayouts(sold, CLOSE).map((p) => p.lovelace)).toEqual([15_000_000n, 25_500_000n, 76_500_003n]);
  });

  it("restricts proposals to one per member, one at a time, and a nonmember payment key", () => {
    const active = funded();
    const propose = (changes: Partial<typeof REVIEW>) => proposeInvoice(active, { ...REVIEW, ...changes }, END, DEADLINE);
    for (const changes of [
      { proposer: C }, { recipient: serializeAddressObj(pubKeyAddress(A), 0) },
      { recipient: serializeAddressObj(scriptAddress(C), 0) }, { recipient: serializeAddressObj(pubKeyAddress(C), 1) },
      { title: "" }, { evidence: "é".repeat(65) }, { amount: 1_999_999n }, { amount: 15_000_001n },
    ]) expect(() => propose(changes)).toThrow();
    const first = propose({ proposer: A.toUpperCase() });
    expect(() => proposeInvoice(first, { ...REVIEW, proposer: B }, END, DEADLINE)).toThrow();
    const failed = resolveInvoice(first, VOTE_CLOSE);
    expect(failed.spent).toBe(0n);
    expect(() => proposeInvoice(failed, REVIEW, VOTE_CLOSE, VOTE_CLOSE + 1)).toThrow();
    expect(() => resolveInvoice(failed, CLOSE)).toThrow();
  });

  it("allows a second payment only within the remaining lifetime budget, even after sales", () => {
    const first = proposeInvoice(funded({ spendLimit: 20_000_000n }), REVIEW, END, DEADLINE);
    const both = voteOnInvoice(voteOnInvoice(first, A, true, VOTE_CLOSE), B, true, VOTE_CLOSE);
    const paid = buyFromTreasury(resolveInvoice(both, VOTE_CLOSE), VOTE_CLOSE + 1);
    const second = (amount: bigint) =>
      proposeInvoice(paid, { ...REVIEW, amount, proposer: B }, VOTE_CLOSE + 1, VOTE_CLOSE + 2);
    expect(() => second(10_000_001n)).toThrow();
    const next = second(10_000_000n);
    const voted = voteOnInvoice(voteOnInvoice(next, A, true, VOTE_CLOSE + 3), B, true, VOTE_CLOSE + 3);
    expect(resolveInvoice(voted, CLOSE).spent).toBe(20_000_000n);
  });

  it("measures the vote window from the proposal end and permits resolution after expiry", () => {
    const active = funded();
    const last = CLOSE - 120_000;
    const pending = proposeInvoice(active, REVIEW, last - 120_000, last);
    expect(pending.pending?.voteClose).toBe(CLOSE);
    for (const [from, until] of [[last, last], [last - 120_001, last], [last, last + 1], [NaN, last]]) {
      expect(() => proposeInvoice(active, REVIEW, from, until)).toThrow();
    }
    expect(() => voteOnInvoice(pending, A, true, CLOSE + 1)).toThrow();
    expect(() => voteOnInvoice(pending, C, true, CLOSE)).toThrow();
    expect(() => resolveInvoice(pending, CLOSE - 1)).toThrow();
    expect(resolveInvoice(pending, CLOSE + 1).pending).toBeNull();
  });

  it("rejects a weighted tie and replaces only the changing member's ballot", () => {
    const members = [25, 25, 50].map((units, i) => ({ refundTo: [TEAM_A, TEAM_B, TEAM_C][i], units }));
    const active = joinTreasury(funded({ members }), C, DEADLINE);
    const pending = proposeInvoice(active, { ...REVIEW, recipient: REVIEWER }, DEADLINE, DEADLINE + 1);
    const tie = voteOnInvoice(voteOnInvoice(pending, A, true, VOTE_CLOSE), B, true, VOTE_CLOSE);
    expect(treasuryDecision(tie)).toEqual({ approved: false, yesKeys: 2, yesUnits: 50, totalUnits: 100 });
    const changed = voteOnInvoice(tie, A.toUpperCase(), false, VOTE_CLOSE);
    expect(changed.pending?.ballots).toEqual([{ voter: A, approve: false }, { voter: B, approve: true }]);
    expect(tie.pending?.ballots[1].approve).toBe(true);
  });
});

describe("treasury datum", () => {
  const terms = mConStr0([
    "ff", "efbbbf80",
    [mConStr0([encodeAddressData(TEAM_A), 25]), mConStr0([encodeAddressData(TEAM_B), 75])],
    1_000_000n, "ff".repeat(128), 20_000_000n, 15_000_000n, 25_000_000n,
    DEADLINE, 120_000, CLOSE,
  ]);
  const yes = mConStr0([A, mConStr1([])]);
  const no = mConStr0([B, mConStr0([])]);
  const pending = (ballots: Data[]) => mConStr0([mConStr0([
    A, encodeAddressData(TEAM_C), "80", "fffc", 10_000_000n, VOTE_CLOSE, ballots,
  ])]);
  const cbor = (datum: Data) => serializeData(datum, "Mesh");

  it("rejects malformed CBOR shapes and extra data, including invalid options and booleans", () => {
    const parts = [terms, [B, A], 1, 0n, [A]];
    const good = [...parts, pending([yes])];
    const encoded = cbor(mConStr0(good));
    expect(() => decodeTreasuryDatum(encoded + "00", 0)).toThrow();
    // @ts-expect-error Check untyped callers cannot select mainnet addresses.
    expect(() => decodeTreasuryDatum(encoded, 1)).toThrow();
    for (const malformed of [
      mConStr1(good), mConStr0([...good, 1]), mConStr0([...parts, mConStr0([])]),
      mConStr0([...parts, mConStr1([1])]), mConStr0([...parts, pending([mConStr0([A, 1])])]),
    ]) expect(() => decodeTreasuryDatum(cbor(malformed), 0)).toThrow();
  });

  it("rejects forged histories, impossible spending, duplicate keys and nonmember ballots", () => {
    const none = mConStr1([]);
    for (const invalid of [
      [[A, B], 0, 0n, [], none], [[A, A], 0, 0n, [], none], [[C, A], 0, 0n, [], none],
      [[A], 1, 0n, [], none], [[A], 0, 0n, [A], none], [[B, A], 1n << 53n, 0n, [], none],
      [[B, A], -1, 0n, [], none], [[B, A], 0, 1n, [A], none], [[B, A], 0, 15_000_001n, [A], none],
      [[B, A], 0, 0n, [C], none], [[B, A], 0, 0n, [A, A], none],
      [[B, A], 0, 0n, [B, A], pending([])], [[B, A], 0, 0n, [A], pending([yes, yes])],
      [[B, A], 0, 0n, [A], pending([mConStr0([C, mConStr1([])])])],
    ]) expect(() => decodeTreasuryDatum(cbor(mConStr0([terms, ...invalid])), 0)).toThrow();
  });

  it("keeps a valid UTF-8 state unchanged and refuses malformed JavaScript input", () => {
    const active = proposeInvoice(funded(), REVIEW, END, DEADLINE);
    expect(decodeTreasuryDatum(cbor(treasuryDatum(active)), 0)).toEqual(active);
    const invalid = { ...active, pending: { ...REVIEW, voteClose: VOTE_CLOSE, ballots: "" } };
    // @ts-expect-error JavaScript callers may supply a non-array list.
    expect(() => treasuryBalance(invalid)).toThrow();
  });

  it("round-trips invalid UTF-8, stake credentials, votes and both option constructors", () => {
    const datum = cbor(mConStr0([terms, [B, A], 1, 0n, [A], pending([no])]));
    const decoded = decodeTreasuryDatum(datum, 0);
    expect(decoded.terms).toMatchObject({
      members: TERMS.members, name: "�", nameHex: "ff", purpose: "\ufeff�", purposeHex: "efbbbf80",
      offer: "�".repeat(128), offerHex: "ff".repeat(128),
    });
    expect(decoded.pending).toMatchObject({ titleHex: "80", evidenceHex: "fffc", recipient: TEAM_C });
    const voted = voteOnInvoice(decoded, A, true, VOTE_CLOSE);
    expect(cbor(treasuryDatum(voted))).toBe(cbor(mConStr0([terms, [B, A], 1, 0n, [A], pending([yes, no])])));
    const resolved = resolveInvoice(voted, VOTE_CLOSE);
    const none = cbor(mConStr0([terms, [B, A], 1, 0n, [A], mConStr1([])]));
    expect(cbor(treasuryDatum(resolved))).toBe(none);
    expect(decodeTreasuryDatum(none, 0)).toEqual(resolved);
    decoded.terms.purpose = "different";
    expect(() => treasuryDatum(decoded)).toThrow();
  });
});
