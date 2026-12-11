import {
  core,
  customNetwork,
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
  deserializeAddress,
  type IFetcher,
  type ISubmitter,
  MeshWallet,
  minCoin,
  output,
  pubKeyAddress,
  serializeAddressObj,
  TxBuilder,
  type UTxO,
} from "@meshsdk/core";
import { describe, expect, it, vi } from "vitest";

import type { Blueprint } from "./blueprint.js";
import {
  type Campaign,
  campaignDatum,
  decodeCampaignDatum,
  encodeCampaignDatum,
  type Rules,
  type Terms,
} from "./campaign.js";
import {
  type CampaignProtocol,
  campaignTokenName,
  type LiveCampaign,
  resolveCampaignProtocol,
} from "./protocol.js";
import { protocolSettingsData, type SettingsRef } from "./settings.js";
import {
  addCosignature,
  acceptFeePayerWitness,
  buildContributeTx,
  buildCreateCampaignTx,
  buildPayTx,
  buildPublishScriptTx,
  buildRefundTx,
  closeMintRedeemer,
  contributeRedeemer,
  createMintRedeemer,
  DEFAULT_COINS_PER_UTXO_BYTE,
  DEFAULT_COSIGN_TTL_MS,
  DEFAULT_RESERVE_MARGIN_LOVELACE,
  DEFAULT_TX_TTL_MS,
  defaultCosignTtlMs,
  defaultTxTtlMs,
  DEVNET_COSIGN_TTL_MS,
  DEVNET_TX_TTL_MS,
  exactMinimumCampaignReserve,
  minimumCampaignReserve,
  resolveCampaignNetwork,
  missingApprovers,
  payRedeemer,
  refundRedeemer,
  roundValidityInward,
  submitSignedTx,
} from "./transactions.js";

// Minimal valid Plutus V3 validator accepting 2 params + script context:
// `(program 1.1.0 (lam a (lam b (lam ctx (con unit ())))))`.
const ALWAYS_SUCCEEDS_BLUEPRINT: Blueprint = {
  validators: [
    {
      title: "campaign.campaign.spend",
      compiledCode: "46010100222499",
    },
  ],
};

function keyAddr(fill: string): string {
  return serializeAddressObj(pubKeyAddress(fill.repeat(28), "99".repeat(28)), 0);
}

const SETTINGS_REF: SettingsRef = {
  policyId: "bb".repeat(28),
  tokenName: "73657474696e6773",
  address: keyAddr("cc"),
};

const PROTOCOL: CampaignProtocol = resolveCampaignProtocol({
  settings: SETTINGS_REF,
  networkId: 0,
  blueprint: ALWAYS_SUCCEEDS_BLUEPRINT,
});

const REF_SCRIPT_CBOR = core
  .toScriptRef({ code: PROTOCOL.scriptCbor, version: "V3" })
  .toCbor()
  .toString();

const REF_SCRIPT_UTXO: UTxO = {
  input: { txHash: "f0".repeat(32), outputIndex: 0 },
  output: {
    address: PROTOCOL.address,
    amount: [{ unit: "lovelace", quantity: "25000000" }],
    scriptHash: PROTOCOL.scriptHash,
    scriptRef: REF_SCRIPT_CBOR,
  },
};

const NOW_MS = 1_800_000_000_000;
const FUNDING_DEADLINE = NOW_MS + 3_600_000;
const M1_DEADLINE = FUNDING_DEADLINE + 3_600_000;
const M2_DEADLINE = M1_DEADLINE + 3_600_000;

function sampleRules(open = true): Rules {
  return {
    open,
    minQuorum: 2,
    maxContributors: 50,
    fee: 200,
    feeTo: keyAddr("05"),
  };
}

function makeSettingsUtxo(rules: Rules): UTxO {
  const settingsDatum = core.Serialization.PlutusData.fromCore(
    core.fromBuilderToPlutusData({
      content: {
        alternative: 0,
        fields: [
          protocolSettingsData(rules),
          { alternative: 1, fields: [] },
          { alternative: 1, fields: [] },
        ],
      },
      type: "Mesh",
    }).toCore(),
  ).toCbor();
  return {
    input: { txHash: "e0".repeat(32), outputIndex: 0 },
    output: {
      address: SETTINGS_REF.address,
      amount: [
        { unit: "lovelace", quantity: "3000000" },
        { unit: SETTINGS_REF.policyId + SETTINGS_REF.tokenName, quantity: "1" },
      ],
      plutusData: settingsDatum,
    },
  };
}

function workedExampleTerms(overrides?: Partial<Terms>): Terms {
  return {
    title: "Solar Pump",
    brief: "Build and test a solar water pump for the village.",
    developer: keyAddr("01"),
    sponsor: keyAddr("02"),
    reserve: 10_000_000n,
    approvers: ["03".repeat(28), "04".repeat(28), "08".repeat(28)],
    quorum: 2,
    goal: 100,
    minimum: 2,
    fundingDeadline: FUNDING_DEADLINE,
    milestones: [
      { unitPrice: 3_000_000n, deadline: M1_DEADLINE },
      { unitPrice: 7_000_000n, deadline: M2_DEADLINE },
    ],
    fee: 200,
    feeTo: keyAddr("05"),
    ...overrides,
  };
}

function makeOfflineBuilder(): TxBuilder {
  return new TxBuilder({
    network: "preprod",
    params: DEFAULT_PROTOCOL_PARAMETERS,
    costModels: [
      DEFAULT_V1_COST_MODEL_LIST,
      DEFAULT_V2_COST_MODEL_LIST,
      DEFAULT_V3_COST_MODEL_LIST,
    ],
  });
}

function makeMockProvider(utxosByAddress: Record<string, UTxO[]> = {}): IFetcher & ISubmitter {
  return {
    fetchAddressUTxOs: vi.fn(async (address: string, asset?: string) => {
      const list = utxosByAddress[address] ?? [];
      return asset
        ? list.filter((u) => u.output.amount.some((a) => a.unit === asset))
        : list;
    }),
    fetchUTxOs: vi.fn(async () => []),
    get: vi.fn(async (path: string) => {
      if (path === "blocks/latest") return { time: Math.floor(NOW_MS / 1000) };
      throw new Error(`Unexpected GET ${path}`);
    }),
    submitTx: vi.fn(async (tx: string) => tx),
  } as unknown as IFetcher & ISubmitter;
}

function makePayerSnapshot(address: string, lovelace = "500000000"): {
  changeAddress: string;
  utxos: UTxO[];
} {
  return {
    changeAddress: address,
    utxos: [
      {
        input: { txHash: "a1".repeat(32), outputIndex: 0 },
        output: {
          address,
          amount: [{ unit: "lovelace", quantity: lovelace }],
        },
      },
      {
        input: { txHash: "a2".repeat(32), outputIndex: 1 },
        output: {
          address,
          amount: [{ unit: "lovelace", quantity: "10000000" }],
        },
      },
    ],
  };
}

function makeLiveCampaign(campaign: Campaign, lovelace: bigint): LiveCampaign {
  const id = campaignTokenName({ txHash: "11".repeat(32), outputIndex: 0 });
  const unit = PROTOCOL.policyId + id;
  return {
    id,
    unit,
    lovelace,
    campaign,
    utxo: {
      input: { txHash: "c1".repeat(32), outputIndex: 0 },
      output: {
        address: PROTOCOL.address,
        amount: [
          { unit: "lovelace", quantity: lovelace.toString() },
          { unit, quantity: "1" },
        ],
        plutusData: encodeCampaignDatum(campaign),
      },
    },
  };
}

describe("minimumCampaignReserve", () => {
  it("covers the worst-case 1-unit, 4x2 ada, 3x128-byte evidence continuing output", () => {
    const worstTerms: Omit<Terms, "reserve"> = {
      title: "A".repeat(64),
      brief: "B".repeat(1_000),
      developer: keyAddr("01"),
      sponsor: keyAddr("02"),
      approvers: [
        "03".repeat(28),
        "04".repeat(28),
        "05".repeat(28),
        "06".repeat(28),
        "07".repeat(28),
      ],
      quorum: 5,
      goal: 1,
      minimum: 1,
      fundingDeadline: FUNDING_DEADLINE,
      milestones: [
        { unitPrice: 2_000_000n, deadline: M1_DEADLINE },
        { unitPrice: 2_000_000n, deadline: M1_DEADLINE + 1_000_000 },
        { unitPrice: 2_000_000n, deadline: M1_DEADLINE + 2_000_000 },
        { unitPrice: 2_000_000n, deadline: M1_DEADLINE + 3_000_000 },
      ],
      fee: 500,
      feeTo: keyAddr("09"),
    };

    const exact = exactMinimumCampaignReserve(worstTerms, DEFAULT_COINS_PER_UTXO_BYTE);
    const recommended = minimumCampaignReserve(worstTerms, DEFAULT_COINS_PER_UTXO_BYTE);

    // Measure creation min-UTxO directly for comparison: the 3x128 B evidence
    // continuing output requires > 100,000 lovelace extra headroom above creation.
    const params = { coinsPerUtxoSize: Number(DEFAULT_COINS_PER_UTXO_BYTE) };
    const unit = PROTOCOL.policyId + "ff".repeat(32);
    const createMin = minCoin(
      output({
        address: PROTOCOL.address,
        value: { [unit]: 1n },
        datum: {
          type: "inline",
          data: campaignDatum({
            terms: { ...worstTerms, reserve: exact },
            positions: [],
            evidence: [],
          }),
        },
      }),
      params,
    );
    expect(exact).toBeGreaterThan(createMin + 100_000n);

    // Verify the continuing output after 3 max-length 128 B evidence payments
    // (holding `exact + 2_000_000n` lovelace) meets Cardano's ledger min-UTxO.
    const afterThirdPayMin = minCoin(
      output({
        address: PROTOCOL.address,
        value: { [unit]: 1n },
        datum: {
          type: "inline",
          data: campaignDatum({
            terms: { ...worstTerms, reserve: exact },
            positions: [{ refundTo: keyAddr("31"), units: 1 }],
            evidence: [
              "x".repeat(127) + "1",
              "x".repeat(127) + "2",
              "x".repeat(127) + "3",
            ],
          }),
        },
      }),
      params,
    );
    expect(exact + 2_000_000n).toBeGreaterThanOrEqual(afterThirdPayMin);
    expect(recommended).toBeGreaterThanOrEqual(exact + DEFAULT_RESERVE_MARGIN_LOVELACE);
  });

  it("rejects invalid terms or non-positive coinsPerUtxoByte", () => {
    const t = workedExampleTerms();
    expect(() => minimumCampaignReserve(t, 0n)).toThrow(/positive/i);
    expect(() => minimumCampaignReserve({ ...t, milestones: [] })).toThrow(/milestone/i);
  });
});

describe("roundValidityInward and default TTLs", () => {
  it("rounds `from` up and `until` down strictly inward onto 1,000 ms slots", () => {
    const rounded = roundValidityInward(
      { from: 1_800_000_000_350, until: 1_800_000_010_750 },
      "preprod",
    );
    expect(rounded.from).toBe(1_800_000_001_000);
    expect(rounded.until).toBe(1_800_000_010_000);
    expect(rounded.from!).toBeGreaterThanOrEqual(1_800_000_000_350);
    expect(rounded.until!).toBeLessThanOrEqual(1_800_000_010_750);
    expect(rounded.invalidBefore!).toBeLessThan(rounded.invalidHereafter!);
  });

  it("preserves exact slot boundaries without unnecessary shrinking", () => {
    const rounded = roundValidityInward(
      { from: 1_800_000_000_000, until: 1_800_000_005_000 },
      "preprod",
    );
    expect(rounded.from).toBe(1_800_000_000_000);
    expect(rounded.until).toBe(1_800_000_005_000);
  });

  it("throws when rounding collapses the interval to empty", () => {
    expect(() =>
      roundValidityInward(
        { from: 1_800_000_000_600, until: 1_800_000_000_900 },
        "preprod",
      ),
    ).toThrow(/empty/i);
  });

  it("uses longer TTLs on public networks and short TTLs on custom devnets", () => {
    expect(defaultTxTtlMs("preprod")).toBe(DEFAULT_TX_TTL_MS);
    expect(defaultCosignTtlMs("preprod")).toBe(DEFAULT_COSIGN_TTL_MS);

    const devnet = customNetwork({
      name: "devnet",
      systemStart: 1_700_000_000_000,
      slotLengthMs: 1000,
      epochLength: 432000,
    });
    expect(defaultTxTtlMs(devnet)).toBe(DEVNET_TX_TTL_MS);
    expect(defaultCosignTtlMs(devnet)).toBe(DEVNET_COSIGN_TTL_MS);
  });
});

describe("redeemer encoders", () => {
  it("match spec constructor indices and field layouts", () => {
    expect(createMintRedeemer({ txHash: "aa".repeat(32), outputIndex: 2 })).toEqual({
      alternative: 0,
      fields: [{ alternative: 0, fields: ["aa".repeat(32), 2] }],
    });
    expect(closeMintRedeemer()).toEqual({ alternative: 1, fields: [] });
    expect(contributeRedeemer(keyAddr("06"), 25)).toMatchObject({
      alternative: 0,
      fields: [expect.any(Object), 25],
    });
    expect(payRedeemer("ok")).toEqual({ alternative: 1, fields: ["6f6b"] });
    expect(refundRedeemer()).toEqual({ alternative: 2, fields: [] });
  });
});

describe("campaign transaction builders", () => {
  it("builds a tokenless reference script publication at Output 0", async () => {
    const provider = makeMockProvider();
    const res = await buildPublishScriptTx({
      provider,
      network: "preprod",
      protocol: PROTOCOL,
      payer: makePayerSnapshot(keyAddr("02")),
      builder: makeOfflineBuilder(),
    });
    expect(res.cbor).toBe(res.built.tx);
    expect(res.txHash).toMatch(/^[0-9a-f]{64}$/);
    expect(res.summary.action).toBe("publishScript");
    expect(res.built.outputs[0]!.address).toBe(PROTOCOL.address);
    expect(Object.keys(res.built.outputs[0]!.value)).toEqual(["lovelace"]);
    expect(res.built.outputs[0]!.script).toBeDefined();
  });

  it("builds Create with Output 0 = Campaign, Settings ref input, and sponsor signer", async () => {
    const rules = sampleRules(true);
    const settingsUtxo = makeSettingsUtxo(rules);
    const provider = makeMockProvider({
      [SETTINGS_REF.address]: [settingsUtxo],
      [PROTOCOL.address]: [REF_SCRIPT_UTXO],
    });
    const sponsorAddr = keyAddr("02");
    const terms = workedExampleTerms({ sponsor: sponsorAddr });
    const { reserve: _omit, ...termsNoReserve } = terms;

    const res = await buildCreateCampaignTx({
      provider,
      network: "preprod",
      protocol: PROTOCOL,
      payer: makePayerSnapshot(sponsorAddr),
      builder: makeOfflineBuilder(),
      terms: termsNoReserve,
      now: NOW_MS,
    });

    expect(res.summary.action).toBe("create");
    expect(res.summary.closed).toBe(false);
    expect(res.summary.campaignId).toMatch(/^[0-9a-f]{64}$/);
    expect(res.summary.validFrom).toBe(NOW_MS);
    expect(res.summary.validUntil!).toBeLessThan(FUNDING_DEADLINE);

    // Output 0 is the campaign output with exact reserve + 1 token + inline datum.
    const out0 = res.built.outputs[0]!;
    expect(out0.address).toBe(PROTOCOL.address);
    const unit = PROTOCOL.policyId + res.summary.campaignId!;
    expect(out0.value[unit]).toBe(1n);
    expect(out0.value.lovelace).toBe(res.summary.nextCampaign!.terms.reserve);
    expect(out0.datum?.type).toBe("inline");
    expect(
      decodeCampaignDatum(out0.datum!.data.content as string, 0),
    ).toEqual(res.summary.nextCampaign);

    // Change comes after Output 0.
    expect(res.built.outputs.length).toBeGreaterThanOrEqual(2);
    expect(res.built.outputs[1]!.address).toBe(sponsorAddr);

    // Reference inputs include both Settings and the published campaign script.
    const refHashes = res.built.referenceInputs.map((r) => r.txHash);
    expect(refHashes).toContain(settingsUtxo.input.txHash);
    expect(refHashes).toContain(REF_SCRIPT_UTXO.input.txHash);
  });

  it("pre-validates Create errors before building", async () => {
    const closedSettings = makeSettingsUtxo(sampleRules(false));
    const provider = makeMockProvider({
      [SETTINGS_REF.address]: [closedSettings],
    });
    await expect(
      buildCreateCampaignTx({
        provider,
        network: "preprod",
        protocol: PROTOCOL,
        payer: makePayerSnapshot(keyAddr("02")),
        builder: makeOfflineBuilder(),
        terms: workedExampleTerms(),
        now: NOW_MS,
      }),
    ).rejects.toThrow(/closed by protocol settings/i);

    const openSettings = makeSettingsUtxo(sampleRules(true));
    const openProvider = makeMockProvider({
      [SETTINGS_REF.address]: [openSettings],
    });
    await expect(
      buildCreateCampaignTx({
        provider: openProvider,
        network: "preprod",
        protocol: PROTOCOL,
        payer: makePayerSnapshot(keyAddr("02")),
        builder: makeOfflineBuilder(),
        terms: workedExampleTerms({ reserve: 100_000n }),
        now: NOW_MS,
      }),
    ).rejects.toThrow(/below the worst-case ledger minimum/i);
  });

  it("validates the identity of an explicitly supplied Settings output", async () => {
    const settings = makeSettingsUtxo(sampleRules(true));
    const wrongAddress = { ...settings.output, address: keyAddr("07") };
    const missingNft = { ...settings.output, amount: [{ unit: "lovelace", quantity: "3000000" }] };
    const extraToken = {
      ...settings.output,
      amount: [...settings.output.amount, { unit: "34".repeat(28), quantity: "1" }],
    };
    for (const output of [wrongAddress, missingNft, extraToken]) {
      await expect(buildCreateCampaignTx({
        provider: makeMockProvider(),
        network: "preprod",
        protocol: PROTOCOL,
        payer: makePayerSnapshot(keyAddr("02")),
        builder: makeOfflineBuilder(),
        settingsUtxo: { ...settings, output },
        terms: workedExampleTerms(),
        now: NOW_MS,
      })).rejects.toThrow(/Settings (NFT|UTxO)/i);
    }
  });

  it("builds Contribute at Output 0 and rejects invalid or late contributions", async () => {
    const terms = workedExampleTerms();
    const live = makeLiveCampaign(
      { terms, positions: [], evidence: [] },
      terms.reserve,
    );
    const ana = keyAddr("06");
    const provider = makeMockProvider({ [PROTOCOL.address]: [REF_SCRIPT_UTXO] });

    const res = await buildContributeTx({
      provider,
      network: "preprod",
      protocol: PROTOCOL,
      payer: makePayerSnapshot(ana, "500000000"),
      builder: makeOfflineBuilder(),
      live,
      units: 25,
      now: NOW_MS,
    });

    expect(res.summary.action).toBe("contribute");
    expect(res.built.outputs[0]!.address).toBe(PROTOCOL.address);
    expect(res.built.outputs[0]!.value.lovelace).toBe(terms.reserve + 250_000_000n);
    expect(res.summary.nextCampaign!.positions).toEqual([{ refundTo: ana, units: 25 }]);
    expect(res.summary.validUntil!).toBeLessThanOrEqual(FUNDING_DEADLINE);

    // Late contribution rejected before building.
    await expect(
      buildContributeTx({
        provider,
        network: "preprod",
        protocol: PROTOCOL,
        payer: makePayerSnapshot(ana, "500000000"),
        builder: makeOfflineBuilder(),
        live,
        units: 25,
        now: FUNDING_DEADLINE,
      }),
    ).rejects.toThrow(/funding deadline has passed/i);
  });

  it.each([150, 10_000])("funds a multi-address CIP-30 payment at %i percent collateral", async collateralPercent => {
    const terms = workedExampleTerms();
    const live = makeLiveCampaign({ terms, positions: [{ refundTo: keyAddr("06"), units: 100 }], evidence: [] },
      terms.reserve + 1_000_000_000n);
    const first = keyAddr("03"), second = keyAddr("04");
    const at = (address: string, tag: string, ada: number) => ({
      input: { txHash: tag.repeat(32), outputIndex: 0 },
      output: { address, amount: [{ unit: "lovelace", quantity: String(ada * 1_000_000) }] },
    });
    const offered = [at(first, "a1", 8), at(second, "a2", 5)];
    const reserved = at(second, "a3", 500);
    const encode = (u: UTxO) => core.toTxUnspentOutput(u).toCbor();
    const getCollateral = vi.fn(async () => [encode(reserved)]);
    const builder = new TxBuilder({
      network: "preprod", params: { ...DEFAULT_PROTOCOL_PARAMETERS, collateralPercent },
      costModels: [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST],
    });
    const pay = await buildPayTx({
      builder, provider: makeMockProvider(), network: "preprod", protocol: PROTOCOL,
      payer: { getChangeAddress: async () => core.toAddress(keyAddr("56")).toBytes(), getNetworkId: async () => 0,
        getUtxos: async () => offered.map(encode), getCollateral, signTx: async () => { throw new Error("Not requested during a build"); } },
      live, evidence: "Delivery", approvers: terms.approvers.slice(0, 2), referenceScriptUtxo: null, now: NOW_MS,
    });
    const body = core.Transaction.fromCbor(core.TxCBOR(pay.cbor)).body();
    // The ordinary rate allows one funded input to cover both roles. A higher
    // test-network rate forces the SDK to ask for the separate CIP-30 collateral.
    const separate = collateralPercent !== 150;
    expect(getCollateral.mock.calls.length > 0).toBe(separate);
    expect(body.collateral()!.values().map(i => i.transactionId())).toEqual([separate ? reserved.input.txHash : offered[0]!.input.txHash]);
    expect(body.collateralReturn()!.address().toBech32()).toBe(separate ? second : first);
    expect(pay.built.outputs.at(-1)?.address).toBe(separate ? second : first);
  });

  it("builds Pay with exact output positions and exact M-of-N required signers", async () => {
    const terms = workedExampleTerms();
    const ana = keyAddr("06");
    const bruno = keyAddr("07");
    const funded: Campaign = {
      terms,
      positions: [
        { refundTo: ana, units: 25 },
        { refundTo: bruno, units: 75 },
      ],
      evidence: [],
    };
    const live = makeLiveCampaign(funded, terms.reserve + 1_000_000_000n);
    const provider = makeMockProvider({ [PROTOCOL.address]: [REF_SCRIPT_UTXO] });
    const app1Addr = keyAddr("03");
    const selected = [terms.approvers[0]!, terms.approvers[1]!];

    // Milestone 1 (intermediate): Output 0 = continuing campaign, Output 1 = 294 ada dev, Output 2 = 6 ada fee.
    // HD wallets commonly name a fresh change address with no prior outputs.
    const funds = makePayerSnapshot(app1Addr);
    const other = { input: { txHash: "af".repeat(32), outputIndex: 0 },
      output: { address: keyAddr("55"), amount: [{ unit: "lovelace", quantity: "2000000" }] } };
    const pay1 = await buildPayTx({
      provider,
      network: "preprod",
      protocol: PROTOCOL,
      payer: { changeAddress: keyAddr("56"), utxos: [...funds.utxos, other] },
      builder: makeOfflineBuilder(),
      live,
      evidence: "milestone-1-report",
      approvers: selected,
      now: FUNDING_DEADLINE + 1_000,
    });
    expect(pay1.built.outputs.at(-1)?.address).toBe(app1Addr);
    expect(core.Transaction.fromCbor(core.TxCBOR(pay1.cbor)).body().collateralReturn()!.address().toBech32()).toBe(app1Addr);
    expect(pay1.summary.closed).toBe(false);
    expect(pay1.built.outputs[0]!.address).toBe(PROTOCOL.address);
    expect(pay1.built.outputs[0]!.value.lovelace).toBe(terms.reserve + 700_000_000n);
    expect(pay1.built.outputs[1]!.address).toBe(terms.developer);
    expect(pay1.built.outputs[1]!.value.lovelace).toBe(294_000_000n);
    expect(pay1.built.outputs[2]!.address).toBe(terms.feeTo);
    expect(pay1.built.outputs[2]!.value.lovelace).toBe(6_000_000n);

    // Exact 2-of-3 approvers in required_signers (NEVER all 3!).
    const rawPay1 = core.Transaction.fromCbor(core.TxCBOR(pay1.cbor));
    expect(rawPay1.toCore().body.requiredExtraSignatures).toEqual(selected);

    // Passing all 3 approvers when quorum = 2 is rejected before building.
    await expect(
      buildPayTx({
        provider,
        network: "preprod",
        protocol: PROTOCOL,
        payer: makePayerSnapshot(app1Addr),
        builder: makeOfflineBuilder(),
        live,
        evidence: "milestone-1-report",
        approvers: terms.approvers,
        now: FUNDING_DEADLINE + 1_000,
      }),
    ).rejects.toThrow(/select exactly 2 approver/i);

    // Milestone 2 (last): Output 0 = sponsor reserve, Output 1 = 686 ada dev, Output 2 = 14 ada fee, token burned.
    const live2 = makeLiveCampaign(pay1.summary.nextCampaign!, terms.reserve + 700_000_000n);
    const pay2 = await buildPayTx({
      provider,
      network: "preprod",
      protocol: PROTOCOL,
      payer: makePayerSnapshot(app1Addr),
      builder: makeOfflineBuilder(),
      live: live2,
      evidence: "milestone-2-final",
      approvers: selected,
      now: M1_DEADLINE + 1_000,
    });
    expect(pay2.summary.closed).toBe(true);
    expect(pay2.summary.nextCampaign).toBeNull();
    expect(pay2.built.outputs[0]!.address).toBe(terms.sponsor);
    expect(pay2.built.outputs[0]!.value.lovelace).toBe(terms.reserve);
    expect(pay2.built.outputs[1]!.address).toBe(terms.developer);
    expect(pay2.built.outputs[1]!.value.lovelace).toBe(686_000_000n);
    expect(pay2.built.outputs[2]!.address).toBe(terms.feeTo);
    expect(pay2.built.outputs[2]!.value.lovelace).toBe(14_000_000n);

    // Zero fee (< 2 ada) omits Output 2.
    const smallTerms = workedExampleTerms({
      goal: 1,
      minimum: 1,
      milestones: [{ unitPrice: 2_000_000n, deadline: M1_DEADLINE }],
    });
    const smallLive = makeLiveCampaign(
      { terms: smallTerms, positions: [{ refundTo: ana, units: 1 }], evidence: [] },
      smallTerms.reserve + 2_000_000n,
    );
    const payZeroFee = await buildPayTx({
      provider,
      network: "preprod",
      protocol: PROTOCOL,
      payer: makePayerSnapshot(app1Addr),
      builder: makeOfflineBuilder(),
      live: smallLive,
      evidence: "done",
      approvers: selected,
      now: FUNDING_DEADLINE + 1_000,
    });
    expect(payZeroFee.summary.recipients).toHaveLength(2);
    expect(payZeroFee.built.outputs[1]!.value.lovelace).toBe(2_000_000n);
  });

  it("builds due Refund and early Refund with ordered outputs and pre-validates timing", async () => {
    const terms = workedExampleTerms();
    const ana = keyAddr("06");
    const bruno = keyAddr("07");
    const thirdParty = keyAddr("90");
    const afterM1: Campaign = {
      terms,
      positions: [
        { refundTo: ana, units: 25 },
        { refundTo: bruno, units: 75 },
      ],
      evidence: ["m1-done"],
    };
    const live = makeLiveCampaign(afterM1, terms.reserve + 700_000_000n);
    const provider = makeMockProvider({ [PROTOCOL.address]: [REF_SCRIPT_UTXO] });

    // Before milestone 2 deadline without approvers -> rejected cleanly.
    await expect(
      buildRefundTx({
        provider,
        network: "preprod",
        protocol: PROTOCOL,
        payer: makePayerSnapshot(thirdParty),
        builder: makeOfflineBuilder(),
        live,
        now: M2_DEADLINE - 5_000,
      }),
    ).rejects.toThrow(/not due yet/i);

    // Due refund at/after milestone 2 deadline by unrelated third party.
    const dueRes = await buildRefundTx({
      provider,
      network: "preprod",
      protocol: PROTOCOL,
      payer: makePayerSnapshot(thirdParty),
      builder: makeOfflineBuilder(),
      live,
      now: M2_DEADLINE + 1_000,
    });
    expect(dueRes.summary.closed).toBe(true);
    expect(dueRes.summary.validFrom).toBe(M2_DEADLINE);
    expect(dueRes.built.outputs[0]!.address).toBe(terms.sponsor);
    expect(dueRes.built.outputs[0]!.value.lovelace).toBe(terms.reserve);
    expect(dueRes.built.outputs[1]!.address).toBe(ana);
    expect(dueRes.built.outputs[1]!.value.lovelace).toBe(175_000_000n);
    expect(dueRes.built.outputs[2]!.address).toBe(bruno);
    expect(dueRes.built.outputs[2]!.value.lovelace).toBe(525_000_000n);

    // Early refund before deadline with exact 2-of-3 approvers.
    const selected = [terms.approvers[0]!, terms.approvers[2]!];
    const earlyRes = await buildRefundTx({
      provider,
      network: "preprod",
      protocol: PROTOCOL,
      payer: makePayerSnapshot(thirdParty),
      builder: makeOfflineBuilder(),
      live,
      approvers: selected,
      now: M2_DEADLINE - 5_000,
    });
    expect(earlyRes.summary.validFrom).toBeUndefined();
    const rawEarly = core.Transaction.fromCbor(core.TxCBOR(earlyRes.cbor));
    expect(rawEarly.toCore().body.requiredExtraSignatures).toEqual(selected);
  });

  it("rejects a mismatched reference script UTxO", async () => {
    const terms = workedExampleTerms();
    const live = makeLiveCampaign(
      { terms, positions: [], evidence: [] },
      terms.reserve,
    );
    const badRef: UTxO = {
      ...REF_SCRIPT_UTXO,
      output: {
        ...REF_SCRIPT_UTXO.output,
        scriptHash: "00".repeat(28),
      },
    };
    await expect(
      buildContributeTx({
        provider: makeMockProvider(),
        network: "preprod",
        protocol: PROTOCOL,
        payer: makePayerSnapshot(keyAddr("06")),
        builder: makeOfflineBuilder(),
        referenceScriptUtxo: badRef,
        live,
        units: 10,
        now: NOW_MS,
      }),
    ).rejects.toThrow(/does not match campaign script hash/i);
  });
});

describe("minimal cosigning helpers", () => {
  async function freshWallet(): Promise<{
    wallet: MeshWallet;
    address: string;
    keyHash: string;
  }> {
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const wallet = new MeshWallet({
      networkId: 0,
      key: { type: "mnemonic", words },
    });
    await wallet.init();
    const address = await wallet.getChangeAddress();
    const keyHash = deserializeAddress(address).pubKeyHash.toLowerCase();
    return { wallet, address, keyHash };
  }

  it("requires the fee payer to sign before sharing a newly built transaction", async () => {
    const payer = await freshWallet();
    const snapshot = makePayerSnapshot(payer.address);
    const built = await makeOfflineBuilder().build([
      output({ address: payer.address, value: { lovelace: 2_000_000n } }),
    ], { payer: snapshot });
    await expect(acceptFeePayerWitness(built, "a0")).rejects.toThrow(/fee payer/);
    const signed = await acceptFeePayerWitness(built, await payer.wallet.signTxWitnesses(built.tx));
    expect(core.withoutKeyWitnesses(signed)).toBe(core.withoutKeyWitnesses(built.tx));
    expect(built.missing).toEqual([]);
  });

  it("collects 2-of-3 cosignatures via fromCbor, tracks missingApprovers, and rejects is_valid = false", async () => {
    const w1 = await freshWallet();
    const w2 = await freshWallet();
    const w3 = await freshWallet();

    const terms = workedExampleTerms({
      approvers: [w1.keyHash, w2.keyHash, w3.keyHash],
      quorum: 2,
    });
    const funded: Campaign = {
      terms,
      positions: [
        { refundTo: keyAddr("06"), units: 25 },
        { refundTo: keyAddr("07"), units: 75 },
      ],
      evidence: [],
    };
    const live = makeLiveCampaign(funded, terms.reserve + 1_000_000_000n);
    const payerSnapshot = makePayerSnapshot(w1.address);
    const provider = makeMockProvider({ [PROTOCOL.address]: [REF_SCRIPT_UTXO] });

    const pay = await buildPayTx({
      provider,
      network: "preprod",
      protocol: PROTOCOL,
      payer: payerSnapshot,
      builder: makeOfflineBuilder(),
      live,
      evidence: "signed-delivery",
      approvers: [w1.keyHash, w2.keyHash],
      now: FUNDING_DEADLINE + 1_000,
    });

    // Approver 1 signs partially.
    const step1 = await addCosignature({ tx: pay.built, signer: w1.wallet });
    expect(step1.complete).toBe(false);
    expect(step1.txHash).toBe(pay.txHash);
    expect(
      await missingApprovers({ tx: step1.cbor, approvers: terms.approvers }),
    ).toEqual({
      required: [w1.keyHash, w2.keyHash],
      signed: [w1.keyHash],
      missing: [w2.keyHash],
    });

    // Incomplete tx cannot be submitted.
    await expect(
      submitSignedTx({ tx: step1.built, submitter: provider }),
    ).rejects.toThrow(/missing required signatures/i);

    // Approver 2 cannot blind-sign raw CBOR without inspection or expectedTxHash.
    const knownUtxos = [live.utxo, REF_SCRIPT_UTXO, ...payerSnapshot.utxos];
    await expect(
      addCosignature({
        tx: step1.cbor,
        signer: w2.wallet,
        network: "preprod",
        knownUtxos,
      }),
    ).rejects.toThrow(/blind-sign/i);

    await expect(
      addCosignature({
        tx: step1.cbor,
        signer: w2.wallet,
        expectedTxHash: "00".repeat(32),
        network: "preprod",
        knownUtxos,
      }),
    ).rejects.toThrow(/does not match expectedTxHash/i);

    // Approver 2 cosigns from raw CBOR using offline knownUtxos and verified txHash.
    const step2 = await addCosignature({
      tx: step1.cbor,
      signer: w2.wallet,
      expectedTxHash: pay.txHash,
      network: "preprod",
      knownUtxos,
    });
    expect(step2.complete).toBe(true);
    expect(step2.txHash).toBe(pay.txHash);
    expect(step2.missing).toEqual([]);
    expect(
      await missingApprovers({ tx: step2.cbor, approvers: terms.approvers }),
    ).toEqual({
      required: [w1.keyHash, w2.keyHash],
      signed: [w1.keyHash, w2.keyHash],
      missing: [],
    });

    // Submitting complete tx succeeds and returns txHash.
    const submittedHash = await submitSignedTx({
      tx: step2.built,
      submitter: provider,
    });
    expect(submittedHash).toBe(pay.txHash);
    expect(provider.submitTx).toHaveBeenCalledTimes(1);

    // Flip `is_valid` from true (0xf5) to false (0xf4) in the top-level CBOR
    // array `[body, witnessSet, isValid, auxiliaryData]` without touching body.
    expect(step2.cbor.endsWith("f5f6")).toBe(true);
    const tamperedCbor = `${step2.cbor.slice(0, -4)}f4f6`;
    expect(core.Transaction.fromCbor(core.TxCBOR(tamperedCbor)).isValid()).toBe(false);

    await expect(
      missingApprovers({ tx: tamperedCbor, approvers: terms.approvers }),
    ).rejects.toThrow(/is_valid = false/i);
    await expect(
      addCosignature({
        tx: tamperedCbor,
        signer: w2.wallet,
        network: "preprod",
        knownUtxos,
      }),
    ).rejects.toThrow(/is_valid = false/i);
    await expect(
      submitSignedTx({ tx: tamperedCbor, submitter: provider }),
    ).rejects.toThrow(/is_valid = false/i);
  });

  it("caps early-refund validity end at dueAt and rejects early refund once due", async () => {
    const w1 = await freshWallet();
    const w2 = await freshWallet();
    const w3 = await freshWallet();
    const terms = workedExampleTerms({
      approvers: [w1.keyHash, w2.keyHash, w3.keyHash],
      quorum: 2,
    });
    const funded: Campaign = {
      terms,
      positions: [
        { refundTo: keyAddr("06"), units: 25 },
        { refundTo: keyAddr("07"), units: 75 },
      ],
      evidence: [],
    };
    const live = makeLiveCampaign(funded, terms.reserve + 1_000_000_000n);
    const payerSnapshot = makePayerSnapshot(w1.address);
    const provider = makeMockProvider({ [PROTOCOL.address]: [REF_SCRIPT_UTXO] });
    const dueAt = terms.milestones[0]!.deadline;

    // 10 minutes before deadline with a 6-hour cosignTtlMs -> capped at <= dueAt.
    const early = await buildRefundTx({
      protocol: PROTOCOL,
      network: "preprod",
      provider,
      payer: payerSnapshot,
      builder: makeOfflineBuilder(),
      live,
      approvers: [w1.keyHash, w2.keyHash],
      now: dueAt - 10 * 60_000,
      cosignTtlMs: 6 * 60 * 60_000,
    });
    expect(early.summary.validUntil).toBeDefined();
    expect(early.summary.validUntil!).toBeLessThanOrEqual(dueAt);
    expect(early.summary.validUntil!).toBeGreaterThan(dueAt - 10 * 60_000);

    // At or past deadline -> refuse early refund (must use public due refund).
    await expect(
      buildRefundTx({
        protocol: PROTOCOL,
        network: "preprod",
        provider,
        payer: payerSnapshot,
        builder: makeOfflineBuilder(),
        live,
        approvers: [w1.keyHash, w2.keyHash],
        now: dueAt,
      }),
    ).rejects.toThrow(/already passed/i);
  });
});

describe("Campaign network clock", () => {
  it("rejects a missing slot or time before deriving devnet validity bounds", async () => {
    for (const block of [{ slot: null, time: 100 }, { slot: 4, time: null }]) {
      const provider = { get: async (path: string) => path === "genesis" ? {} : block };
      await expect(resolveCampaignNetwork("devnet", provider)).rejects.toThrow(/slot timing/);
    }
  });
});
