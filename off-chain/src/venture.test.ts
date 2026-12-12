import {
  mConStr0, mConStr1, pubKeyAddress, scriptAddress, serializeAddressObj, serializeData,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import type { Rules } from "./campaign.js";
import { encodeAddressData } from "./datum.js";
import {
  backVenture,
  buyFromVenture,
  decodeVentureDatum,
  deliverVenture,
  encodeVentureDatum,
  openVenture,
  resolveVenture,
  validateVentureInterval,
  ventureBalance,
  ventureDecision,
  venturePayouts,
  ventureResolutionDeadline,
  type Venture,
  type VenturePayout,
  type VentureTerms,
  voteOnVenture,
} from "./venture.js";

const DEVELOPER = serializeAddressObj(pubKeyAddress("dd".repeat(28)), 0);
const A = "aa".repeat(28);
const B = "bb".repeat(28);
const C = "cc".repeat(28);
const ALICE = serializeAddressObj(pubKeyAddress(A, "01".repeat(28)), 0);
const BOB = serializeAddressObj(pubKeyAddress(B, "02".repeat(28), true), 0);
const CAROL = serializeAddressObj(pubKeyAddress(C), 0);
const FEE_TO = serializeAddressObj(scriptAddress("ee".repeat(28), "11".repeat(28), true), 0);
const START = 1_800_000_000_000;
const END = START + 60_000;
const FUNDING = END + 60_000;
const DELIVERY = FUNDING + 60_000;
const VOTE = DELIVERY + 120_000;
const YEAR = 365 * 86_400_000;
const MAX_AMOUNT = 100_000_000_000_000n;
const RULES: Rules = { open: true, minQuorum: 1, maxContributors: 10, fee: 200, feeTo: FEE_TO };
const TERMS: VentureTerms = {
  title: "Report generator",
  brief: "Export a report as CSV",
  developer: DEVELOPER,
  goal: 5,
  unitPrice: 25_000_000n,
  minimumYes: 4,
  quorum: 2,
  fundingDeadline: FUNDING,
  deliveryDeadline: DELIVERY,
  voteClose: VOTE,
  offer: "One report",
  price: 100_000_000n,
  perSale: 40_000_000n,
  saleWindow: 120_000,
  fee: 200,
  feeTo: FEE_TO,
};

function open(changes: Partial<VentureTerms> = {}, rules: Partial<Rules> = {}) {
  return openVenture({ ...TERMS, ...changes }, { ...RULES, ...rules }, START, END);
}

function funded(changes: Partial<VentureTerms> = {}) {
  const first = backVenture(open(changes), ALICE, 1, FUNDING);
  const second = backVenture(first, BOB, 3, FUNDING);
  return backVenture(second, CAROL, 1, FUNDING);
}

function approved(changes: Partial<VentureTerms> = {}) {
  const v = deliverVenture(funded(changes), "report", DELIVERY);
  return voteOnVenture(voteOnVenture(v, A, true, VOTE), B, true, VOTE);
}

function total(payouts: VenturePayout[]) {
  return payouts.reduce((sum, payout) => sum + payout.lovelace, 0n);
}

const RESERVE = { address: DEVELOPER, lovelace: 15_000_000n, role: "reserve" };
const REFUNDS = [
  { address: ALICE, lovelace: 25_000_000n, role: "refund" },
  { address: BOB, lovelace: 75_000_000n, role: "refund" },
  { address: CAROL, lovelace: 25_000_000n, role: "refund" },
];

describe("resolution and settlement", () => {
  it("refunds in position order on shortfall, missing delivery or insufficient approval", () => {
    const submitted = deliverVenture(funded({ minimumYes: 3 }), "report", DELIVERY);
    const singleKey = voteOnVenture(submitted, B, true, VOTE);
    expect(ventureDecision(singleKey)).toMatchObject({ approved: false, yesKeys: 1, yesUnits: 3 });
    const cases: [Venture, number, number][] = [
      [open(), FUNDING, 0], [backVenture(open(), ALICE, 1, FUNDING), FUNDING, 1],
      [funded(), DELIVERY, 3], [submitted, VOTE, 3], [singleKey, VOTE, 3],
      [approved({ minimumYes: 5 }), VOTE, 3],
    ];
    for (const [v, deadline, count] of cases) {
      expect(ventureResolutionDeadline(v)).toBe(deadline);
      expect(() => resolveVenture(v, deadline - 1, deadline + 1)).toThrow();
      const result = resolveVenture(v, deadline, deadline + 1);
      expect(result).toEqual({ next: null, payouts: [RESERVE, ...REFUNDS.slice(0, count)] });
      expect(total(result.payouts)).toBe(ventureBalance(v));
    }
  });

  it("spends only approvals, reserves the entire sale window and pays backers only on settlement", () => {
    const v = approved();
    const until = VOTE + YEAR;
    const close = until + TERMS.saleWindow;
    const { next, payouts } = resolveVenture(v, until - 1, until);
    expect(payouts).toEqual([
      { address: DEVELOPER, lovelace: 98_000_000n, role: "developer" },
      { address: FEE_TO, lovelace: 2_000_000n, role: "fee" },
      REFUNDS[2],
    ]);
    expect(next).toEqual({ ...v, salesClose: close });
    if (!next) throw new Error("Expected a continuing project");
    expect(ventureBalance(next)).toBe(15_000_000n);
    expect(total(payouts) + ventureBalance(next)).toBe(ventureBalance(v));
    expect(venturePayouts(next, close)).toEqual([RESERVE]);
    expect(() => resolveVenture(next, until, until + 1)).toThrow();
    expect(() => voteOnVenture(next, A, false, VOTE)).toThrow();
    expect(() => venturePayouts(v, close)).toThrow();
    expect(() => buyFromVenture(v, close)).toThrow();
    expect(() => buyFromVenture(next, close + 1)).toThrow();
    const sale = buyFromVenture(next, close);
    expect(sale.payouts).toEqual([{ address: DEVELOPER, lovelace: 60_000_000n, role: "developer" }]);
    expect(sale.next).toEqual({ ...next, sales: 1 });
    expect(ventureBalance(sale.next)).toBe(55_000_000n);
    expect(total(sale.payouts) + ventureBalance(sale.next)).toBe(TERMS.price + ventureBalance(next));
    expect(() => venturePayouts(sale.next, close - 1)).toThrow();
    expect(venturePayouts(sale.next, close)).toEqual([
      RESERVE,
      { address: ALICE, lovelace: 10_000_000n, role: "share" },
      { address: BOB, lovelace: 30_000_000n, role: "share" },
    ]);
  });

  it("refunds no and absent voters, skips a sub-minimum fee and assigns dust to the last yes", () => {
    const keys = Array.from({ length: 7 }, (_, i) => ("0" + (i + 1)).repeat(28));
    const addresses = keys.map((key) => serializeAddressObj(pubKeyAddress(key), 0));
    const initial = open({ goal: 7, unitPrice: 24_999_999n, perSale: 14_000_003n });
    const full = addresses.reduce((v, address) => backVenture(v, address, 1, FUNDING), initial);
    let voted = deliverVenture(full, "report", DELIVERY);
    for (const i of [2, 0, 1, 3, 6, 5]) voted = voteOnVenture(voted, keys[i], i !== 1 && i !== 6, VOTE);
    const { next, payouts } = resolveVenture(voted, VOTE, VOTE + 1);
    expect(payouts).toEqual([
      { address: DEVELOPER, lovelace: 99_999_996n, role: "developer" },
      ...[1, 4, 6].map((i) => ({ address: addresses[i], lovelace: 24_999_999n, role: "refund" })),
    ]);
    if (!next?.salesClose) throw new Error("Expected sales to open");
    expect(total(payouts) + ventureBalance(next)).toBe(ventureBalance(voted));
    const sale = buyFromVenture(next, next.salesClose);
    const settlement = venturePayouts(sale.next, next.salesClose);
    expect(settlement).toEqual([
      RESERVE,
      ...[0, 2, 3].map((i) => ({ address: addresses[i], lovelace: 3_500_000n, role: "share" })),
      { address: addresses[5], lovelace: 3_500_003n, role: "share" },
    ]);
    expect(total(settlement)).toBe(ventureBalance(sale.next));
  });

  it("floors fees in lovelace, caps gross sales and guards the latest possible sales close", () => {
    const v = approved({ unitPrice: 25_000_019n, price: MAX_AMOUNT / 2n });
    const until = Number.MAX_SAFE_INTEGER - TERMS.saleWindow;
    expect(() => resolveVenture(v, until, until + 1)).toThrow();
    const { payouts, next } = resolveVenture(v, until - 1, until);
    expect(payouts.map((p) => p.lovelace)).toEqual([98_000_075n, 2_000_001n, 25_000_019n]);
    if (!next?.salesClose) throw new Error("Expected sales to open");
    expect(next.salesClose).toBe(Number.MAX_SAFE_INTEGER);
    const first = buyFromVenture(next, next.salesClose);
    const second = buyFromVenture(first.next, next.salesClose);
    expect(ventureBalance(second.next)).toBe(95_000_000n);
    expect(() => buyFromVenture(second.next, Number.MAX_SAFE_INTEGER)).toThrow();
    expect(() => ventureBalance({ ...second.next, sales: 3 })).toThrow();
  });
});

describe("opening a venture", () => {
  it("opens an empty project only under the current Settings", () => {
    expect(open()).toEqual({
      terms: TERMS, positions: [], evidence: null, ballots: [], salesClose: null, sales: 0,
    });
    for (const rules of [
      { open: false }, { minQuorum: 3 }, { maxContributors: 4 }, { fee: 199 },
      { feeTo: serializeAddressObj(scriptAddress("ee".repeat(28)), 0) },
    ]) expect(() => open({}, rules)).toThrow();
    expect(open({ quorum: 3 }, { minQuorum: 3 }).terms.quorum).toBe(3);
    expect(() => open({ quorum: 3 })).toThrow();
    expect(() => open({ fee: 501 }, { fee: 501 })).toThrow();
  });

  it("bounds project size, minimum payouts and UTF-8 byte lengths independently", () => {
    expect(open({
      title: "é".repeat(32), brief: "界".repeat(128), offer: "é".repeat(64),
      unitPrice: MAX_AMOUNT / 5n, perSale: 10_000_000n, price: 12_000_000n,
    }).terms.unitPrice).toBe(20_000_000_000_000n);
    for (const changes of [
      { goal: 1 }, { goal: 8, minimumYes: 5 }, { goal: 5.5 }, { unitPrice: 1_999_999n },
      { unitPrice: MAX_AMOUNT / 5n + 1n }, { price: MAX_AMOUNT + 1n },
      { perSale: 9_999_999n }, { price: 41_999_999n }, { minimumYes: 2, goal: 4 },
      { minimumYes: 6 }, { minimumYes: 3.5 }, { title: "" }, { title: "é".repeat(33) },
      { brief: "界".repeat(129) }, { offer: "é".repeat(65) }, { developer: FEE_TO },
      { developer: serializeAddressObj(pubKeyAddress(A), 1) },
    ]) expect(() => open(changes)).toThrow();
    expect(() => open({ quorum: 5 }, { minQuorum: 5 })).toThrow();
    const feeTo = serializeAddressObj(scriptAddress("ee".repeat(28)), 1);
    expect(() => open({ feeTo }, { feeTo })).toThrow();
  });

  it("requires ordered deadlines, safe timestamps and positive intervals of at most six hours", () => {
    const width = 6 * 3_600_000;
    validateVentureInterval(START, START + width);
    for (const [from, until] of [
      [0, 1], [END, END], [START + 0.5, END], [NaN, END], [START, START + width + 1],
    ]) expect(() => validateVentureInterval(from, until)).toThrow();
    expect(open({ voteClose: START + YEAR, saleWindow: YEAR }).terms.saleWindow).toBe(YEAR);
    for (const changes of [
      { fundingDeadline: END }, { deliveryDeadline: FUNDING }, { voteClose: VOTE - 1 },
      { voteClose: START + YEAR + 1 }, { saleWindow: 119_999 }, { saleWindow: YEAR + 1 },
    ]) expect(() => open(changes)).toThrow();
    const last = Number.MAX_SAFE_INTEGER;
    expect(() => openVenture({
      ...TERMS, fundingDeadline: last - 300_000, deliveryDeadline: last - 250_000,
      voteClose: last - 119_999,
    }, RULES, last - 400_000, last - 399_999)).toThrow();
  });
});

describe("backing and voting", () => {
  it("rejects a tie with enough keys and a majority below a stricter Settings quorum", () => {
    const first = backVenture(open({ goal: 4, minimumYes: 3 }), ALICE, 1, FUNDING);
    const second = backVenture(first, BOB, 1, FUNDING);
    const tied = backVenture(second, CAROL, 2, FUNDING);
    const strict = backVenture(open({ quorum: 3 }, { minQuorum: 3 }), ALICE, 1, FUNDING);
    const threeKeys = backVenture(backVenture(strict, BOB, 3, FUNDING), CAROL, 1, FUNDING);
    for (const full of [tied, threeKeys]) {
      const v = deliverVenture(full, "report", DELIVERY);
      const two = voteOnVenture(voteOnVenture(v, A, true, VOTE), B, true, VOTE);
      expect(ventureDecision(two)).toMatchObject({ approved: false, yesKeys: 2 });
      expect(resolveVenture(two, VOTE, VOTE + 1).next).toBeNull();
      expect(ventureDecision(voteOnVenture(two, C, true, VOTE)).approved).toBe(true);
    }
  });

  it("keeps quorum reachable and counts payment keys independently of stake credentials", () => {
    const v = open({ quorum: 3 }, { minQuorum: 3 });
    for (const units of [0, 1.5, 4, 5]) expect(() => backVenture(v, ALICE, units, FUNDING)).toThrow();
    const backed = backVenture(v, ALICE, 3, FUNDING);
    expect(ventureBalance(v)).toBe(15_000_000n);
    expect(ventureBalance(backed)).toBe(90_000_000n);
    expect(() => backVenture(backed, BOB, 2, FUNDING)).toThrow();
    expect(() => backVenture(backed, BOB, 1, FUNDING + 1)).toThrow();
    for (const address of [
      serializeAddressObj(pubKeyAddress(A), 0), serializeAddressObj(pubKeyAddress(B), 1),
      serializeAddressObj(scriptAddress(C), 0), DEVELOPER,
    ]) expect(() => backVenture(backed, address, 1, FUNDING)).toThrow();
    expect(() => deliverVenture(backed, "report", DELIVERY)).toThrow();
  });

  it("rejects malformed input before adding a position or replaying delivery bytes", () => {
    // @ts-expect-error An empty iterable is not a valid position list from an untyped caller.
    expect(() => backVenture({ ...open(), positions: "" }, ALICE, 1, FUNDING)).toThrow();
    const full = funded();
    const extra = serializeAddressObj(pubKeyAddress("ab".repeat(28)), 0);
    expect(() => backVenture(full, extra, 1, FUNDING)).toThrow();
    expect(() => deliverVenture(full, "report", DELIVERY, "ff")).toThrow();
    const delivered = deliverVenture(full, "�", DELIVERY, "ff");
    expect(decodeVentureDatum(encodeVentureDatum(delivered), 0)).toEqual(delivered);
  });

  it("requires evidence, allows one delivery and gives each funded key one replaceable ballot", () => {
    const full = funded();
    expect(() => voteOnVenture(full, A, true, VOTE)).toThrow();
    expect(() => deliverVenture(full, "report", DELIVERY + 1)).toThrow();
    expect(() => deliverVenture(full, "é".repeat(65), DELIVERY)).toThrow();
    const delivered = deliverVenture(full, "é".repeat(64), DELIVERY);
    expect(() => deliverVenture(delivered, "new", DELIVERY)).toThrow();
    expect(() => voteOnVenture(delivered, "ee".repeat(28), true, VOTE)).toThrow();
    expect(() => voteOnVenture(delivered, B, true, VOTE + 1)).toThrow();
    const one = voteOnVenture(delivered, B, true, VOTE);
    expect(ventureDecision(one)).toMatchObject({ approved: false, yesUnits: 3, yesKeys: 1 });
    const two = voteOnVenture(one, A, true, VOTE);
    const changed = voteOnVenture(two, B.toUpperCase(), false, VOTE);
    expect(changed.ballots).toEqual([{ voter: B, approve: false }, { voter: A, approve: true }]);
    expect(ventureDecision(changed)).toMatchObject({ approved: false, yesUnits: 1, yesKeys: 1 });
    expect(ventureDecision(two)).toEqual({
      approved: true, yesUnits: 4, yesKeys: 2, totalUnits: 5, fundedUnits: 5,
    });
  });
});

describe("venture datum", () => {
  const terms = mConStr0([
    "ff", "efbbbf80", encodeAddressData(DEVELOPER), 5, 25_000_000n, 4, 2,
    FUNDING, DELIVERY, VOTE, "ff".repeat(128), 100_000_000n, 40_000_000n, 120_000,
    200, encodeAddressData(FEE_TO),
  ]);
  const positions = [
    mConStr0([encodeAddressData(ALICE), 1]), mConStr0([encodeAddressData(BOB), 3]),
    mConStr0([encodeAddressData(CAROL), 1]),
  ];
  const none = mConStr1([]);
  const evidence = mConStr0(["ff80"]);
  const yes = mConStr0([A, mConStr1([])]);
  const no = mConStr0([C, mConStr0([])]);
  const ballots = [yes, no, mConStr0([B, mConStr1([])])];
  const close = mConStr0([VOTE + 120_001]);
  const parts = [terms, positions, evidence, ballots, close, 1];

  it("preserves the specified wire order, arbitrary bytes and both stake credential types", () => {
    const cbor = serializeData(mConStr0(parts), "Mesh");
    const decoded = decodeVentureDatum(cbor, 0);
    expect(decoded).toMatchObject({
      terms: {
        ...TERMS, title: "�", titleHex: "ff", brief: "\ufeff�", briefHex: "efbbbf80",
        offer: "�".repeat(128), offerHex: "ff".repeat(128),
      },
      positions: funded().positions, evidence: "��", evidenceHex: "ff80", salesClose: VOTE + 120_001,
      ballots: [{ voter: A, approve: true }, { voter: C, approve: false }, { voter: B, approve: true }],
    });
    expect(encodeVentureDatum(decoded)).toBe(cbor);
    expect(() => encodeVentureDatum({ ...decoded, evidence: "different" })).toThrow();
    expect(() => encodeVentureDatum({ ...decoded, terms: { ...decoded.terms, title: "changed" } })).toThrow();
    for (const v of [open(), funded(), approved()]) {
      expect(decodeVentureDatum(encodeVentureDatum(v), 0)).toEqual(v);
    }
  });

  it("rejects malformed CBOR, duplicate voters and impossible project histories", () => {
    const cbor = serializeData(mConStr0(parts), "Mesh");
    expect(() => decodeVentureDatum(cbor + "00", 0)).toThrow();
    // @ts-expect-error Runtime callers cannot switch this project to mainnet.
    expect(() => decodeVentureDatum(cbor, 1)).toThrow();
    for (const invalid of [
      mConStr1(parts), mConStr0([...parts, 42]), mConStr0([terms, [], mConStr1([1]), [], none, 0]),
      mConStr0([terms, positions, mConStr0([]), [], none, 0]),
      mConStr0([terms, positions, evidence, [mConStr0([A, 1])], none, 0]),
      mConStr0([terms, positions, evidence, [yes, yes], none, 0]),
      mConStr0([terms, positions, evidence, [mConStr0(["ee".repeat(28), mConStr1([])])], none, 0]),
      mConStr0([terms, positions, none, [yes], none, 0]),
      mConStr0([terms, [], evidence, [], none, 0]),
      mConStr0([terms, positions, evidence, [yes], close, 0]),
      mConStr0([terms, positions, evidence, ballots, mConStr0([VOTE + 120_000]), 0]),
      mConStr0([terms, positions, evidence, ballots, none, 1]),
      mConStr0([terms, positions, evidence, ballots, close, -1]),
      mConStr0([terms, positions, evidence, ballots, close, 1n << 53n]),
    ]) expect(() => decodeVentureDatum(serializeData(invalid, "Mesh"), 0)).toThrow();
  });
});
