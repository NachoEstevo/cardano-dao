import {
  type Data,
  mConStr0,
  mConStr1,
  pubKeyAddress,
  scriptAddress,
  serializeAddressObj,
  serializeData,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { type Campaign, campaignBalance, encodeCampaignDatum } from "./campaign.js";
import {
  buyFromClub,
  clubBalance,
  clubDatum,
  clubDecision,
  decodeClubDatum,
  openClub,
  voteInClub,
} from "./club.js";
import { encodeAddressData, utf8ToHex } from "./datum.js";
import type { LiveCampaign } from "./protocol.js";

const A = "aa".repeat(28);
const B = "bb".repeat(28);
const REVIEWER = "cc".repeat(28);
const TEAM_A = serializeAddressObj(pubKeyAddress(A, "11".repeat(28)), 0);
const TEAM_B = serializeAddressObj(pubKeyAddress(B, "22".repeat(28), true), 0);
const DEVELOPER = serializeAddressObj(pubKeyAddress("dd".repeat(28)), 0);
const START = 1_800_000_000_000;
const END = START + 60_000;
const SALES_CLOSE = END + 60_000;
const VOTE_CLOSE = SALES_CLOSE + 120_000;
const TERMS = {
  offer: "Hosted installation",
  price: 100_000_000n,
  perSale: 40_000_000n,
  proposal: "Publish a compatibility report",
  beneficiary: serializeAddressObj(pubKeyAddress(REVIEWER), 0),
  grant: 10_000_000n,
  salesClose: SALES_CLOSE,
  voteClose: VOTE_CLOSE,
};

function paidCampaign(): LiveCampaign {
  const campaign: Campaign = {
    terms: {
      title: "Reports",
      brief: "Build a reporting tool",
      developer: DEVELOPER,
      sponsor: TEAM_A,
      reserve: 10_000_000n,
      approvers: [A, B],
      quorum: 2,
      goal: 100,
      minimum: 25,
      fundingDeadline: START - 120_000,
      milestones: [
        { unitPrice: 3_000_000n, deadline: START - 60_000 },
        { unitPrice: 7_000_000n, deadline: END },
      ],
      fee: 200,
      feeTo: TEAM_B,
    },
    positions: [{ refundTo: TEAM_A, units: 25 }, { refundTo: TEAM_B, units: 75 }],
    evidence: ["First release"],
  };
  const id = "ef".repeat(32);
  const policy = "ab".repeat(28);
  const unit = policy + id;
  const lovelace = campaignBalance(campaign);
  return {
    id,
    unit,
    lovelace,
    campaign,
    utxo: {
      input: { txHash: "ff".repeat(32), outputIndex: 0 },
      output: {
        address: serializeAddressObj(scriptAddress(policy), 0),
        amount: [{ unit: "lovelace", quantity: String(lovelace) }, { unit, quantity: "1" }],
        plutusData: encodeCampaignDatum(campaign),
      },
    },
  };
}

describe("opening a club", () => {
  it("snapshots the campaign's original members and locks the reserve separately", () => {
    const source = paidCampaign();
    const input = { ...TERMS, developer: TEAM_A, campaignId: "00".repeat(32), members: [], sales: 7 };
    const club = openClub(source, input, START, END);
    source.campaign.positions[0].units = 10;

    expect(club).toEqual({
      terms: {
        ...TERMS,
        campaignId: source.id,
        developer: DEVELOPER,
        members: [{ refundTo: TEAM_A, units: 25 }, { refundTo: TEAM_B, units: 75 }],
      },
      sales: 0,
      ballots: [],
    });
    expect(clubBalance(club)).toBe(10_000_000n);
  });

  it("requires full funding, a paid milestone and a remaining live milestone", () => {
    const live = paidCampaign();
    const open = () => openClub(live, TERMS, START, END);
    live.campaign.positions[0].units = 24;
    expect(open).toThrow();
    live.campaign.positions[0].units = 25;
    live.campaign.evidence = [];
    expect(open).toThrow();
    live.campaign.evidence = ["First", "Last"];
    expect(open).toThrow();
    live.campaign.evidence.pop();
    live.campaign.terms.milestones[1].deadline = END - 1;
    expect(open).toThrow();
  });

  it("checks a nonempty interval ending strictly before sales close, and both voting limits", () => {
    const live = paidCampaign();
    const last = START + 365 * 86_400_000;
    expect(openClub(live, { ...TERMS, voteClose: last }, START, END).terms.voteClose).toBe(last);
    expect(() => openClub(live, TERMS, END, END)).toThrow();
    expect(() => openClub(live, TERMS, NaN, END)).toThrow();
    expect(() => openClub(live, TERMS, START, END - 0.5)).toThrow();
    expect(() => openClub(live, { ...TERMS, salesClose: END }, START, END)).toThrow();
    expect(() => openClub(live, { ...TERMS, voteClose: VOTE_CLOSE - 1 }, START, END)).toThrow();
    expect(() => openClub(live, { ...TERMS, voteClose: last + 1 }, START, END)).toThrow();
  });

  it("requires distinct testnet payment keys even across different stake credentials", () => {
    const live = paidCampaign();
    const sameKey = serializeAddressObj(pubKeyAddress(A), 0);
    for (const beneficiary of [
      DEVELOPER, sameKey, serializeAddressObj(scriptAddress(REVIEWER), 0),
      serializeAddressObj(pubKeyAddress(REVIEWER), 1),
    ]) {
      expect(() => openClub(live, { ...TERMS, beneficiary }, START, END)).toThrow();
    }
    const open = () => openClub(live, TERMS, START, END);
    live.campaign.positions[1].refundTo = sameKey;
    expect(open).toThrow();
    live.campaign.positions[1].refundTo = DEVELOPER;
    expect(open).toThrow();
    live.campaign.positions[1].refundTo = serializeAddressObj(pubKeyAddress(B), 1);
    expect(open).toThrow();
  });

  it("bounds member count and positive units independently of the campaign goal", () => {
    const live = paidCampaign();
    const open = () => openClub(live, TERMS, START, END);
    live.campaign.positions = [{ refundTo: TEAM_A, units: 100 }];
    expect(open).toThrow();
    live.campaign.positions.push({ refundTo: TEAM_B, units: 0 });
    expect(open).toThrow();
    live.campaign.positions[0].units = 500_000_000;
    live.campaign.positions[1].units = 500_000_000;
    live.campaign.terms.goal = 1_000_000_000;
    expect(open().terms.members).toHaveLength(2);
    live.campaign.positions[0].units++;
    live.campaign.terms.goal++;
    expect(open).toThrow();
  });

  it("applies the caps and the single-sale payout floor to the smallest member", () => {
    const live = paidCampaign();
    const open = (changes: Partial<typeof TERMS>) => openClub(live, { ...TERMS, ...changes }, START, END);
    // With 25 of 100 units, 10,666,667 * 3/4 leaves exactly 8,000,000 after rounding.
    expect(open({ perSale: 10_666_667n, price: 21_333_334n }).sales).toBe(0);
    expect(open({ grant: 2_000_000n }).sales).toBe(0);
    expect(open({ price: 100_000_000_000_000n, grant: 100_000_000_000_000n }).sales).toBe(0);
    for (const changes of [
      { perSale: 10_666_666n }, { price: 79_999_999n }, { grant: 1_999_999n },
      { grant: 100_000_000_000_001n }, { price: 100_000_000_000_001n },
    ]) {
      expect(() => open(changes)).toThrow();
    }
  });

  it("limits the actual text bytes and requires a 32-byte source id", () => {
    const live = paidCampaign();
    const open = (changes: Partial<typeof TERMS>) => openClub(live, { ...TERMS, ...changes }, START, END);
    const offer = "é".repeat(64);
    const proposal = "🎁".repeat(40);
    expect(open({ offer, proposal }).terms.offer).toBe(offer);
    for (const changes of [{ offer: offer + "x" }, { proposal: proposal + "x" }, { offer: "" }, { proposal: "" }]) {
      expect(() => open(changes)).toThrow();
    }
    live.id = "ef".repeat(31);
    expect(() => open({})).toThrow();
  });
});

describe("purchases, voting and distributions", () => {
  const initial = openClub(paidCampaign(), TERMS, START, END);

  it("collects only the treasury share until sales close, keeping the reserve separate", () => {
    expect(clubDecision(initial)).toEqual({
      treasury: 0n, funded: false, approved: false, yesKeys: 0, yesUnits: 0,
      totalUnits: 100, grant: 0n, shares: [],
    });
    const sale = buyFromClub(initial, SALES_CLOSE - 1);
    expect(initial.sales).toBe(0);
    expect(sale.sales).toBe(1);
    expect(clubBalance(sale)).toBe(50_000_000n);
    expect(clubDecision(sale)).toEqual({
      treasury: 40_000_000n, funded: true, approved: false, yesKeys: 0, yesUnits: 0,
      totalUnits: 100, grant: 0n,
      shares: [{ address: TEAM_A, amount: 10_000_000n }, { address: TEAM_B, amount: 30_000_000n }],
    });
    expect(() => buyFromClub(initial, SALES_CLOSE)).toThrow();
    expect(() => buyFromClub(initial, NaN)).toThrow();
    expect(() => buyFromClub({ ...initial, sales: Number.MAX_SAFE_INTEGER }, END)).toThrow();
  });

  it("requires two keys and a strict majority, replacing earlier votes by payment key", () => {
    const sale = buyFromClub(initial, END);
    const one = voteInClub(sale, B, true, SALES_CLOSE);
    expect(clubDecision(one)).toMatchObject({ yesKeys: 1, yesUnits: 75, approved: false, grant: 0n });
    const both = voteInClub(one, A, true, SALES_CLOSE);
    expect(clubDecision(both)).toEqual({
      treasury: 40_000_000n, funded: true, approved: true, yesKeys: 2, yesUnits: 100,
      totalUnits: 100, grant: 10_000_000n,
      shares: [{ address: TEAM_A, amount: 7_500_000n }, { address: TEAM_B, amount: 22_500_000n }],
    });
    const changed = voteInClub(both, B.toUpperCase(), false, VOTE_CLOSE - 1);
    expect(changed.ballots).toEqual([{ voter: B, approve: false }, { voter: A, approve: true }]);
    expect(clubDecision(changed)).toMatchObject({ yesKeys: 1, yesUnits: 25, approved: false, grant: 0n });
    expect(both.ballots[0]).toEqual({ voter: A, approve: true });
  });

  it("does not count a tie and assigns all rounding dust to the last member", () => {
    const live = paidCampaign();
    const last = serializeAddressObj(pubKeyAddress("33".repeat(28)), 0);
    live.campaign.positions[1].units = 25;
    live.campaign.positions.push({ refundTo: last, units: 50 });
    const club = openClub(live, { ...TERMS, perSale: 40_000_003n }, START, END);
    const one = voteInClub(buyFromClub(club, END), A, true, SALES_CLOSE);
    const tie = voteInClub(one, B, true, SALES_CLOSE);
    expect(clubDecision(tie)).toEqual({
      treasury: 40_000_003n, funded: true, approved: false, yesKeys: 2, yesUnits: 50,
      totalUnits: 100, grant: 0n,
      shares: [
        { address: TEAM_A, amount: 10_000_000n }, { address: TEAM_B, amount: 10_000_000n },
        { address: last, amount: 20_000_003n },
      ],
    });
  });

  it("accepts votes only from members in the voting window with four times the grant", () => {
    const club = openClub(paidCampaign(), { ...TERMS, perSale: 39_999_999n }, START, END);
    const first = buyFromClub(club, END);
    expect(clubDecision(first).funded).toBe(false);
    expect(() => voteInClub(first, A, true, SALES_CLOSE)).toThrow();
    const second = buyFromClub(first, END);
    expect(clubDecision(second).funded).toBe(true);
    expect(() => voteInClub(second, REVIEWER, true, SALES_CLOSE)).toThrow();
    expect(() => voteInClub(second, A, true, SALES_CLOSE - 1)).toThrow();
    expect(() => voteInClub(second, A, true, VOTE_CLOSE)).toThrow();
    expect(() => voteInClub(second, A, true, NaN)).toThrow();
  });

  it("settles an eight-member round exactly above JS number precision with a one-unit majority", () => {
    const live = paidCampaign();
    live.campaign.terms.goal = 1_000_000_000;
    live.campaign.terms.minimum = 20_000_000;
    const keys = Array.from({ length: 9 }, (_, i) => ("0" + (i + 1)).repeat(28));
    const units = [250_000_000, 250_000_001, ...Array<number>(5).fill(83_333_333), 83_333_334];
    live.campaign.positions = units.map((n, i) => ({
      refundTo: serializeAddressObj(pubKeyAddress(keys[i]), 0),
      units: n,
    }));
    const terms = { ...TERMS, price: 100_000_000_000_000n, perSale: 49_999_999_999_997n };
    const sold = { ...openClub(live, terms, START, END), sales: 201 };
    const one = voteInClub(sold, keys[0], true, SALES_CLOSE);
    const result = clubDecision(voteInClub(one, keys[1], true, SALES_CLOSE));
    expect(result.grant).toBe(10_000_000n);
    expect(result.shares.map((p) => p.amount)).toEqual([
      2_512_499_997_499_849n, 2_512_500_007_549_849n,
      ...Array<bigint>(5).fill(837_499_995_816_616n), 837_500_005_866_619n,
    ]);

    live.campaign.positions[0].units -= 100_000_000;
    live.campaign.positions.push({
      refundTo: serializeAddressObj(pubKeyAddress(keys[8]), 0),
      units: 100_000_000,
    });
    expect(() => openClub(live, terms, START, END)).toThrow();
  });
});

describe("club datum", () => {
  const live = paidCampaign();
  const terms = [
    live.id, encodeAddressData(DEVELOPER),
    [mConStr0([encodeAddressData(TEAM_A), 25]), mConStr0([encodeAddressData(TEAM_B), 75])],
    utf8ToHex(TERMS.offer), 100_000_000n, 40_000_000n,
    utf8ToHex(TERMS.proposal), encodeAddressData(TERMS.beneficiary), 10_000_000n,
    SALES_CLOSE, VOTE_CLOSE,
  ];
  const yes = mConStr0([A, mConStr1([])]);
  const no = mConStr0([B, mConStr0([])]);
  const cbor = (data: Data) => serializeData(data, "Mesh");

  it("uses the specified field order, booleans and complete Shelley addresses", () => {
    const sold = buyFromClub(openClub(live, TERMS, START, END), END);
    const voted = voteInClub(voteInClub(sold, B, false, SALES_CLOSE), A, true, SALES_CLOSE);
    const expected = cbor(mConStr0([mConStr0(terms), 1, [yes, no]]));
    expect(cbor(clubDatum(voted))).toBe(expected);
    expect(decodeClubDatum(expected, 0)).toEqual(voted);
  });

  it("preserves arbitrary bytes across purchases and votes, rejecting mismatched display text", () => {
    const raw = [...terms];
    raw[3] = "ff".repeat(128);
    raw[6] = "efbbbf80";
    const club = decodeClubDatum(cbor(mConStr0([mConStr0(raw), 0, []])), 0);
    expect(club.terms).toMatchObject({
      offer: "�".repeat(128), offerHex: raw[3], proposal: "\ufeff�", proposalHex: raw[6],
    });
    const voted = voteInClub(buyFromClub(club, END), A, true, SALES_CLOSE);
    expect(cbor(clubDatum(voted))).toBe(cbor(mConStr0([mConStr0(raw), 1, [yes]])));
    club.terms.offer = "different";
    expect(() => clubDatum(club)).toThrow();
  });

  it("rejects trailing CBOR, extra fields, wrong constructors and malformed counters", () => {
    const raw = mConStr0(terms);
    const encoded = cbor(mConStr0([raw, 0, []]));
    expect(() => decodeClubDatum(encoded + "00", 0)).toThrow();
    // @ts-expect-error JavaScript callers may pass a mainnet network id.
    expect(() => decodeClubDatum(encoded, 1)).toThrow();
    for (const invalid of [
      mConStr1([raw, 0, []]),
      mConStr0([raw, 0, [], 1]),
      mConStr0([mConStr0([...terms, 0]), 0, []]),
      mConStr0([raw, -1, []]),
      mConStr0([raw, 1n << 53n, []]),
    ]) {
      expect(() => decodeClubDatum(cbor(invalid), 0)).toThrow();
    }
  });

  it("rejects duplicate, outsider, unaffordable and malformed ballots", () => {
    const raw = mConStr0(terms);
    for (const ballots of [
      [yes, yes],
      [mConStr0([REVIEWER, mConStr1([])])],
      [mConStr0([A, 1])],
      [mConStr0([A, mConStr1([]), 1])],
    ]) {
      expect(() => decodeClubDatum(cbor(mConStr0([raw, 1, ballots])), 0)).toThrow();
    }
    expect(() => decodeClubDatum(cbor(mConStr0([raw, 0, [yes]])), 0)).toThrow();
  });
});
