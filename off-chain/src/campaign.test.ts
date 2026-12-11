import {
  core,
  mConStr0,
  mConStr1,
  pubKeyAddress,
  scriptAddress,
  serializeAddressObj,
  serializeData,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  applyContribution,
  applyPayment,
  type Campaign,
  campaignBalance,
  campaignPrice,
  campaignStage,
  contributionBounds,
  decodeCampaignDatum,
  encodeCampaignDatum,
  MAX_CAMPAIGN_SPAN_MS,
  nextMilestone,
  paidCount,
  paymentSplit,
  refundAmount,
  refundAmounts,
  refundDueAt,
  remainingRate,
  type Rules,
  type Terms,
  type TxValidityRange,
  unitsLeft,
  unitsSold,
  validateTerms,
} from "./campaign.js";
import { encodeAddressData, utf8ToHex } from "./datum.js";

const ADA = 1_000_000n;
const DAY_MS = 24 * 60 * 60 * 1000;

const hashOf = (byte: string) => byte.repeat(28);

const DEV_KEY = hashOf("11");
const SPONSOR_KEY = hashOf("22");
const ANA_KEY = hashOf("33");
const BRUNO_KEY = hashOf("44");
const FEE_KEY = hashOf("55");
const STAKE_KEY = hashOf("66");
const STAKE_SCRIPT = hashOf("77");
const PAY_SCRIPT = hashOf("88");
const APPROVER_1 = hashOf("aa");
const APPROVER_2 = hashOf("bb");
const APPROVER_3 = hashOf("cc");
const APPROVER_4 = hashOf("dd");
const APPROVER_5 = hashOf("ee");
const APPROVER_6 = hashOf("ff");

// Shelley address variants on testnet (networkId = 0) and mainnet (networkId = 1).
const DEV_ADDR = serializeAddressObj(pubKeyAddress(DEV_KEY, STAKE_KEY, false), 0);
const SPONSOR_ADDR = serializeAddressObj(pubKeyAddress(SPONSOR_KEY), 0);
const ANA_ADDR = serializeAddressObj(pubKeyAddress(ANA_KEY, STAKE_KEY, false), 0);
const BRUNO_ADDR = serializeAddressObj(pubKeyAddress(BRUNO_KEY, STAKE_SCRIPT, true), 0);
const FEE_KEY_ADDR = serializeAddressObj(pubKeyAddress(FEE_KEY, STAKE_KEY, false), 0);
const FEE_SCRIPT_ENT_ADDR = serializeAddressObj(scriptAddress(PAY_SCRIPT), 0);
const FEE_SCRIPT_BASE_KEY_ADDR = serializeAddressObj(
  scriptAddress(PAY_SCRIPT, STAKE_KEY, false),
  0,
);
const FEE_SCRIPT_BASE_SCRIPT_ADDR = serializeAddressObj(
  scriptAddress(PAY_SCRIPT, STAKE_SCRIPT, true),
  0,
);
const POINTER_ADDR = core.Cardano.PointerAddress.fromCredentials(
  0,
  { type: core.Cardano.CredentialType.KeyHash, hash: core.Crypto.Hash28ByteBase16(DEV_KEY) },
  { slot: core.Cardano.Slot(1), txIndex: 2, certIndex: 3 },
)
  .toAddress()
  .toBech32();
const REWARD_ADDR = core.Cardano.RewardAddress.fromCredentials(
  0,
  { type: core.Cardano.CredentialType.KeyHash, hash: core.Crypto.Hash28ByteBase16(STAKE_KEY) },
)
  .toAddress()
  .toBech32();
const BYRON_ADDR = "Ae2tdPwUPEZKQuZh2UndEoTKEakMYHGNjJVYmNZgJk2qqgHouxDsA5oT83n";

const TX_START = 1_750_000_000_000;
const TX_END = TX_START + 180_000;
const TX_RANGE: TxValidityRange = { start: TX_START, end: TX_END };

const FUNDING_DEADLINE = TX_START + 10 * DAY_MS;
const M1_DEADLINE = TX_START + 40 * DAY_MS;
const M2_DEADLINE = TX_START + 90 * DAY_MS;

const DEFAULT_RULES: Rules = {
  open: true,
  minQuorum: 2,
  maxContributors: 50,
  fee: 200,
  feeTo: FEE_KEY_ADDR,
};

function sampleTerms(overrides: Partial<Terms> = {}): Terms {
  return {
    title: "Epoch Reports",
    brief: "CSV export and final epoch report for stake pool operators.",
    developer: DEV_ADDR,
    sponsor: SPONSOR_ADDR,
    reserve: 5n * ADA,
    approvers: [APPROVER_1, APPROVER_2, APPROVER_3],
    quorum: 2,
    goal: 100,
    minimum: 5,
    fundingDeadline: FUNDING_DEADLINE,
    milestones: [
      { unitPrice: 3n * ADA, deadline: M1_DEADLINE },
      { unitPrice: 7n * ADA, deadline: M2_DEADLINE },
    ],
    fee: 200,
    feeTo: FEE_KEY_ADDR,
    ...overrides,
  };
}

function sampleCampaign(overrides: Partial<Campaign> = {}): Campaign {
  return {
    terms: sampleTerms(),
    positions: [],
    evidence: [],
    ...overrides,
  };
}

describe("Worked example from spec/campaign.md (Ana 25 / Bruno 75)", () => {
  it("matches all four rows of the worked example table", () => {
    const base = sampleCampaign();
    expect(campaignPrice(base.terms)).toBe(10n * ADA);
    expect(campaignBalance(base)).toBe(5n * ADA);

    // Row 1: Funding closed at 99 units (Ana 25, Bruno 74).
    const partial = applyContribution(
      applyContribution(base, ANA_ADDR, 25),
      BRUNO_ADDR,
      74,
    );
    expect(unitsSold(partial)).toBe(99);
    expect(unitsLeft(partial)).toBe(1);
    expect(campaignBalance(partial)).toBe(5n * ADA + 990n * ADA);
    expect(campaignStage(partial, FUNDING_DEADLINE)).toEqual({
      kind: "refundDue",
      reason: "fundingExpired",
      dueAt: FUNDING_DEADLINE,
    });
    expect(refundAmounts(partial)).toEqual([
      { refundTo: ANA_ADDR, lovelace: 250n * ADA },
      { refundTo: BRUNO_ADDR, lovelace: 740n * ADA },
    ]);

    // Row 2: All 100 units sold (Bruno tops up the last 1 unit < minimum), first milestone unpaid.
    expect(contributionBounds(partial, BRUNO_ADDR)).toEqual({
      min: 1,
      max: 1,
      existingPosition: true,
      existingUnits: 74,
    });
    const funded = applyContribution(partial, BRUNO_ADDR, 1);
    expect(funded.positions).toEqual([
      { refundTo: ANA_ADDR, units: 25 },
      { refundTo: BRUNO_ADDR, units: 75 },
    ]);
    expect(unitsSold(funded)).toBe(100);
    expect(unitsLeft(funded)).toBe(0);
    expect(campaignBalance(funded)).toBe(5n * ADA + 1_000n * ADA);
    expect(campaignStage(funded, M1_DEADLINE)).toEqual({
      kind: "refundDue",
      reason: "milestoneExpired",
      dueAt: M1_DEADLINE,
    });
    expect(refundAmounts(funded)).toEqual([
      { refundTo: ANA_ADDR, lovelace: 250n * ADA },
      { refundTo: BRUNO_ADDR, lovelace: 750n * ADA },
    ]);

    // Row 3: First milestone paid (294 ada dev, 6 ada protocol), second unpaid.
    const pay1 = applyPayment(funded, "ipfs://milestone-1-csv-export");
    expect(pay1.closed).toBe(false);
    expect(pay1.split).toEqual({
      total: 300n * ADA,
      fee: 6n * ADA,
      developer: 294n * ADA,
    });
    expect(paidCount(pay1.campaign)).toBe(1);
    expect(remainingRate(pay1.campaign)).toBe(7n * ADA);
    expect(campaignBalance(pay1.campaign)).toBe(5n * ADA + 700n * ADA);
    expect(refundAmounts(pay1.campaign)).toEqual([
      { refundTo: ANA_ADDR, lovelace: 175n * ADA },
      { refundTo: BRUNO_ADDR, lovelace: 525n * ADA },
    ]);

    // Row 4: Both milestones paid (total 980 ada dev, 20 ada protocol, 0 refunds).
    const pay2 = applyPayment(pay1.campaign, "ipfs://milestone-2-final-report");
    expect(pay2.closed).toBe(true);
    expect(pay2.split).toEqual({
      total: 700n * ADA,
      fee: 14n * ADA,
      developer: 686n * ADA,
    });
    expect(pay1.split.developer + pay2.split.developer).toBe(980n * ADA);
    expect(pay1.split.fee + pay2.split.fee).toBe(20n * ADA);
    expect(remainingRate(pay2.campaign)).toBe(0n);
    expect(refundAmount(pay2.campaign.positions[0]!, pay2.campaign)).toBe(0n);
    expect(refundAmount(pay2.campaign.positions[1]!, pay2.campaign)).toBe(0n);
    expect(campaignStage(pay2.campaign, M2_DEADLINE - 1)).toEqual({ kind: "completed" });
    expect(refundDueAt(pay2.campaign)).toBeNull();
  });
});

describe("Campaign datum CBOR codec", () => {
  it("round-trips exact CBOR with all Shelley address variants and >64-byte chunked strings", () => {
    const longBrief = "A".repeat(996) + "éé"; // 996 + 4 = 1,000 UTF-8 bytes
    const longEvidence = "https://example.org/deliverable/" + "x".repeat(96); // 128 bytes
    const campaign: Campaign = {
      terms: sampleTerms({
        title: "Epoch Reports: Café Edition",
        brief: longBrief,
        developer: DEV_ADDR, // base key + key stake
        sponsor: SPONSOR_ADDR, // enterprise key (no stake)
        feeTo: FEE_SCRIPT_BASE_SCRIPT_ADDR, // script payment + script stake
      }),
      positions: [
        { refundTo: ANA_ADDR, units: 25 }, // base key + key stake
        { refundTo: BRUNO_ADDR, units: 75 }, // base key + script stake
      ],
      evidence: [longEvidence],
    };

    const cbor = encodeCampaignDatum(campaign);
    const decoded = decodeCampaignDatum(cbor, 0);
    expect(decoded).toEqual(campaign);
    expect(encodeCampaignDatum(decoded)).toBe(cbor);
  });

  it("round-trips enterprise script and script+key feeTo addresses and mainnet networkId", () => {
    for (const feeTo of [FEE_SCRIPT_ENT_ADDR, FEE_SCRIPT_BASE_KEY_ADDR, FEE_KEY_ADDR]) {
      const c = sampleCampaign({ terms: sampleTerms({ feeTo }) });
      const cbor = encodeCampaignDatum(c);
      expect(decodeCampaignDatum(cbor, 0)).toEqual(c);
    }

    const mainnetDev = serializeAddressObj(pubKeyAddress(DEV_KEY, STAKE_KEY, false), 1);
    const mainnetSponsor = serializeAddressObj(pubKeyAddress(SPONSOR_KEY), 1);
    const mainnetFee = serializeAddressObj(scriptAddress(PAY_SCRIPT), 1);
    const mainnetCampaign = sampleCampaign({
      terms: sampleTerms({
        developer: mainnetDev,
        sponsor: mainnetSponsor,
        feeTo: mainnetFee,
      }),
    });
    const cbor = encodeCampaignDatum(mainnetCampaign);
    expect(decodeCampaignDatum(cbor, 1)).toEqual(mainnetCampaign);
  });

  it("rejects malformed datums at the trust boundary", () => {
    const validTermsFields = [
      utf8ToHex("Title"),
      utf8ToHex("Brief"),
      encodeAddressData(DEV_ADDR),
      encodeAddressData(SPONSOR_ADDR),
      5n * ADA,
      [APPROVER_1],
      1,
      10,
      1,
      FUNDING_DEADLINE,
      [mConStr0([3n * ADA, M1_DEADLINE])],
      200,
      encodeAddressData(FEE_KEY_ADDR),
    ];
    const mkCbor = (
      termsFields = validTermsFields,
      positions: unknown[] = [],
      evidence: string[] = [],
    ) =>
      serializeData(
        mConStr0([mConStr0(termsFields as never), positions as never, evidence]),
        "Mesh",
      );

    // Sanity check our helper produces a valid datum.
    expect(() => decodeCampaignDatum(mkCbor(), 0)).not.toThrow();

    // Non-hex / corrupt CBOR
    expect(() => decodeCampaignDatum("", 0)).toThrow(/Malformed datum/);
    expect(() => decodeCampaignDatum("not-hex", 0)).toThrow(/Malformed datum/);
    expect(() => decodeCampaignDatum("ff", 0)).toThrow(/Malformed datum/);

    // Wrong top-level constructor and wrong field count
    expect(() => decodeCampaignDatum(serializeData(mConStr1([1, 2, 3]), "Mesh"), 0)).toThrow(
      /constructor 0/,
    );
    expect(() => decodeCampaignDatum(serializeData(mConStr0([1, 2]), "Mesh"), 0)).toThrow(
      /3 fields/,
    );
    expect(() =>
      decodeCampaignDatum(serializeData(mConStr0([1, 2, 3, 4]), "Mesh"), 0),
    ).toThrow(/3 fields/);

    // Extra and missing fields in Terms
    expect(() => decodeCampaignDatum(mkCbor(validTermsFields.slice(0, 12)), 0)).toThrow(
      /13 fields/,
    );
    expect(() => decodeCampaignDatum(mkCbor([...validTermsFields, 0]), 0)).toThrow(
      /13 fields/,
    );

    // Non-safe integer in quorum / fundingDeadline
    const unsafeIntTerms = [...validTermsFields];
    unsafeIntTerms[6] = BigInt(Number.MAX_SAFE_INTEGER) + 1n;
    expect(() => decodeCampaignDatum(mkCbor(unsafeIntTerms), 0)).toThrow(/safe integer/);

    // Negative lovelace in reserve
    const negReserveTerms = [...validTermsFields];
    negReserveTerms[4] = -1n;
    expect(() => decodeCampaignDatum(mkCbor(negReserveTerms), 0)).toThrow(/lovelace/);

    // Non-28-byte approver hash
    const shortHashTerms = [...validTermsFields];
    shortHashTerms[5] = ["aa".repeat(27)];
    expect(() => decodeCampaignDatum(mkCbor(shortHashTerms), 0)).toThrow(/28-byte hash/);

    // Arbitrary non-UTF-8 bytes in title and evidence are accepted and round-tripped losslessly (spec/campaign.md)
    const badUtf8Terms = [...validTermsFields];
    badUtf8Terms[0] = "fffe";
    const nonUtf8TitleCbor = mkCbor(badUtf8Terms);
    expect(encodeCampaignDatum(decodeCampaignDatum(nonUtf8TitleCbor, 0))).toBe(nonUtf8TitleCbor);
    const nonUtf8EvidenceCbor = mkCbor(validTermsFields, [], ["c328"]);
    expect(encodeCampaignDatum(decodeCampaignDatum(nonUtf8EvidenceCbor, 0))).toBe(
      nonUtf8EvidenceCbor,
    );

    // Pointer stake credential in fee_to (StakeCredential::Pointer = Constr 1 [slot, tx, cert])
    const pointerPlutusAddr = mConStr0([
      mConStr0([DEV_KEY]),
      mConStr0([mConStr1([1, 2, 3])]),
    ]);
    const pointerFeeTerms = [...validTermsFields];
    pointerFeeTerms[12] = pointerPlutusAddr;
    expect(() => decodeCampaignDatum(mkCbor(pointerFeeTerms), 0)).toThrow(/Malformed datum/);

    // Script payment address in key-only field (developer)
    const scriptDevTerms = [...validTermsFields];
    scriptDevTerms[2] = encodeAddressData(FEE_SCRIPT_ENT_ADDR);
    expect(() => decodeCampaignDatum(mkCbor(scriptDevTerms), 0)).toThrow(/key address/);

    // Zero units in a position
    expect(() =>
      decodeCampaignDatum(
        mkCbor(validTermsFields, [mConStr0([encodeAddressData(ANA_ADDR), 0])]),
        0,
      ),
    ).toThrow(/positive integer/);
  });

  it("refuses pointer, reward, Byron, and invalid addresses when encoding", () => {
    for (const bad of [POINTER_ADDR, REWARD_ADDR, BYRON_ADDR, "not-an-address"]) {
      expect(() =>
        encodeCampaignDatum(sampleCampaign({ terms: sampleTerms({ feeTo: bad }) })),
      ).toThrow(/Invalid Shelley/);
    }
  });
});

describe("Stage boundaries, contributions, and payment split", () => {
  it("applies half-open deadline boundaries to the exact millisecond", () => {
    const funding = sampleCampaign();
    expect(campaignStage(funding, FUNDING_DEADLINE - 1)).toEqual({
      kind: "funding",
      deadline: FUNDING_DEADLINE,
      unitsLeft: 100,
    });
    expect(campaignStage(funding, FUNDING_DEADLINE)).toEqual({
      kind: "refundDue",
      reason: "fundingExpired",
      dueAt: FUNDING_DEADLINE,
    });
    expect(campaignStage(funding, FUNDING_DEADLINE + 1)).toEqual({
      kind: "refundDue",
      reason: "fundingExpired",
      dueAt: FUNDING_DEADLINE,
    });
    expect(refundDueAt(funding)).toBe(FUNDING_DEADLINE);

    // Fully funded before fundingDeadline transitions immediately to delivering milestone 0.
    const funded = applyContribution(funding, ANA_ADDR, 100);
    expect(campaignStage(funded, FUNDING_DEADLINE - 1)).toEqual({
      kind: "delivering",
      milestoneIndex: 0,
      milestone: funded.terms.milestones[0]!,
    });
    expect(campaignStage(funded, M1_DEADLINE - 1)).toEqual({
      kind: "delivering",
      milestoneIndex: 0,
      milestone: funded.terms.milestones[0]!,
    });
    expect(campaignStage(funded, M1_DEADLINE)).toEqual({
      kind: "refundDue",
      reason: "milestoneExpired",
      dueAt: M1_DEADLINE,
    });
    expect(refundDueAt(funded)).toBe(M1_DEADLINE);
    expect(nextMilestone(funded)).toEqual(funded.terms.milestones[0]);
  });

  it("enforces Rules 10-12 in contributionBounds and applyContribution", () => {
    const base = sampleCampaign({ terms: sampleTerms({ goal: 12, minimum: 5 }) });
    expect(contributionBounds(base, ANA_ADDR)).toEqual({
      min: 5,
      max: 12,
      existingPosition: false,
      existingUnits: 0,
    });

    // Reject below minimum when enough remains, and reject 0 / > left / script refundTo.
    expect(() => applyContribution(base, ANA_ADDR, 4)).toThrow();
    expect(() => applyContribution(base, ANA_ADDR, 0)).toThrow();
    expect(() => applyContribution(base, ANA_ADDR, 13)).toThrow();
    expect(() => applyContribution(base, FEE_SCRIPT_ENT_ADDR, 5)).toThrow(/key address/);

    // Ana buys 5, Bruno buys 5 -> 2 remain (< minimum 5), so only exact 2 is allowed.
    const c1 = applyContribution(base, ANA_ADDR, 5);
    const c2 = applyContribution(c1, BRUNO_ADDR, 5);
    expect(contributionBounds(c2, ANA_ADDR)).toEqual({
      min: 2,
      max: 2,
      existingPosition: true,
      existingUnits: 5,
    });
    expect(() => applyContribution(c2, ANA_ADDR, 1)).toThrow();
    const c3 = applyContribution(c2, ANA_ADDR, 2);
    // Adding to existing position preserves order (Ana first, Bruno second).
    expect(c3.positions).toEqual([
      { refundTo: ANA_ADDR, units: 7 },
      { refundTo: BRUNO_ADDR, units: 5 },
    ]);
    expect(contributionBounds(c3, ANA_ADDR)).toBeNull();
    expect(() => applyContribution(c3, BRUNO_ADDR, 1)).toThrow(/fully funded/);
  });

  it("handles the 2 ada protocol fee threshold and rounding down", () => {
    // 2% of 99,999,950 = 1,999,999 (< 2 ada) -> fee is 0.
    const belowThreshold = sampleCampaign({
      terms: sampleTerms({
        goal: 1,
        minimum: 1,
        fee: 200,
        milestones: [{ unitPrice: 99_999_950n, deadline: M1_DEADLINE }],
      }),
    });
    expect(paymentSplit(belowThreshold)).toEqual({
      total: 99_999_950n,
      fee: 0n,
      developer: 99_999_950n,
    });

    // 2% of 100,000,000 = 2,000,000 (exact 2 ada) -> fee is 2,000,000.
    const atThreshold = sampleCampaign({
      terms: sampleTerms({
        goal: 1,
        minimum: 1,
        fee: 200,
        milestones: [{ unitPrice: 100_000_000n, deadline: M1_DEADLINE }],
      }),
    });
    expect(paymentSplit(atThreshold)).toEqual({
      total: 100_000_000n,
      fee: 2_000_000n,
      developer: 98_000_000n,
    });

    // 5% cap (500 bps) with odd lovelace rounds down.
    const maxFee = sampleCampaign({
      terms: sampleTerms({
        goal: 1,
        minimum: 1,
        fee: 500,
        milestones: [{ unitPrice: 40_000_019n, deadline: M1_DEADLINE }],
      }),
    });
    // floor(40_000_019 * 500 / 10_000) = 2_000_000n
    expect(paymentSplit(maxFee)).toEqual({
      total: 40_000_019n,
      fee: 2_000_000n,
      developer: 38_000_019n,
    });

    // 0% fee
    const zeroFee = sampleCampaign({ terms: sampleTerms({ fee: 0 }) });
    expect(paymentSplit(zeroFee)).toEqual({
      total: 300n * ADA,
      fee: 0n,
      developer: 300n * ADA,
    });
  });

  it("enforces Rules 14 and 17 in applyPayment", () => {
    const unfunded = sampleCampaign();
    expect(() => applyPayment(unfunded, "ok")).toThrow(/not fully funded/);

    const funded = applyContribution(unfunded, ANA_ADDR, 100);
    expect(() => applyPayment(funded, "")).toThrow(/1 and 128/);
    expect(() => applyPayment(funded, "x".repeat(129))).toThrow(/1 and 128/);

    const p1 = applyPayment(funded, "x".repeat(128));
    expect(() => applyPayment(p1.campaign, "x".repeat(128))).toThrow(/already been recorded/);
    const p2 = applyPayment(p1.campaign, "y");
    expect(p2.closed).toBe(true);
    expect(() => applyPayment(p2.campaign, "z")).toThrow(/already been paid/);
  });
});

describe("validateTerms (Rules 4 and 5)", () => {
  it("accepts valid terms and reports zero errors", () => {
    expect(validateTerms(sampleTerms(), DEFAULT_RULES, TX_RANGE)).toEqual([]);
  });

  it("accepts a script payment address for feeTo when it matches Settings", () => {
    const rules: Rules = { ...DEFAULT_RULES, feeTo: FEE_SCRIPT_ENT_ADDR };
    const terms = sampleTerms({ feeTo: FEE_SCRIPT_ENT_ADDR });
    expect(validateTerms(terms, rules, TX_RANGE)).toEqual([]);
  });

  it("rejects creation when Settings is closed", () => {
    const errors = validateTerms(
      sampleTerms(),
      { ...DEFAULT_RULES, open: false },
      TX_RANGE,
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/closed/i);
  });

  it("enforces UTF-8 byte bounds on title (1..64) and brief (1..1000)", () => {
    expect(validateTerms(sampleTerms({ title: "" }), DEFAULT_RULES, TX_RANGE)).toHaveLength(1);
    expect(
      validateTerms(sampleTerms({ title: "a".repeat(64) }), DEFAULT_RULES, TX_RANGE),
    ).toEqual([]);
    // 32 two-byte characters = 64 bytes (valid); 33 = 66 bytes (invalid).
    expect(
      validateTerms(sampleTerms({ title: "é".repeat(32) }), DEFAULT_RULES, TX_RANGE),
    ).toEqual([]);
    expect(
      validateTerms(sampleTerms({ title: "é".repeat(33) }), DEFAULT_RULES, TX_RANGE),
    ).toHaveLength(1);

    expect(validateTerms(sampleTerms({ brief: "" }), DEFAULT_RULES, TX_RANGE)).toHaveLength(1);
    expect(
      validateTerms(sampleTerms({ brief: "b".repeat(1_000) }), DEFAULT_RULES, TX_RANGE),
    ).toEqual([]);
    expect(
      validateTerms(sampleTerms({ brief: "b".repeat(1_001) }), DEFAULT_RULES, TX_RANGE),
    ).toHaveLength(1);
  });

  it("rejects non-key addresses for developer and sponsor", () => {
    for (const bad of [FEE_SCRIPT_ENT_ADDR, POINTER_ADDR, REWARD_ADDR, BYRON_ADDR, "bad"]) {
      expect(
        validateTerms(sampleTerms({ developer: bad }), DEFAULT_RULES, TX_RANGE).length,
      ).toBeGreaterThan(0);
      expect(
        validateTerms(sampleTerms({ sponsor: bad }), DEFAULT_RULES, TX_RANGE).length,
      ).toBeGreaterThan(0);
    }
  });

  it("enforces approvers count (1..5), distinctness, 28-byte hashes, and developer exclusion", () => {
    expect(
      validateTerms(sampleTerms({ approvers: [], quorum: 1 }), DEFAULT_RULES, TX_RANGE).length,
    ).toBeGreaterThan(0);
    expect(
      validateTerms(
        sampleTerms({
          approvers: [APPROVER_1, APPROVER_2, APPROVER_3, APPROVER_4, APPROVER_5],
          quorum: 5,
        }),
        DEFAULT_RULES,
        TX_RANGE,
      ),
    ).toEqual([]);
    expect(
      validateTerms(
        sampleTerms({
          approvers: [
            APPROVER_1,
            APPROVER_2,
            APPROVER_3,
            APPROVER_4,
            APPROVER_5,
            APPROVER_6,
          ],
          quorum: 2,
        }),
        DEFAULT_RULES,
        TX_RANGE,
      ),
    ).toHaveLength(1);
    // Duplicate approvers (case-insensitive)
    expect(
      validateTerms(
        sampleTerms({ approvers: [APPROVER_1, APPROVER_1.toUpperCase()], quorum: 2 }),
        DEFAULT_RULES,
        TX_RANGE,
      ),
    ).toHaveLength(1);
    // Developer payment key among approvers
    expect(
      validateTerms(
        sampleTerms({ approvers: [DEV_KEY, APPROVER_1], quorum: 2 }),
        DEFAULT_RULES,
        TX_RANGE,
      ),
    ).toHaveLength(1);
    // Malformed hash length
    expect(
      validateTerms(
        sampleTerms({ approvers: ["aa".repeat(27), APPROVER_1], quorum: 2 }),
        DEFAULT_RULES,
        TX_RANGE,
      ),
    ).toHaveLength(1);
  });

  it("enforces quorum, minimum, goal, and contributor cap (min of maxContributors and 50)", () => {
    expect(
      validateTerms(sampleTerms({ quorum: 1 }), DEFAULT_RULES, TX_RANGE),
    ).toHaveLength(1); // below minQuorum 2
    expect(
      validateTerms(sampleTerms({ quorum: 4 }), DEFAULT_RULES, TX_RANGE),
    ).toHaveLength(1); // above 3 approvers
    expect(
      validateTerms(
        sampleTerms({ quorum: 0 }),
        { ...DEFAULT_RULES, minQuorum: 0 },
        TX_RANGE,
      ),
    ).toHaveLength(1); // below 1

    expect(
      validateTerms(sampleTerms({ minimum: 0 }), DEFAULT_RULES, TX_RANGE),
    ).toHaveLength(1);
    expect(
      validateTerms(sampleTerms({ minimum: 101, goal: 100 }), DEFAULT_RULES, TX_RANGE),
    ).toHaveLength(1);

    // Settings maxContributors = 20 -> goal <= minimum * 20
    const rules20: Rules = { ...DEFAULT_RULES, maxContributors: 20 };
    expect(
      validateTerms(sampleTerms({ minimum: 5, goal: 100 }), rules20, TX_RANGE),
    ).toEqual([]);
    expect(
      validateTerms(sampleTerms({ minimum: 5, goal: 101 }), rules20, TX_RANGE),
    ).toHaveLength(1);

    // Settings maxContributors = 100 -> validator hard cap is 50!
    const rules100: Rules = { ...DEFAULT_RULES, maxContributors: 100 };
    expect(
      validateTerms(sampleTerms({ minimum: 2, goal: 100 }), rules100, TX_RANGE),
    ).toEqual([]);
    expect(
      validateTerms(sampleTerms({ minimum: 2, goal: 101 }), rules100, TX_RANGE),
    ).toHaveLength(1);
  });

  it("enforces milestone count (1..4) and minimum unitPrice (2 ada)", () => {
    expect(
      validateTerms(sampleTerms({ milestones: [] }), DEFAULT_RULES, TX_RANGE),
    ).toHaveLength(1);
    const fourMilestones = [
      { unitPrice: 2n * ADA, deadline: FUNDING_DEADLINE + DAY_MS },
      { unitPrice: 2n * ADA, deadline: FUNDING_DEADLINE + 2 * DAY_MS },
      { unitPrice: 2n * ADA, deadline: FUNDING_DEADLINE + 3 * DAY_MS },
      { unitPrice: 2n * ADA, deadline: FUNDING_DEADLINE + 4 * DAY_MS },
    ];
    expect(
      validateTerms(sampleTerms({ milestones: fourMilestones }), DEFAULT_RULES, TX_RANGE),
    ).toEqual([]);
    expect(
      validateTerms(
        sampleTerms({
          milestones: [
            ...fourMilestones,
            { unitPrice: 2n * ADA, deadline: FUNDING_DEADLINE + 5 * DAY_MS },
          ],
        }),
        DEFAULT_RULES,
        TX_RANGE,
      ),
    ).toHaveLength(1);
    // 1_999_999 lovelace fails; 2_000_000 passes
    expect(
      validateTerms(
        sampleTerms({
          milestones: [{ unitPrice: 1_999_999n, deadline: M1_DEADLINE }],
        }),
        DEFAULT_RULES,
        TX_RANGE,
      ),
    ).toHaveLength(1);
    expect(
      validateTerms(sampleTerms({ reserve: 0n }), DEFAULT_RULES, TX_RANGE),
    ).toHaveLength(1);
    expect(
      validateTerms(sampleTerms({ reserve: -1n }), DEFAULT_RULES, TX_RANGE),
    ).toHaveLength(1);
  });

  it("enforces strictly increasing deadlines and 365-day span counted from txRange.start", () => {
    // Boundary: fundingDeadline === txRange.end fails; +1 ms passes
    expect(
      validateTerms(
        sampleTerms({ fundingDeadline: TX_END }),
        DEFAULT_RULES,
        TX_RANGE,
      ),
    ).toHaveLength(1);
    expect(
      validateTerms(
        sampleTerms({ fundingDeadline: TX_END + 1 }),
        DEFAULT_RULES,
        TX_RANGE,
      ),
    ).toEqual([]);

    // Boundary: milestone 1 === fundingDeadline fails; milestone 2 === milestone 1 fails
    expect(
      validateTerms(
        sampleTerms({
          milestones: [
            { unitPrice: 3n * ADA, deadline: FUNDING_DEADLINE },
            { unitPrice: 7n * ADA, deadline: M2_DEADLINE },
          ],
        }),
        DEFAULT_RULES,
        TX_RANGE,
      ),
    ).toHaveLength(1);
    expect(
      validateTerms(
        sampleTerms({
          milestones: [
            { unitPrice: 3n * ADA, deadline: M1_DEADLINE },
            { unitPrice: 7n * ADA, deadline: M1_DEADLINE },
          ],
        }),
        DEFAULT_RULES,
        TX_RANGE,
      ),
    ).toHaveLength(1);

    // 365-day limit from txRange.start: exact 365 days passes, +1 ms fails
    const maxDeadline = TX_START + MAX_CAMPAIGN_SPAN_MS;
    expect(
      validateTerms(
        sampleTerms({
          milestones: [
            { unitPrice: 3n * ADA, deadline: M1_DEADLINE },
            { unitPrice: 7n * ADA, deadline: maxDeadline },
          ],
        }),
        DEFAULT_RULES,
        TX_RANGE,
      ),
    ).toEqual([]);
    expect(
      validateTerms(
        sampleTerms({
          milestones: [
            { unitPrice: 3n * ADA, deadline: M1_DEADLINE },
            { unitPrice: 7n * ADA, deadline: maxDeadline + 1 },
          ],
        }),
        DEFAULT_RULES,
        TX_RANGE,
      ),
    ).toHaveLength(1);

    // Non-finite or inverted txRange
    expect(
      validateTerms(sampleTerms(), DEFAULT_RULES, { start: TX_END, end: TX_START }).length,
    ).toBeGreaterThan(0);
    expect(
      validateTerms(sampleTerms(), DEFAULT_RULES, { start: Number.NaN, end: TX_END }).length,
    ).toBeGreaterThan(0);
  });

  it("enforces fee range (0..500) and exact match with Settings fee and feeTo", () => {
    expect(
      validateTerms(
        sampleTerms({ fee: 500 }),
        { ...DEFAULT_RULES, fee: 500 },
        TX_RANGE,
      ),
    ).toEqual([]);
    expect(
      validateTerms(
        sampleTerms({ fee: 501 }),
        { ...DEFAULT_RULES, fee: 501 },
        TX_RANGE,
      ),
    ).toHaveLength(1);
    expect(
      validateTerms(
        sampleTerms({ fee: -1 }),
        { ...DEFAULT_RULES, fee: -1 },
        TX_RANGE,
      ),
    ).toHaveLength(1);
    expect(
      validateTerms(sampleTerms({ fee: 100 }), DEFAULT_RULES, TX_RANGE),
    ).toHaveLength(1);
    expect(
      validateTerms(sampleTerms({ feeTo: SPONSOR_ADDR }), DEFAULT_RULES, TX_RANGE),
    ).toHaveLength(1);
    expect(
      validateTerms(
        sampleTerms({ feeTo: POINTER_ADDR }),
        { ...DEFAULT_RULES, feeTo: POINTER_ADDR },
        TX_RANGE,
      ),
    ).toHaveLength(1);
  });
});
