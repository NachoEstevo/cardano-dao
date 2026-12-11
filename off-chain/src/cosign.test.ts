import {
  collateral,
  core,
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
  guard,
  mConStr0,
  mConStr1,
  mConStr2,
  mint,
  output,
  pubKeyAddress,
  resolveScriptHash,
  scriptAddress,
  serializeAddressObj,
  spend,
  TxBuilder,
  type UTxO,
  validity,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import {
  applyPayment,
  type Campaign,
  campaignBalance,
  encodeCampaignDatum,
  type Terms,
} from "./campaign.js";
import {
  combineCosignTransactions,
  decodeCosignEnvelope,
  decodeCosignFragment,
  encodeCosignEnvelope,
  encodeCosignFragment,
  inspectCosignTx,
  MAX_COSIGN_FRAGMENT_CHARS,
  MAX_COSIGN_TX_BYTES,
  mergeCosignWitness,
} from "./cosign.js";
import { utf8ToHex } from "./datum.js";

const ADA = 1_000_000n;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// Minimal valid Plutus V3 double-CBOR script (used offline with evaluator: null).
const DUMMY_V3_SCRIPT = "49480100002221200101";
const POLICY_ID = resolveScriptHash(DUMMY_V3_SCRIPT, "V3");
const TOKEN_NAME = "ab".repeat(32);
const CAMPAIGN_UNIT = `${POLICY_ID}${TOKEN_NAME}`;
const CAMPAIGN_ADDR = serializeAddressObj(scriptAddress(POLICY_ID), 0);

const FOREIGN_POLICY = "ef".repeat(28);
const FOREIGN_UNIT = `${FOREIGN_POLICY}cafe`;

const hashOf = (byte: string) => byte.repeat(28);
const DEV_KEY = hashOf("11");
const SPONSOR_KEY = hashOf("22");
const ANA_KEY = hashOf("33");
const BRUNO_KEY = hashOf("44");
const FEE_KEY = hashOf("55");
const STAKE_KEY = hashOf("66");
const ATTACKER_KEY = hashOf("99");
const ATTACKER_STAKE = hashOf("88");

const DEV_ADDR = serializeAddressObj(pubKeyAddress(DEV_KEY, STAKE_KEY, false), 0);
const DEV_WRONG_STAKE_ADDR = serializeAddressObj(
  pubKeyAddress(DEV_KEY, ATTACKER_STAKE, false),
  0,
);
const ATTACKER_ADDR = serializeAddressObj(pubKeyAddress(ATTACKER_KEY, STAKE_KEY, false), 0);
const SPONSOR_ADDR = serializeAddressObj(pubKeyAddress(SPONSOR_KEY), 0);
const ANA_ADDR = serializeAddressObj(pubKeyAddress(ANA_KEY, STAKE_KEY, false), 0);
const BRUNO_ADDR = serializeAddressObj(pubKeyAddress(BRUNO_KEY, STAKE_KEY, false), 0);
const FEE_ADDR = serializeAddressObj(pubKeyAddress(FEE_KEY, STAKE_KEY, false), 0);

// Preprod slot-aligned timestamps (zeroTime = 1655769600000, slotLength = 1000ms).
const NOW = 1_750_000_000_000;
const FUNDING_DEADLINE = NOW - 5 * DAY_MS;
const M1_DEADLINE = NOW + 10 * DAY_MS;
const M2_DEADLINE = NOW + 30 * DAY_MS;
const TX_VALID_FROM = NOW - 60_000;
const TX_VALID_UNTIL = NOW + 6 * HOUR_MS;

const BUDGET = { mem: 600_000, steps: 200_000_000 };

type TestSigner = {
  priv: core.Ed25519PrivateKey;
  pubHex: core.Ed25519PublicKeyHex;
  keyHash: string;
  address: string;
};

let approver1: TestSigner;
let approver2: TestSigner;
let approver3: TestSigner;
let outsider: TestSigner;

function makeSigner(seedByte: number): TestSigner {
  const seed = new Uint8Array(32).fill(seedByte);
  const priv = core.Ed25519PrivateKey.fromNormalBytes(seed);
  const pub = priv.toPublic();
  const keyHash = pub.hash().hex().toLowerCase();
  const address = serializeAddressObj(pubKeyAddress(keyHash), 0);
  return { priv, pubHex: pub.hex(), keyHash, address };
}

function makeTxBuilder(): TxBuilder {
  return new TxBuilder({
    network: "preprod",
    evaluator: null,
    params: DEFAULT_PROTOCOL_PARAMETERS,
    costModels: [
      DEFAULT_V1_COST_MODEL_LIST,
      DEFAULT_V2_COST_MODEL_LIST,
      DEFAULT_V3_COST_MODEL_LIST,
    ],
  });
}

function anaBrunoTerms(): Terms {
  return {
    title: "Epoch Reports",
    brief: "Deliver CSV export and final epoch report.",
    developer: DEV_ADDR,
    sponsor: SPONSOR_ADDR,
    reserve: 5n * ADA,
    approvers: [approver1.keyHash, approver2.keyHash, approver3.keyHash],
    quorum: 2,
    goal: 100,
    minimum: 5,
    fundingDeadline: FUNDING_DEADLINE,
    milestones: [
      { unitPrice: 3n * ADA, deadline: M1_DEADLINE },
      { unitPrice: 7n * ADA, deadline: M2_DEADLINE },
    ],
    fee: 200, // 2%
    feeTo: FEE_ADDR,
  };
}

function fullyFundedCampaign(terms = anaBrunoTerms()): Campaign {
  return {
    terms,
    positions: [
      { refundTo: ANA_ADDR, units: 25 },
      { refundTo: BRUNO_ADDR, units: 75 },
    ],
    evidence: [],
  };
}

function makeCampaignUtxo(
  campaign: Campaign,
  txHash = "11".repeat(32),
  outputIndex = 0,
): UTxO {
  return {
    input: { txHash, outputIndex },
    output: {
      address: CAMPAIGN_ADDR,
      amount: [
        { unit: "lovelace", quantity: campaignBalance(campaign).toString() },
        { unit: CAMPAIGN_UNIT, quantity: "1" },
      ],
      plutusData: encodeCampaignDatum(campaign),
    },
  };
}

function makeKeyUtxo(
  address: string,
  lovelace: bigint,
  txHash: string,
  outputIndex = 0,
  extraAssets: { unit: string; quantity: string }[] = [],
): UTxO {
  return {
    input: { txHash, outputIndex },
    output: {
      address,
      amount: [{ unit: "lovelace", quantity: lovelace.toString() }, ...extraAssets],
    },
  };
}

/** Produce a CIP-30 witness set CBOR (Conway tag 258 or plain array). */
function signWitnessSet(txCbor: string, signer: TestSigner, tagged258 = true): string {
  const txHash = core.Transaction.fromCbor(core.TxCBOR(txCbor)).getId();
  const sig = signer.priv.sign(core.HexBlob(txHash));
  const vkeyHex = signer.pubHex;
  const sigHex = sig.hex();
  // Map { 0: [#6.258]([ [vkey(32B), sig(64B)] ]) }
  const tuple = `825820${vkeyHex}5840${sigHex}`;
  return tagged258 ? `a100d9010281${tuple}` : `a10081${tuple}`;
}

/** Flip top-level CBOR is_valid byte (item index 2) from true (0xf5) to false (0xf4). */
function flipIsValidToFalse(txCbor: string): string {
  const items = core.readTransactionItems(txCbor);
  expect(items.top.items[2]?.length).toBe(1);
  expect(items.top.items[2]![0]).toBe(0xf5);
  const parts = [
    items.top.header,
    items.top.items[0]!,
    items.top.items[1]!,
    new Uint8Array([0xf4]),
    ...items.top.items.slice(3),
    items.top.trailer,
  ];
  let hex = "";
  for (const part of parts) {
    for (const b of part) hex += b.toString(16).padStart(2, "0");
  }
  return hex;
}

function rawBodyHex(txCbor: string): string {
  const body = core.readTransactionItems(txCbor).top.items[0]!;
  let hex = "";
  for (const b of body) hex += b.toString(16).padStart(2, "0");
  return hex;
}

async function buildPayMilestone1Tx(overrides: {
  campaign?: Campaign;
  campaignUtxo?: UTxO;
  payer?: TestSigner;
  feeUtxos?: UTxO[];
  collateralUtxo?: UTxO;
  evidence?: string;
  redeemer?: unknown;
  devAddress?: string;
  devLovelace?: bigint;
  devExtraAssets?: Record<string, bigint>;
  devInlineDatum?: string;
  feeLovelace?: bigint;
  omitFeeOutput?: boolean;
  nextCampaignDatum?: Campaign;
  extraMint?: boolean;
  requiredSigners?: string[];
  validFrom?: number;
  validUntil?: number;
} = {}) {
  const campaign = overrides.campaign ?? fullyFundedCampaign();
  const campaignUtxo = overrides.campaignUtxo ?? makeCampaignUtxo(campaign);
  const payer = overrides.payer ?? approver1;
  const feeUtxo =
    overrides.feeUtxos?.[0] ?? makeKeyUtxo(payer.address, 50n * ADA, "22".repeat(32), 0);
  const colUtxo =
    overrides.collateralUtxo ?? makeKeyUtxo(payer.address, 5n * ADA, "33".repeat(32), 0);
  const payerUtxos = overrides.feeUtxos ?? [feeUtxo];

  const evidence = overrides.evidence ?? "ipfs://QmMilestone1Delivery";
  const transition = applyPayment(campaign, evidence);
  const remaining = campaignBalance(campaign) - transition.split.total;

  const devValue: Record<string, bigint> = {
    lovelace: overrides.devLovelace ?? transition.split.developer,
    ...(overrides.devExtraAssets ?? {}),
  };

  const parts = [
    spend.plutus({
      utxo: campaignUtxo,
      script: { code: DUMMY_V3_SCRIPT, version: "V3" },
      redeemer: {
        data: (overrides.redeemer ?? mConStr1([utf8ToHex(evidence)])) as ReturnType<typeof mConStr1>,
        exUnits: BUDGET,
      },
    }),
    ...(overrides.extraMint
      ? [
          mint.plutus({
            policyId: POLICY_ID,
            assets: { [TOKEN_NAME]: -1n },
            script: { code: DUMMY_V3_SCRIPT, version: "V3" },
            redeemer: { data: mConStr1([]), exUnits: BUDGET },
          }),
        ]
      : []),
    // Output 0: continuing campaign
    output({
      address: CAMPAIGN_ADDR,
      value: overrides.extraMint
        ? { lovelace: remaining }
        : { lovelace: remaining, [CAMPAIGN_UNIT]: 1n },
      datum: {
        type: "inline",
        data: {
          type: "CBOR",
          content: encodeCampaignDatum(overrides.nextCampaignDatum ?? transition.campaign),
        },
      },
    }),
    // Output 1: developer payout
    output({
      address: overrides.devAddress ?? campaign.terms.developer,
      value: devValue,
      ...(overrides.devInlineDatum
        ? { datum: { type: "inline" as const, data: { type: "CBOR" as const, content: overrides.devInlineDatum } } }
        : {}),
    }),
    // Output 2: protocol fee payout (if > 0 and not intentionally omitted)
    ...(!overrides.omitFeeOutput && (overrides.feeLovelace ?? transition.split.fee) > 0n
      ? [
          output({
            address: campaign.terms.feeTo,
            value: { lovelace: overrides.feeLovelace ?? transition.split.fee },
          }),
        ]
      : []),
    ...(overrides.requiredSigners ?? [approver1.keyHash, approver2.keyHash]).map((keyHash) =>
      guard.pubKey({ keyHash }),
    ),
    validity({
      from: overrides.validFrom ?? TX_VALID_FROM,
      until: overrides.validUntil ?? TX_VALID_UNTIL,
    }),
    collateral({ utxo: colUtxo }),
  ];

  const builder = makeTxBuilder();
  const built = await builder.build(parts, {
    payer: { changeAddress: payer.address, utxos: payerUtxos },
  });

  return {
    built,
    campaign,
    campaignUtxo,
    knownUtxos: [...payerUtxos, colUtxo],
  };
}

beforeAll(async () => {
  await core.Crypto.ready();
  approver1 = makeSigner(1);
  approver2 = makeSigner(2);
  approver3 = makeSigner(3);
  outsider = makeSigner(4);
});

describe("Cosign exchange payload codec", () => {
  it("round-trips minimal JSON envelopes and normalizes hex case", () => {
    const encoded = encodeCosignEnvelope({
      v: 1,
      network: "preprod",
      cbor: "84A40080018002000300A0F5F6",
    });
    expect(JSON.parse(encoded)).toEqual({
      v: 1,
      network: "preprod",
      cbor: "84a40080018002000300a0f5f6",
    });
    expect(decodeCosignEnvelope(encoded)).toEqual({
      v: 1,
      network: "preprod",
      cbor: "84a40080018002000300a0f5f6",
    });
    expect(
      decodeCosignEnvelope(
        encodeCosignEnvelope({ v: 1, network: "mainnet", cbor: "a0" }),
      ).network,
    ).toBe("mainnet");
    expect(
      decodeCosignEnvelope(
        encodeCosignEnvelope({ v: 1, network: "devnet", cbor: "a0" }),
      ).network,
    ).toBe("devnet");
  });

  it("rejects malformed envelopes, unknown keys, wrong versions, bad networks, and oversized payloads", () => {
    expect(() => decodeCosignEnvelope("")).toThrow();
    expect(() => decodeCosignEnvelope("not json")).toThrow();
    expect(() => decodeCosignEnvelope("[]")).toThrow();
    expect(() =>
      decodeCosignEnvelope(JSON.stringify({ v: 2, network: "preprod", cbor: "a0" })),
    ).toThrow(/version/i);
    expect(() =>
      decodeCosignEnvelope(JSON.stringify({ v: 1, network: "preview", cbor: "a0" })),
    ).toThrow(/network/i);
    // Reject extra untrusted summary fields
    expect(() =>
      decodeCosignEnvelope(
        JSON.stringify({ v: 1, network: "preprod", cbor: "a0", summary: "Pay 10 ADA" }),
      ),
    ).toThrow(/exact keys/i);
    expect(() =>
      decodeCosignEnvelope(JSON.stringify({ v: 1, network: "preprod", cbor: "abc" })),
    ).toThrow(/hex/i);
    expect(() =>
      decodeCosignEnvelope(JSON.stringify({ v: 1, network: "preprod", cbor: "zzzz" })),
    ).toThrow(/hex/i);

    const tooLargeCbor = "aa".repeat(MAX_COSIGN_TX_BYTES + 1);
    expect(() =>
      encodeCosignEnvelope({ v: 1, network: "preprod", cbor: tooLargeCbor }),
    ).toThrow(/exceeds maximum/i);
    expect(() =>
      decodeCosignEnvelope(
        JSON.stringify({ v: 1, network: "preprod", cbor: tooLargeCbor }),
      ),
    ).toThrow(/exceeds maximum/i);
  });

  it("round-trips #cosign=<base64url> fragments across byte lengths without Buffer", () => {
    for (const hex of ["ab", "abcd", "abcdef", "00ff807f0102030405", "deadbeef".repeat(120)]) {
      const fragment = encodeCosignFragment(hex);
      expect(fragment.startsWith("#cosign=")).toBe(true);
      expect(fragment.slice("#cosign=".length)).not.toMatch(/[+/=]/);
      expect(decodeCosignFragment(fragment)).toBe(hex);
      expect(decodeCosignFragment(fragment.slice(1))).toBe(hex);
    }
  });

  it("rejects malformed and oversized URL fragments", () => {
    expect(() => decodeCosignFragment("")).toThrow();
    expect(() => decodeCosignFragment("#tx=abcd")).toThrow(/#cosign=/i);
    expect(() => decodeCosignFragment("#cosign=")).toThrow();
    expect(() => decodeCosignFragment("#cosign=abc+def")).toThrow(/unexpected character/i);
    expect(() => decodeCosignFragment("#cosign=abc=")).toThrow(/unexpected character/i);
    // Non-canonical trailing bits for 2-char base64url (low 4 bits must be 0)
    expect(() => decodeCosignFragment("#cosign=AB")).toThrow(/trailing bits/i);

    const oversizedHex = "ab".repeat(MAX_COSIGN_FRAGMENT_CHARS);
    expect(() => encodeCosignFragment(oversizedHex)).toThrow(/exceeding limit/i);
    expect(() => decodeCosignFragment(`#cosign=${"A".repeat(MAX_COSIGN_FRAGMENT_CHARS)}`)).toThrow(
      /exceeds limit/i,
    );
  });
});

describe("Valid multi-approver transactions and witness merging", () => {
  it("verifies 2-of-3 non-final Pay (Ana & Bruno M1: 294 + 6 ADA) from 0 to 1 to 2 signatures and merges sequentially and in parallel", async () => {
    const { built, campaignUtxo, knownUtxos } = await buildPayMilestone1Tx();
    const baseCbor = built.tx;
    const origBody = rawBodyHex(baseCbor);
    const origHash = built.txHash;

    // 0 signatures: valid structure, quorum not met yet
    const r0 = await inspectCosignTx({
      cbor: baseCbor,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
      approverKeyHash: approver2.keyHash,
    });
    expect(r0.issues).toEqual([]);
    expect(r0.ok).toBe(true);
    expect(r0.action).toBe("pay");
    expect(r0.txHash).toBe(origHash);
    expect(r0.closesCampaign).toBe(false);
    expect(r0.milestoneIndex).toBe(0);
    expect(r0.evidence).toBe("ipfs://QmMilestone1Delivery");
    expect(r0.payouts.developer).toEqual({ address: DEV_ADDR, lovelace: 294n * ADA });
    expect(r0.payouts.protocolFee).toEqual({ address: FEE_ADDR, lovelace: 6n * ADA });
    expect(r0.payouts.sponsorReserve).toBeNull();
    expect(r0.payouts.refunds).toEqual([]);
    expect(r0.requiredApprovers).toEqual([approver1.keyHash, approver2.keyHash]);
    expect(r0.signedApprovers).toEqual([]);
    expect(r0.missingApprovers).toEqual([approver1.keyHash, approver2.keyHash]);
    expect(r0.quorumMet).toBe(false);
    expect(r0.spendsApproverInputs).toBe(false);
    expect(r0.validFrom).toBe(TX_VALID_FROM);
    expect(r0.validUntil).toBe(TX_VALID_UNTIL);

    // 1 signature (Approver 1 with Conway tag 258 witness set)
    const ws1 = signWitnessSet(baseCbor, approver1, true);
    const signed1 = await mergeCosignWitness(baseCbor, ws1, { knownUtxos });
    expect(rawBodyHex(signed1)).toBe(origBody);
    expect(core.Transaction.fromCbor(core.TxCBOR(signed1)).getId()).toBe(origHash);
    expect(core.Transaction.fromCbor(core.TxCBOR(signed1)).isValid()).toBe(true);

    // Round-trip through URL fragment and JSON envelope
    const viaFragment = decodeCosignFragment(encodeCosignFragment(signed1));
    const viaEnvelope = decodeCosignEnvelope(
      encodeCosignEnvelope({ v: 1, network: "preprod", cbor: viaFragment }),
    ).cbor;
    expect(viaEnvelope).toBe(signed1);

    const r1 = await inspectCosignTx({
      cbor: viaEnvelope,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
      approverKeyHash: approver2.keyHash,
    });
    expect(r1.ok).toBe(true);
    expect(r1.signedApprovers).toEqual([approver1.keyHash]);
    expect(r1.missingApprovers).toEqual([approver2.keyHash]);
    expect(r1.quorumMet).toBe(false);

    // 2 signatures (Approver 2 with untagged witness set)
    const ws2 = signWitnessSet(baseCbor, approver2, false);
    const seq12 = await mergeCosignWitness(signed1, ws2, { knownUtxos });
    expect(rawBodyHex(seq12)).toBe(origBody);
    expect(core.Transaction.fromCbor(core.TxCBOR(seq12)).getId()).toBe(origHash);

    const r2 = await inspectCosignTx({
      cbor: seq12,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
      approverKeyHash: approver2.keyHash,
    });
    expect(r2.ok).toBe(true);
    expect(r2.signedApprovers).toEqual([approver1.keyHash, approver2.keyHash]);
    expect(r2.missingApprovers).toEqual([]);
    expect(r2.quorumMet).toBe(true);

    // Reverse sequential order and parallel combineCosignTransactions yield identical CBOR
    const signed2Only = await mergeCosignWitness(baseCbor, ws2, { knownUtxos });
    const seq21 = await mergeCosignWitness(signed2Only, ws1, { knownUtxos });
    const parallel12 = await combineCosignTransactions([signed1, signed2Only], { knownUtxos });
    const parallel21 = await combineCosignTransactions([signed2Only, signed1], { knownUtxos });
    expect(seq21).toBe(seq12);
    expect(parallel12).toBe(seq12);
    expect(parallel21).toBe(seq12);

    // Deduplication: merging an already-present witness is idempotent
    const dedup = await mergeCosignWitness(seq12, ws1, { knownUtxos });
    expect(dedup).toBe(seq12);
  });

  it("verifies final Pay (Ana & Bruno M2: 686 + 14 ADA, token burned, 5 ADA reserve to sponsor)", async () => {
    const afterM1 = applyPayment(fullyFundedCampaign(), "ipfs://QmMilestone1Delivery").campaign;
    const campaignUtxo = makeCampaignUtxo(afterM1, "44".repeat(32), 0);
    const feeUtxo = makeKeyUtxo(approver1.address, 50n * ADA, "45".repeat(32), 0);
    const colUtxo = makeKeyUtxo(approver1.address, 5n * ADA, "46".repeat(32), 0);
    const evidence2 = "ipfs://QmMilestone2Final";
    const transition = applyPayment(afterM1, evidence2);
    expect(transition.closed).toBe(true);

    const builder = makeTxBuilder();
    const built = await builder.build(
      [
        spend.plutus({
          utxo: campaignUtxo,
          script: { code: DUMMY_V3_SCRIPT, version: "V3" },
          redeemer: { data: mConStr1([utf8ToHex(evidence2)]), exUnits: BUDGET },
        }),
        mint.plutus({
          policyId: POLICY_ID,
          assets: { [TOKEN_NAME]: -1n },
          script: { code: DUMMY_V3_SCRIPT, version: "V3" },
          redeemer: { data: mConStr1([]), exUnits: BUDGET },
        }),
        output({ address: SPONSOR_ADDR, value: { lovelace: afterM1.terms.reserve } }),
        output({ address: DEV_ADDR, value: { lovelace: transition.split.developer } }),
        output({ address: FEE_ADDR, value: { lovelace: transition.split.fee } }),
        guard.pubKey({ keyHash: approver1.keyHash }),
        guard.pubKey({ keyHash: approver2.keyHash }),
        validity({ from: TX_VALID_FROM, until: TX_VALID_UNTIL }),
        collateral({ utxo: colUtxo }),
      ],
      { payer: { changeAddress: approver1.address, utxos: [feeUtxo] } },
    );

    const knownUtxos = [feeUtxo, colUtxo];
    const signed = await combineCosignTransactions(
      [
        await mergeCosignWitness(built.tx, signWitnessSet(built.tx, approver1), { knownUtxos }),
        await mergeCosignWitness(built.tx, signWitnessSet(built.tx, approver2), { knownUtxos }),
      ],
      { knownUtxos },
    );

    const res = await inspectCosignTx({
      cbor: signed,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
      approverKeyHash: approver2.keyHash,
    });

    expect(res.issues).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.action).toBe("pay");
    expect(res.milestoneIndex).toBe(1);
    expect(res.evidence).toBe(evidence2);
    expect(res.closesCampaign).toBe(true);
    expect(res.payouts.sponsorReserve).toEqual({ address: SPONSOR_ADDR, lovelace: 5n * ADA });
    expect(res.payouts.developer).toEqual({ address: DEV_ADDR, lovelace: 686n * ADA });
    expect(res.payouts.protocolFee).toEqual({ address: FEE_ADDR, lovelace: 14n * ADA });
    expect(res.quorumMet).toBe(true);
  });

  it("verifies early Refund (Ana 175 ADA, Bruno 525 ADA, 5 ADA reserve to sponsor, token burned)", async () => {
    const afterM1 = applyPayment(fullyFundedCampaign(), "ipfs://QmMilestone1Delivery").campaign;
    const campaignUtxo = makeCampaignUtxo(afterM1, "51".repeat(32), 0);
    const feeUtxo = makeKeyUtxo(approver1.address, 50n * ADA, "52".repeat(32), 0);
    const colUtxo = makeKeyUtxo(approver1.address, 5n * ADA, "53".repeat(32), 0);

    const builder = makeTxBuilder();
    const built = await builder.build(
      [
        spend.plutus({
          utxo: campaignUtxo,
          script: { code: DUMMY_V3_SCRIPT, version: "V3" },
          redeemer: { data: mConStr2([]), exUnits: BUDGET },
        }),
        mint.plutus({
          policyId: POLICY_ID,
          assets: { [TOKEN_NAME]: -1n },
          script: { code: DUMMY_V3_SCRIPT, version: "V3" },
          redeemer: { data: mConStr1([]), exUnits: BUDGET },
        }),
        output({ address: SPONSOR_ADDR, value: { lovelace: 5n * ADA } }),
        output({ address: ANA_ADDR, value: { lovelace: 175n * ADA } }),
        output({ address: BRUNO_ADDR, value: { lovelace: 525n * ADA } }),
        guard.pubKey({ keyHash: approver1.keyHash }),
        guard.pubKey({ keyHash: approver3.keyHash }),
        validity({ from: TX_VALID_FROM, until: TX_VALID_UNTIL }),
        collateral({ utxo: colUtxo }),
      ],
      { payer: { changeAddress: approver1.address, utxos: [feeUtxo] } },
    );

    const knownUtxos = [feeUtxo, colUtxo];
    const signed = await mergeCosignWitness(
      await mergeCosignWitness(built.tx, signWitnessSet(built.tx, approver1), { knownUtxos }),
      signWitnessSet(built.tx, approver3),
      { knownUtxos },
    );

    const res = await inspectCosignTx({
      cbor: signed,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
      approverKeyHash: approver3.keyHash,
    });

    expect(res.issues).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.action).toBe("early-refund");
    expect(res.closesCampaign).toBe(true);
    expect(res.milestoneIndex).toBeNull();
    expect(res.evidence).toBeNull();
    expect(res.payouts.developer).toBeNull();
    expect(res.payouts.protocolFee).toBeNull();
    expect(res.payouts.sponsorReserve).toEqual({ address: SPONSOR_ADDR, lovelace: 5n * ADA });
    expect(res.payouts.refunds).toEqual([
      { address: ANA_ADDR, lovelace: 175n * ADA },
      { address: BRUNO_ADDR, lovelace: 525n * ADA },
    ]);
    expect(res.quorumMet).toBe(true);
  });

  it("verifies Pay when raw protocol fee is under 2 ADA and rounds to zero", async () => {
    const smallTerms: Terms = {
      ...anaBrunoTerms(),
      goal: 10,
      minimum: 2,
      milestones: [
        { unitPrice: 2n * ADA, deadline: M1_DEADLINE },
        { unitPrice: 2n * ADA, deadline: M2_DEADLINE },
      ],
    };
    const smallCampaign: Campaign = {
      terms: smallTerms,
      positions: [
        { refundTo: ANA_ADDR, units: 4 },
        { refundTo: BRUNO_ADDR, units: 6 },
      ],
      evidence: [],
    };
    // 10 * 2 ADA = 20 ADA; 2% = 0.4 ADA (< 2 ADA) => protocol fee is 0
    const { built, campaignUtxo, knownUtxos } = await buildPayMilestone1Tx({
      campaign: smallCampaign,
    });
    const res = await inspectCosignTx({
      cbor: built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
      approverKeyHash: approver2.keyHash,
    });
    expect(res.ok).toBe(true);
    expect(res.payouts.developer).toEqual({ address: DEV_ADDR, lovelace: 20n * ADA });
    expect(res.payouts.protocolFee).toBeNull();
  });

  it("preserves non-canonical CBOR body bytes and txHash across witness merges", async () => {
    // Hand-craft a minimal valid Conway tx whose body map puts key 2 (fee) before key 0 (inputs).
    const fakeTxId = "ab".repeat(32);
    const nonCanonicalBody =
      `a3` + // map(3)
      `021a00029810` + // key 2 (fee) = 170000
      `0081825820${fakeTxId}00` + // key 0 (inputs) = [[txId, 0]]
      `0180`; // key 1 (outputs) = []
    const nonCanonicalTx = `84${nonCanonicalBody}a0f5f6`;
    const origBody = rawBodyHex(nonCanonicalTx);
    const origHash = core.blake2b.hash(core.HexBlob(origBody), 32).toString().toLowerCase();

    const ws1 = signWitnessSet(nonCanonicalTx, approver1, false);
    const ws2 = signWitnessSet(nonCanonicalTx, approver2, true);
    const merged = await mergeCosignWitness(
      await mergeCosignWitness(nonCanonicalTx, ws1),
      ws2,
    );

    expect(rawBodyHex(merged)).toBe(origBody);
    expect(core.Transaction.fromCbor(core.TxCBOR(merged)).getId()).toBe(origHash);
    // Verify both signatures still validate against the untouched non-canonical body hash
    const vkeys = core.Transaction.fromCbor(core.TxCBOR(merged)).witnessSet().vkeys()!.values();
    expect(vkeys).toHaveLength(2);
    for (const vw of vkeys) {
      const ok = core.Ed25519PublicKey.fromHex(vw.vkey()).verify(
        core.Ed25519Signature.fromHex(vw.signature()),
        core.HexBlob(origHash),
      );
      expect(ok).toBe(true);
    }
  });
});

describe("Adversarial cosign attack rejection", () => {
  it("rejects flipped is_valid = false (collateral-drain attack) even with valid signatures", async () => {
    const { built, campaignUtxo, knownUtxos } = await buildPayMilestone1Tx();
    const signed = await combineCosignTransactions(
      [
        await mergeCosignWitness(built.tx, signWitnessSet(built.tx, approver1), { knownUtxos }),
        await mergeCosignWitness(built.tx, signWitnessSet(built.tx, approver2), { knownUtxos }),
      ],
      { knownUtxos },
    );
    const tampered = flipIsValidToFalse(signed);

    // Signatures still verify against txHash, but is_valid = false MUST fail inspection and merging
    const res = await inspectCosignTx({
      cbor: tampered,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
      approverKeyHash: approver2.keyHash,
    });
    expect(res.ok).toBe(false);
    expect(res.issues.some((m) => /is_valid = false/i.test(m))).toBe(true);

    await expect(mergeCosignWitness(tampered, signWitnessSet(built.tx, approver1))).rejects.toThrow(
      /is_valid = false/i,
    );
    await expect(mergeCosignWitness(built.tx, tampered)).rejects.toThrow(/is_valid = false/i);
  });

  it("rejects forged / wrong-body Ed25519 witness signatures", async () => {
    const { built: txA, campaignUtxo, knownUtxos } = await buildPayMilestone1Tx({
      evidence: "ipfs://QmTxA",
    });
    const { built: txB } = await buildPayMilestone1Tx({
      evidence: "ipfs://QmTxB",
    });

    // Sign txB and splice that signature onto txA
    const wrongBodyWs = signWitnessSet(txB.tx, approver1);
    const forgedTx = core.addVKeyWitnessSetToTransaction(txA.tx, wrongBodyWs);

    const res = await inspectCosignTx({
      cbor: forgedTx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
      approverKeyHash: approver2.keyHash,
    });
    expect(res.ok).toBe(false);
    expect(res.issues.some((m) => /invalid ed25519/i.test(m))).toBe(true);
    expect(res.signedApprovers).toEqual([]);

    await expect(mergeCosignWitness(txA.tx, wrongBodyWs)).rejects.toThrow(
      /invalid ed25519/i,
    );
    await expect(mergeCosignWitness(forgedTx, signWitnessSet(txA.tx, approver2))).rejects.toThrow(
      /invalid ed25519/i,
    );
  });

  it("flags unrequested extra witnesses in inspection and strips or rejects them during merge", async () => {
    const { built, campaignUtxo, knownUtxos } = await buildPayMilestone1Tx();
    const ws1 = signWitnessSet(built.tx, approver1);
    const wsOutsider = signWitnessSet(built.tx, outsider);
    const inflated = core.addVKeyWitnessSetToTransaction(
      core.addVKeyWitnessSetToTransaction(built.tx, ws1),
      wsOutsider,
    );

    const res = await inspectCosignTx({
      cbor: inflated,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
      approverKeyHash: approver2.keyHash,
    });
    expect(res.ok).toBe(false);
    expect(res.issues.some((m) => /unrequested witness/i.test(m))).toBe(true);

    // Default merge strips unrequested extra witnesses so fee coverage stays intact
    const stripped = await mergeCosignWitness(built.tx, wsOutsider, { knownUtxos });
    expect(
      core.Transaction.fromCbor(core.TxCBOR(stripped)).witnessSet().vkeys()?.values() ?? [],
    ).toHaveLength(0);

    // Explicit reject mode throws on unrequested witness
    await expect(
      mergeCosignWitness(built.tx, wsOutsider, {
        knownUtxos,
        unexpectedWitness: "reject",
      }),
    ).rejects.toThrow(/unrequested witness/i);
  });

  it("rejects Output 1 redirected to attacker payment credential OR wrong stake credential", async () => {
    // Wrong payment credential
    const wrongPay = await buildPayMilestone1Tx({ devAddress: ATTACKER_ADDR });
    const rPay = await inspectCosignTx({
      cbor: wrongPay.built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: wrongPay.campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: wrongPay.knownUtxos,
      approverKeyHash: approver2.keyHash,
    });
    expect(rPay.ok).toBe(false);
    expect(rPay.issues.some((m) => /output 1.*developer payout/i.test(m))).toBe(true);
    expect(rPay.payouts.developer?.address).toBe(ATTACKER_ADDR);

    // Same payment credential, hijacked stake credential
    const wrongStake = await buildPayMilestone1Tx({ devAddress: DEV_WRONG_STAKE_ADDR });
    const rStake = await inspectCosignTx({
      cbor: wrongStake.built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: wrongStake.campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: wrongStake.knownUtxos,
      approverKeyHash: approver2.keyHash,
    });
    expect(rStake.ok).toBe(false);
    expect(rStake.issues.some((m) => /output 1.*developer payout/i.test(m))).toBe(true);
  });

  it("rejects Output 1 or Output 2 off by 1 lovelace and missing protocol fee output", async () => {
    const devOffBy1 = await buildPayMilestone1Tx({ devLovelace: 294n * ADA - 1n });
    const r1 = await inspectCosignTx({
      cbor: devOffBy1.built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: devOffBy1.campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: devOffBy1.knownUtxos,
    });
    expect(r1.ok).toBe(false);
    expect(r1.issues.some((m) => /output 1.*exact/i.test(m))).toBe(true);

    const feeOffBy1 = await buildPayMilestone1Tx({ feeLovelace: 6n * ADA - 1n });
    const r2 = await inspectCosignTx({
      cbor: feeOffBy1.built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: feeOffBy1.campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: feeOffBy1.knownUtxos,
    });
    expect(r2.ok).toBe(false);
    expect(r2.issues.some((m) => /output 2.*exact/i.test(m))).toBe(true);

    const noFeeOut = await buildPayMilestone1Tx({ omitFeeOutput: true });
    const r3 = await inspectCosignTx({
      cbor: noFeeOut.built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: noFeeOut.campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: noFeeOut.knownUtxos,
    });
    expect(r3.ok).toBe(false);
    expect(r3.issues.some((m) => /output 2.*protocol fee/i.test(m))).toBe(true);
  });

  it("rejects continuing datum that mutates terms, positions, or evidence", async () => {
    const base = fullyFundedCampaign();
    const expectedNext = applyPayment(base, "ipfs://QmMilestone1Delivery").campaign;

    const mutatedTerms: Campaign = {
      ...expectedNext,
      terms: { ...expectedNext.terms, fee: 500 },
    };
    const tTerms = await buildPayMilestone1Tx({ nextCampaignDatum: mutatedTerms });
    const rTerms = await inspectCosignTx({
      cbor: tTerms.built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: tTerms.campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: tTerms.knownUtxos,
    });
    expect(rTerms.ok).toBe(false);
    expect(rTerms.issues.some((m) => /output 0 datum does not match/i.test(m))).toBe(true);

    const mutatedPositions: Campaign = {
      ...expectedNext,
      positions: [
        { refundTo: ANA_ADDR, units: 24 },
        { refundTo: BRUNO_ADDR, units: 76 },
      ],
    };
    const tPos = await buildPayMilestone1Tx({ nextCampaignDatum: mutatedPositions });
    const rPos = await inspectCosignTx({
      cbor: tPos.built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: tPos.campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: tPos.knownUtxos,
    });
    expect(rPos.ok).toBe(false);
    expect(rPos.issues.some((m) => /output 0 datum does not match/i.test(m))).toBe(true);

    const wrongEvidence: Campaign = {
      ...expectedNext,
      evidence: ["ipfs://QmDifferentEvidence"],
    };
    const tEv = await buildPayMilestone1Tx({ nextCampaignDatum: wrongEvidence });
    const rEv = await inspectCosignTx({
      cbor: tEv.built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: tEv.campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: tEv.knownUtxos,
    });
    expect(rEv.ok).toBe(false);
    expect(rEv.issues.some((m) => /output 0 datum does not match/i.test(m))).toBe(true);
  });

  it("rejects payout carrying an attached datum or a foreign native token", async () => {
    const withDatum = await buildPayMilestone1Tx({
      devInlineDatum: encodeCampaignDatum(fullyFundedCampaign()),
    });
    const rDatum = await inspectCosignTx({
      cbor: withDatum.built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: withDatum.campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: withDatum.knownUtxos,
    });
    expect(rDatum.ok).toBe(false);
    expect(rDatum.issues.some((m) => /must not carry a datum/i.test(m))).toBe(true);

    const feeWithToken = makeKeyUtxo(approver1.address, 50n * ADA, "66".repeat(32), 0, [
      { unit: FOREIGN_UNIT, quantity: "1" },
    ]);
    const withToken = await buildPayMilestone1Tx({
      feeUtxos: [feeWithToken],
      devExtraAssets: { [FOREIGN_UNIT]: 1n },
    });
    const rToken = await inspectCosignTx({
      cbor: withToken.built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: withToken.campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: withToken.knownUtxos,
    });
    expect(rToken.ok).toBe(false);
    expect(rToken.issues.some((m) => /hold only ada/i.test(m))).toBe(true);
  });

  it("rejects validity TTL past milestone deadline or already expired", async () => {
    const pastDeadline = await buildPayMilestone1Tx({ validUntil: M1_DEADLINE + 60_000 });
    const rPast = await inspectCosignTx({
      cbor: pastDeadline.built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: pastDeadline.campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: pastDeadline.knownUtxos,
    });
    expect(rPast.ok).toBe(false);
    expect(rPast.issues.some((m) => /exceeds milestone 1 deadline/i.test(m))).toBe(true);

    const expired = await buildPayMilestone1Tx({
      validFrom: NOW - 2 * HOUR_MS,
      validUntil: NOW - 1_000,
    });
    const rExp = await inspectCosignTx({
      cbor: expired.built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: expired.campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: expired.knownUtxos,
    });
    expect(rExp.ok).toBe(false);
    expect(rExp.issues.some((m) => /already expired/i.test(m))).toBe(true);
  });

  it("rejects transaction spending a different campaign UTxO than the live UTxO", async () => {
    const staleUtxo = makeCampaignUtxo(fullyFundedCampaign(), "aa".repeat(32), 0);
    const liveUtxo = makeCampaignUtxo(fullyFundedCampaign(), "bb".repeat(32), 1);
    const { built, knownUtxos } = await buildPayMilestone1Tx({ campaignUtxo: staleUtxo });

    const res = await inspectCosignTx({
      cbor: built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: liveUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: [...knownUtxos, staleUtxo],
    });
    expect(res.ok).toBe(false);
    expect(res.issues.some((m) => /does not spend the live campaign utxo/i.test(m))).toBe(true);
  });

  it("flags when a transaction drains an input or collateral belonging to the inspecting approver", async () => {
    // Approver 1 is fee + collateral payer. When Approver 1 inspects without acknowledging fee-payer role:
    const { built, campaignUtxo, knownUtxos } = await buildPayMilestone1Tx({
      payer: approver1,
    });

    const blocked = await inspectCosignTx({
      cbor: built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
      approverKeyHash: approver1.keyHash,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.spendsApproverInputs).toBe(true);
    expect(
      blocked.issues.some((m) => /spends an input or collateral belonging to the inspecting approver/i.test(m)),
    ).toBe(true);

    // When explicitly acknowledged as fee payer, ok is true while spendsApproverInputs stays clearly true
    const allowed = await inspectCosignTx({
      cbor: built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
      approverKeyHash: approver1.keyHash,
      allowApproverAsPayer: true,
    });
    expect(allowed.ok).toBe(true);
    expect(allowed.spendsApproverInputs).toBe(true);
  });

  it("rejects Contribute redeemer, non-approver required_signers, unexpected mints, and corrupted CBOR", async () => {
    // Contribute redeemer (constructor 0)
    const contributeTx = await buildPayMilestone1Tx({
      redeemer: mConStr0([mConStr0([mConStr0([ANA_KEY]), mConStr1([])]), 5]),
    });
    const rContrib = await inspectCosignTx({
      cbor: contributeTx.built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: contributeTx.campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: contributeTx.knownUtxos,
    });
    expect(rContrib.ok).toBe(false);
    expect(rContrib.issues.some((m) => /contribute/i.test(m))).toBe(true);

    // Non-approver in required_signers (outsider instead of approver2 => quorum not met + non-approver)
    const badSigners = await buildPayMilestone1Tx({
      requiredSigners: [approver1.keyHash, outsider.keyHash],
    });
    const rSigners = await inspectCosignTx({
      cbor: badSigners.built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: badSigners.campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: badSigners.knownUtxos,
    });
    expect(rSigners.ok).toBe(false);
    expect(rSigners.issues.some((m) => /non-approver key hash/i.test(m))).toBe(true);
    expect(rSigners.issues.some((m) => /fewer than campaign quorum/i.test(m))).toBe(true);

    // Unexpected burn on non-final Pay
    const burnEarly = await buildPayMilestone1Tx({ extraMint: true });
    const rBurn = await inspectCosignTx({
      cbor: burnEarly.built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: burnEarly.campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: burnEarly.knownUtxos,
    });
    expect(rBurn.ok).toBe(false);
    expect(rBurn.issues.some((m) => /must not mint or burn/i.test(m))).toBe(true);

    // Corrupted CBOR does not throw; returns structured ok: false
    const rCorrupt = await inspectCosignTx({
      cbor: "deadbeef",
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: makeCampaignUtxo(fullyFundedCampaign()),
      network: "preprod",
      now: NOW,
    });
    expect(rCorrupt.ok).toBe(false);
    expect(rCorrupt.issues.some((m) => /malformed transaction cbor/i.test(m))).toBe(true);
  });

  it("supports an external fee payer and flags collateral-only approver drain", async () => {
    const feeUtxo = makeKeyUtxo(outsider.address, 50n * ADA, "71".repeat(32), 0);
    const colUtxo = makeKeyUtxo(outsider.address, 5n * ADA, "72".repeat(32), 0);
    const { built, campaignUtxo, knownUtxos } = await buildPayMilestone1Tx({
      payer: outsider,
      feeUtxos: [feeUtxo],
      collateralUtxo: colUtxo,
    });

    // External payer + both approvers sign => valid, quorumMet, no approver inputs spent
    const signed = await combineCosignTransactions(
      [
        await mergeCosignWitness(built.tx, signWitnessSet(built.tx, outsider), { knownUtxos }),
        await mergeCosignWitness(built.tx, signWitnessSet(built.tx, approver1), { knownUtxos }),
        await mergeCosignWitness(built.tx, signWitnessSet(built.tx, approver2), { knownUtxos }),
      ],
      { knownUtxos },
    );
    const okRes = await inspectCosignTx({
      cbor: signed,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
      approverKeyHash: approver2.keyHash,
    });
    expect(okRes.issues).toEqual([]);
    expect(okRes.ok).toBe(true);
    expect(okRes.quorumMet).toBe(true);
    expect(okRes.spendsApproverInputs).toBe(false);

    // Collateral belongs to approver2 while fee input belongs to outsider => flagged
    const approver2Col = makeKeyUtxo(approver2.address, 5n * ADA, "73".repeat(32), 0);
    const colAttack = await buildPayMilestone1Tx({
      payer: outsider,
      feeUtxos: [feeUtxo],
      collateralUtxo: approver2Col,
    });
    const rCol = await inspectCosignTx({
      cbor: colAttack.built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: colAttack.campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: colAttack.knownUtxos,
      approverKeyHash: approver2.keyHash,
    });
    expect(rCol.ok).toBe(false);
    expect(rCol.spendsApproverInputs).toBe(true);
    expect(rCol.issues.some((m) => /collateral/i.test(m))).toBe(true);
  });

  it("rejects tampered early Refund outputs (swapped order, underpayment, or past deadline)", async () => {
    const afterM1 = applyPayment(fullyFundedCampaign(), "ipfs://QmMilestone1Delivery").campaign;
    const campaignUtxo = makeCampaignUtxo(afterM1, "81".repeat(32), 0);
    const feeUtxo = makeKeyUtxo(approver1.address, 50n * ADA, "82".repeat(32), 0);
    const colUtxo = makeKeyUtxo(approver1.address, 5n * ADA, "83".repeat(32), 0);

    // Swap Ana & Bruno outputs, underpay Ana by 1 lovelace, TTL past M2 deadline
    const builder = makeTxBuilder();
    const built = await builder.build(
      [
        spend.plutus({
          utxo: campaignUtxo,
          script: { code: DUMMY_V3_SCRIPT, version: "V3" },
          redeemer: { data: mConStr2([]), exUnits: BUDGET },
        }),
        mint.plutus({
          policyId: POLICY_ID,
          assets: { [TOKEN_NAME]: -1n },
          script: { code: DUMMY_V3_SCRIPT, version: "V3" },
          redeemer: { data: mConStr1([]), exUnits: BUDGET },
        }),
        output({ address: SPONSOR_ADDR, value: { lovelace: 5n * ADA } }),
        output({ address: BRUNO_ADDR, value: { lovelace: 525n * ADA } }),
        output({ address: ANA_ADDR, value: { lovelace: 175n * ADA - 1n } }),
        guard.pubKey({ keyHash: approver1.keyHash }),
        guard.pubKey({ keyHash: approver2.keyHash }),
        validity({ from: TX_VALID_FROM, until: M2_DEADLINE + 60_000 }),
        collateral({ utxo: colUtxo }),
      ],
      { payer: { changeAddress: approver1.address, utxos: [feeUtxo] } },
    );

    const res = await inspectCosignTx({
      cbor: built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: [feeUtxo, colUtxo],
    });
    expect(res.ok).toBe(false);
    expect(res.issues.some((m) => /output 1.*contributor refund #1/i.test(m))).toBe(true);
    expect(res.issues.some((m) => /output 2.*contributor refund #2/i.test(m))).toBe(true);
    expect(res.issues.some((m) => /exceeds deadline/i.test(m))).toBe(true);
  });

  it("rejects duplicate CBOR witness set map keys and requires devnet slotConfig", async () => {
    const fakeTxId = "cd".repeat(32);
    const bodyHex = "a30081825820" + fakeTxId + "000180021a00029810";
    // Map(2) with duplicate key 0: a2 00 80 00 80
    const dupWitnessMapTx = "84" + bodyHex + "a200800080f5f6";

    const rDup = await inspectCosignTx({
      cbor: dupWitnessMapTx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: makeCampaignUtxo(fullyFundedCampaign()),
      network: "preprod",
      now: NOW,
    });
    expect(rDup.ok).toBe(false);
    expect(rDup.issues.some((m) => /duplicate cbor map keys/i.test(m))).toBe(true);

    await expect(mergeCosignWitness(dupWitnessMapTx, "a0")).rejects.toThrow(
      /duplicate cbor map keys/i,
    );

    // devnet requires explicit slotConfig
    await expect(
      inspectCosignTx({
        cbor: "deadbeef",
        campaignAddress: CAMPAIGN_ADDR,
        policyId: POLICY_ID,
        tokenName: TOKEN_NAME,
        liveCampaignUtxo: makeCampaignUtxo(fullyFundedCampaign()),
        network: "devnet",
        now: NOW,
      }),
    ).rejects.toThrow(/slotConfig is required/i);
  });

  it("rejects duplicate JSON keys in envelopes, duplicate CBOR body keys, unknown body fields, non-null aux, and tampered script_data_hash", async () => {
    // 1. Duplicate top-level JSON key in envelope
    expect(() =>
      decodeCosignEnvelope(
        '{"v":1,"network":"preprod","cbor":"84a0a0f5f6","cbor":"84a0a0f5f6"}',
      ),
    ).toThrow(/duplicate json key/i);

    // 2. Duplicate CBOR body map key (key 2 repeated)
    const fakeTxId = "ef".repeat(32);
    const dupBodyHex = "a40081825820" + fakeTxId + "000180021a00029810021a00030000";
    const dupBodyTx = "84" + dupBodyHex + "a0f5f6";
    const rDupBody = await inspectCosignTx({
      cbor: dupBodyTx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: makeCampaignUtxo(fullyFundedCampaign()),
      network: "preprod",
      now: NOW,
    });
    expect(rDupBody.ok).toBe(false);
    expect(rDupBody.issues.some((m) => /transaction body cbor map repeats key 2/i.test(m))).toBe(true);
    await expect(mergeCosignWitness(dupBodyTx, "a0")).rejects.toThrow(/repeats key 2/i);

    // Build a real valid Pay tx to mutate cleanly at the raw CBOR level.
    const { built, campaignUtxo, knownUtxos } = await buildPayMilestone1Tx();
    const items = core.readTransactionItems(built.tx);
    const bodyHex = core.HexBlob.fromBytes(items.top.items[0]!).toString();
    const witHex = core.HexBlob.fromBytes(items.top.items[1]!).toString();

    // 3. Non-null auxiliary data (aux = a0 instead of f6)
    const withAuxTx = `84${bodyHex}${witHex}f5a0`;
    const rAux = await inspectCosignTx({
      cbor: withAuxTx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
    });
    expect(rAux.ok).toBe(false);
    expect(rAux.issues.some((m) => /unexpected auxiliary data/i.test(m))).toBe(true);
    await expect(mergeCosignWitness(withAuxTx, "a0")).rejects.toThrow(/auxiliary data/i);

    // 4. Tampered script_data_hash (body field 11 flipped by 1 bit)
    const reader = new core.CborReader(core.HexBlob(bodyHex));
    const entries: Array<[number, string]> = [];
    reader.readStartMap();
    while (reader.peekState() !== core.Serialization.CborReaderState.EndMap) {
      const k = Number(reader.readUInt());
      const v = core.HexBlob.fromBytes(reader.readEncodedValue()).toString();
      entries.push([k, v]);
    }
    reader.readEndMap();

    const encodeMap = (pairs: Array<[number, string]>): string => {
      const w = new core.CborWriter();
      w.writeStartMap(pairs.length);
      for (const [k, v] of pairs) {
        w.writeInt(k);
        w.writeEncodedValue(Buffer.from(v, "hex"));
      }
      return w.encodeAsHex().toString();
    };

    const tamperedHashEntries = entries.map(([k, v]): [number, string] => {
      if (k !== 11) return [k, v];
      const last = v.slice(-2);
      const flipped = ((Number.parseInt(last, 16) ^ 0xff) & 0xff)
        .toString(16)
        .padStart(2, "0");
      return [k, v.slice(0, -2) + flipped];
    });
    const tamperedHashTx = `84${encodeMap(tamperedHashEntries)}${witHex}f5f6`;
    const rHash = await inspectCosignTx({
      cbor: tamperedHashTx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
    });
    expect(rHash.ok).toBe(false);
    expect(rHash.issues.some((m) => /script_data_hash/i.test(m))).toBe(true);

    // 5. Unknown/disallowed body field (key 99)
    const unknownFieldEntries: Array<[number, string]> = [...entries, [99, "01"]];
    const unknownFieldTx = `84${encodeMap(unknownFieldEntries)}${witHex}f5f6`;
    const rUnknown = await inspectCosignTx({
      cbor: unknownFieldTx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
    });
    expect(rUnknown.ok).toBe(false);
    expect(rUnknown.issues.some((m) => /disallowed cbor field 99/i.test(m))).toBe(true);

    // 6. Multi-key/outpoint wallet-drain detection + maxFee / maxCollateral ceilings
    const rCeilings = await inspectCosignTx({
      cbor: built.tx,
      campaignAddress: CAMPAIGN_ADDR,
      policyId: POLICY_ID,
      tokenName: TOKEN_NAME,
      liveCampaignUtxo: campaignUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
      approverWalletInputs: [knownUtxos[0]!.input],
      maxFee: 1n,
      maxCollateral: 1n,
    });
    expect(rCeilings.ok).toBe(false);
    expect(rCeilings.spendsApproverInputs).toBe(true);
    expect(rCeilings.issues.some((m) => /exceeds maxFee/i.test(m))).toBe(true);
    expect(rCeilings.issues.some((m) => /exceeds maxCollateral/i.test(m))).toBe(true);
  });
});
