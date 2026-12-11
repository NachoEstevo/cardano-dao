import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  type BuiltTx,
  core,
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
  guard,
  type IFetcher,
  output,
  pubKeyAddress,
  serializeAddressObj,
  TxBuilder,
  type UTxO,
} from "@meshsdk/core";
import { describe, expect, it, vi } from "vitest";

import type { Blueprint } from "./blueprint.js";
import {
  applyContribution,
  applyPayment,
  type Campaign,
  campaignBalance,
  campaignPrice,
  paymentSplit,
  refundAmounts,
  type Rules,
  validateTerms,
} from "./campaign.js";
import {
  formatAda,
  formatBps,
  formatCampaignDetail,
  formatCampaignList,
  formatCliError,
  formatCosignInspection,
  formatDeployOutputs,
  formatPartialTxInspection,
  formatProviderLabel,
  formatTxSummary,
  formatUsage,
  inspectPartialTx,
  parseCliArgs,
  parseTermsFileContent,
  parseTxPayload,
  runDeploy,
  serializeTxPayload,
} from "./cli-format.js";
import { loadEnv, loadReadOnlyEnv, redactSecrets } from "./node.js";
import {
  type LiveCampaign,
  resolveCampaignProtocol,
} from "./protocol.js";
import {
  defaultRules,
  type SettingsDeployment,
  settingsRefFor,
} from "./settings.js";

function keyAddr(fill: string, stakeFill = "99"): string {
  return serializeAddressObj(pubKeyAddress(fill.repeat(28), stakeFill.repeat(28)), 0);
}

const EXAMPLE_PATH = fileURLToPath(
  new URL("../examples/epoch-reports.json", import.meta.url),
);

const ALWAYS_SUCCEEDS_BLUEPRINT: Blueprint = {
  validators: [
    {
      title: "campaign.campaign.spend",
      compiledCode: "46010100222499",
    },
  ],
};

const DUMMY_CAMPAIGN_ID = "ab".repeat(32);
const APPROVER_1 = "aa".repeat(28);
const APPROVER_2 = "bb".repeat(28);
const APPROVER_3 = "cc".repeat(28);
const DEV_ADDR = keyAddr("11");
const SPONSOR_ADDR = keyAddr("22");
const FEE_ADDR = keyAddr("33");
const ANA_ADDR = keyAddr("44");
const BRUNO_ADDR = keyAddr("55");

const PREPROD_PARAMS = {
  ...DEFAULT_PROTOCOL_PARAMETERS,
  costModels: {
    PlutusV1: DEFAULT_V1_COST_MODEL_LIST,
    PlutusV2: DEFAULT_V2_COST_MODEL_LIST,
    PlutusV3: DEFAULT_V3_COST_MODEL_LIST,
  },
};

function makeAnaBrunoCampaign(options: { paidFirst?: boolean } = {}): LiveCampaign {
  const fundingDeadline = Date.UTC(2026, 11, 20, 18, 0, 0);
  const m1Deadline = Date.UTC(2026, 11, 27, 18, 0, 0);
  const m2Deadline = Date.UTC(2027, 0, 3, 18, 0, 0);

  let campaign: Campaign = {
    terms: {
      title: "Epoch Reports",
      brief: "Community CSV exporter for stake pool epochs.",
      developer: DEV_ADDR,
      sponsor: SPONSOR_ADDR,
      reserve: 10_000_000n,
      approvers: [APPROVER_1, APPROVER_2, APPROVER_3],
      quorum: 2,
      goal: 100,
      minimum: 2,
      fundingDeadline,
      milestones: [
        { unitPrice: 3_000_000n, deadline: m1Deadline },
        { unitPrice: 7_000_000n, deadline: m2Deadline },
      ],
      fee: 200,
      feeTo: FEE_ADDR,
    },
    positions: [],
    evidence: [],
  };
  campaign = applyContribution(campaign, ANA_ADDR, 25);
  campaign = applyContribution(campaign, BRUNO_ADDR, 75);
  if (options.paidFirst) {
    campaign = applyPayment(campaign, "v1.0.0 CSV exporter verified").campaign;
  }

  const lovelace = campaignBalance(campaign);
  const utxo: UTxO = {
    input: { txHash: "12".repeat(32), outputIndex: 0 },
    output: {
      address: keyAddr("77"),
      amount: [
        { unit: "lovelace", quantity: lovelace.toString() },
        { unit: "dd".repeat(28) + DUMMY_CAMPAIGN_ID, quantity: "1" },
      ],
    },
  };

  return {
    id: DUMMY_CAMPAIGN_ID,
    unit: "dd".repeat(28) + DUMMY_CAMPAIGN_ID,
    utxo,
    lovelace,
    campaign,
  };
}

function flipTxIsValidToFalse(cborHex: string): string {
  // Top-level Cardano tx CBOR array: [body, witness_set, is_valid, aux_data].
  // Flip `0xf5` (CBOR true) immediately before trailing `0xf6` (null aux_data).
  const lower = cborHex.toLowerCase();
  expect(lower.endsWith("f5f6")).toBe(true);
  return `${lower.slice(0, -4)}f4f6`;
}

// ------------------------- 1. CLI argument parsing ---------------------------

describe("parseCliArgs", () => {
  it("parses read-only, help, and legacy settings commands", () => {
    expect(parseCliArgs([])).toEqual({ kind: "status" });
    expect(parseCliArgs(["status"])).toEqual({ kind: "status" });
    expect(parseCliArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseCliArgs(["-h"])).toEqual({ kind: "help" });
    expect(parseCliArgs(["campaigns"])).toEqual({ kind: "list" });
    expect(parseCliArgs(["list"])).toEqual({ kind: "list" });
    expect(parseCliArgs(["campaign", DUMMY_CAMPAIGN_ID])).toEqual({
      kind: "show",
      id: DUMMY_CAMPAIGN_ID,
    });
    expect(parseCliArgs(["show", DUMMY_CAMPAIGN_ID])).toEqual({
      kind: "show",
      id: DUMMY_CAMPAIGN_ID,
    });
    expect(parseCliArgs(["settings-init", "300000"])).toEqual({
      kind: "settings-init",
      delay: 300_000,
    });
    expect(parseCliArgs(["settings-apply"])).toEqual({ kind: "settings-apply" });
    expect(parseCliArgs(["settings-propose", "--fee", "150"])).toEqual({
      kind: "settings-propose",
      args: ["--fee", "150"],
    });
    expect(parseCliArgs(["settings-set", "--open", "false"])).toEqual({
      kind: "settings-set",
      args: ["--open", "false"],
    });
  });

  it("parses transaction and deploy commands with flags in any position", () => {
    expect(parseCliArgs(["create", "examples/epoch-reports.json", "--yes"])).toEqual({
      kind: "create",
      file: "examples/epoch-reports.json",
      yes: true,
    });

    expect(
      parseCliArgs([
        "contribute",
        DUMMY_CAMPAIGN_ID,
        "25",
        "--refund-to",
        ANA_ADDR,
        "-y",
      ]),
    ).toEqual({
      kind: "contribute",
      id: DUMMY_CAMPAIGN_ID,
      units: 25,
      refundTo: ANA_ADDR,
      yes: true,
    });

    expect(
      parseCliArgs([
        "pay",
        DUMMY_CAMPAIGN_ID,
        "v1.0.0 release",
        "--approvers",
        `${APPROVER_1.toUpperCase()},${APPROVER_2}`,
        "--out",
        "pay.json",
      ]),
    ).toEqual({
      kind: "pay",
      id: DUMMY_CAMPAIGN_ID,
      evidence: "v1.0.0 release",
      approvers: [APPROVER_1, APPROVER_2],
      out: "pay.json",
      yes: false,
    });

    expect(parseCliArgs(["sign", "pay.json", "--out", "pay-2.json", "--yes"])).toEqual({
      kind: "sign",
      file: "pay.json",
      out: "pay-2.json",
      yes: true,
    });

    expect(parseCliArgs(["submit", "pay-2.json", "--yes"])).toEqual({
      kind: "submit",
      file: "pay-2.json",
      yes: true,
    });

    expect(parseCliArgs(["refund", DUMMY_CAMPAIGN_ID])).toEqual({
      kind: "refund",
      id: DUMMY_CAMPAIGN_ID,
      early: false,
      approvers: undefined,
      out: undefined,
      yes: false,
    });

    expect(
      parseCliArgs([
        "refund",
        DUMMY_CAMPAIGN_ID,
        "--approvers",
        `${APPROVER_1},${APPROVER_3}`,
        "--out",
        "early-refund.json",
      ]),
    ).toEqual({
      kind: "refund",
      id: DUMMY_CAMPAIGN_ID,
      early: true,
      approvers: [APPROVER_1, APPROVER_3],
      out: "early-refund.json",
      yes: false,
    });

    expect(
      parseCliArgs([
        "deploy",
        "--fee",
        "200",
        "--min-quorum",
        "2",
        "--max-contributors",
        "50",
        "--fee-to",
        FEE_ADDR,
        "--delay",
        "300000",
        "--yes",
      ]),
    ).toEqual({
      kind: "deploy",
      fee: 200,
      minQuorum: 2,
      maxContributors: 50,
      feeTo: FEE_ADDR,
      delay: 300_000,
      yes: true,
    });
  });

  it("rejects unknown commands, bad flags, and invalid integers", () => {
    expect(() => parseCliArgs(["unknown-cmd"])).toThrow(/Unknown command/);
    expect(() => parseCliArgs(["create"])).toThrow(/usage: create/);
    expect(() => parseCliArgs(["contribute", DUMMY_CAMPAIGN_ID, "0"])).toThrow(
      /positive integer/,
    );
    expect(() => parseCliArgs(["contribute", DUMMY_CAMPAIGN_ID, "1.5"])).toThrow(
      /non-negative integer/,
    );
    expect(() =>
      parseCliArgs(["pay", DUMMY_CAMPAIGN_ID, "ev", "--approvers", "not-a-hash"]),
    ).toThrow(/56 hex/);
    expect(() => parseCliArgs(["deploy", "--fee", "-10"])).toThrow(/Missing value|non-negative/);
    expect(() => parseCliArgs(["deploy", "--bogus"])).toThrow(/Unknown option/);
    expect(formatUsage()).toContain("no MNEMONIC required");
  });
});

// ------------------ 2. Terms JSON parsing & example file ---------------------

describe("parseTermsFileContent and examples/epoch-reports.json", () => {
  it("parses and validates off-chain/examples/epoch-reports.json against Preprod rules", () => {
    const raw = readFileSync(EXAMPLE_PATH, "utf-8");
    const parsed = parseTermsFileContent(raw, { defaultSponsor: SPONSOR_ADDR });
    expect(parsed.goal).toBe(100);
    expect(parsed.minimum).toBe(2);
    expect(parsed.quorum).toBe(2);
    expect(parsed.approvers).toHaveLength(3);
    expect(parsed.milestones).toHaveLength(2);
    expect(parsed.milestones[0]!.unitPrice).toBe(3_000_000n);
    expect(parsed.milestones[1]!.unitPrice).toBe(7_000_000n);

    const rules: Rules = {
      open: true,
      minQuorum: 2,
      maxContributors: 50,
      fee: 200,
      feeTo: FEE_ADDR,
    };
    const fullTerms = {
      ...parsed,
      reserve: 10_000_000n,
      fee: rules.fee,
      feeTo: rules.feeTo,
    };
    const now = Date.UTC(2026, 11, 11, 12, 0, 0);
    const errors = validateTerms(fullTerms, rules, {
      start: now,
      end: now + 60_000,
    });
    expect(errors).toEqual([]);
    expect(campaignPrice(fullTerms)).toBe(10_000_000n);

    // Worked example verification (Ana 25u + Bruno 75u, 2% fee)
    let c: Campaign = { terms: fullTerms, positions: [], evidence: [] };
    c = applyContribution(c, ANA_ADDR, 25);
    c = applyContribution(c, BRUNO_ADDR, 75);
    const split1 = paymentSplit(c)!;
    expect(split1.developer).toBe(294_000_000n);
    expect(split1.fee).toBe(6_000_000n);

    const afterM1 = applyPayment(c, "milestone-1-csv-cli").campaign;
    const refunds = refundAmounts(afterM1);
    expect(refunds).toEqual([
      { refundTo: ANA_ADDR, lovelace: 175_000_000n },
      { refundTo: BRUNO_ADDR, lovelace: 525_000_000n },
    ]);
  });

  it("rejects malformed JSON, missing timezone, bad addresses, and bad lovelace", () => {
    expect(() => parseTermsFileContent("{not json")).toThrow(/Invalid JSON/);
    expect(() => parseTermsFileContent("[]")).toThrow(/JSON object/);

    const valid = JSON.parse(readFileSync(EXAMPLE_PATH, "utf-8")) as Record<
      string,
      unknown
    >;

    // Missing sponsor with no defaultSponsor fails clearly
    expect(() => parseTermsFileContent(JSON.stringify(valid))).toThrow(/sponsor/);

    // Naive ISO timestamp without timezone fails
    expect(() =>
      parseTermsFileContent(
        JSON.stringify({ ...valid, fundingDeadline: "2026-12-20T18:00:00" }),
        { defaultSponsor: SPONSOR_ADDR },
      ),
    ).toThrow(/ISO-8601 UTC/);

    // Bad developer address fails
    expect(() =>
      parseTermsFileContent(
        JSON.stringify({ ...valid, developer: "not-a-bech32-address" }),
        { defaultSponsor: SPONSOR_ADDR },
      ),
    ).toThrow(/developer/);

    // Non-integer lovelace fails
    expect(() =>
      parseTermsFileContent(
        JSON.stringify({
          ...valid,
          milestones: [{ unitPriceLovelace: 3.5, deadline: "2026-12-27T18:00:00Z" }],
        }),
        { defaultSponsor: SPONSOR_ADDR },
      ),
    ).toThrow(/unitPriceLovelace/);
  });
});

// ------------------ 3. Plain-English formatters ------------------------------

describe("plain-English campaign and transaction formatters", () => {
  it("formats ADA and bps exactly without float drift", () => {
    expect(formatAda(0n)).toBe("0 ADA");
    expect(formatAda(1_000_000n)).toBe("1 ADA");
    expect(formatAda(1_500_000n)).toBe("1.5 ADA");
    expect(formatAda(174_961n)).toBe("0.174961 ADA");
    expect(formatAda(294_000_000n)).toBe("294 ADA");
    expect(formatBps(200)).toBe("2% (200 bps)");
    expect(formatBps(250)).toBe("2.5% (250 bps)");
  });

  it("formats campaign list and full campaign detail with Pay and Refund breakdowns", () => {
    expect(formatCampaignList([], Date.UTC(2026, 11, 15))).toBe(
      "No live campaigns found.",
    );

    const beforeM1 = makeAnaBrunoCampaign({ paidFirst: false });
    const listText = formatCampaignList([beforeM1], Date.UTC(2026, 11, 21, 0, 0, 0));
    expect(listText).toContain(DUMMY_CAMPAIGN_ID);
    expect(listText).toContain("Epoch Reports");
    expect(listText).toContain("100/100 units");
    expect(listText).toContain("10 ADA/unit");
    expect(listText).toContain("0/2 paid");
    expect(listText).toContain("UTC");

    const detailBefore = formatCampaignDetail(
      beforeM1,
      Date.UTC(2026, 11, 21, 0, 0, 0),
    );
    expect(detailBefore).toContain("Approvers (2 of 3 required):");
    expect(detailBefore).toContain("Developer receives: 294 ADA");
    expect(detailBefore).toContain("Protocol fee:       6 ADA");
    expect(detailBefore).toContain("Output 0 (sponsor): 10 ADA");
    expect(detailBefore).toContain(`Output 1 (contrib):  250 ADA -> ${ANA_ADDR}`);
    expect(detailBefore).toContain(`Output 2 (contrib):  750 ADA -> ${BRUNO_ADDR}`);

    const afterM1Expired = makeAnaBrunoCampaign({ paidFirst: true });
    const detailDue = formatCampaignDetail(
      afterM1Expired,
      Date.UTC(2027, 0, 4, 0, 0, 0),
    );
    expect(detailDue).toContain("Refund due (milestone expired)");
    expect(detailDue).toContain("PAID (evidence: \"v1.0.0 CSV exporter verified\")");
    expect(detailDue).toContain("Anyone can submit Refund");
    expect(detailDue).toContain(`Output 1 (contrib):  175 ADA -> ${ANA_ADDR}`);
    expect(detailDue).toContain(`Output 2 (contrib):  525 ADA -> ${BRUNO_ADDR}`);
    expect(detailDue).toContain("Protocol fee:       0 ADA (never charged on refunds)");
  });

  it("formats plain-English transaction summaries", () => {
    const summaryText = formatTxSummary(
      {
        action: "pay",
        campaignId: DUMMY_CAMPAIGN_ID,
        recipients: [
          { role: "campaign", address: keyAddr("77"), lovelace: 710_000_000n },
          { role: "developer", address: DEV_ADDR, lovelace: 294_000_000n },
          { role: "protocolFee", address: FEE_ADDR, lovelace: 6_000_000n },
        ],
        fee: 267_737n,
        nextCampaign: null,
        closed: false,
        requiredSigners: [APPROVER_1, APPROVER_2],
        validUntil: Date.UTC(2026, 11, 27, 18, 0, 0),
      },
      { title: "Epoch Reports", evidence: "v1.0.0" },
    );

    expect(summaryText).toContain("Transaction summary: Pay milestone");
    expect(summaryText).toContain("Output 0 (campaign output): 710 ADA");
    expect(summaryText).toContain("Output 1 (developer payment): 294 ADA");
    expect(summaryText).toContain("Output 2 (protocol fee): 6 ADA");
    expect(summaryText).toContain("Network fee:      0.267737 ADA");
    expect(summaryText).toContain(`${APPROVER_1}, ${APPROVER_2}`);
    expect(summaryText).toContain("2026-12-27 18:00:00 UTC");
  });
});

// ------------------ 4. Partial-tx exchange payload & inspection --------------

describe("partial-tx JSON exchange payload and inspection", () => {
  async function buildRealSampleTx(): Promise<{ built: BuiltTx; builder: TxBuilder }> {
    const payerUtxo: UTxO = {
      input: { txHash: "ef".repeat(32), outputIndex: 0 },
      output: {
        address: SPONSOR_ADDR,
        amount: [{ unit: "lovelace", quantity: "50000000" }],
      },
    };
    const fakeFetcher: IFetcher = {
      fetchAccountInfo: vi.fn(),
      fetchAddressUTxOs: vi.fn().mockResolvedValue([payerUtxo]),
      fetchAssetAddresses: vi.fn(),
      fetchAssetMetadata: vi.fn(),
      fetchBlockInfo: vi.fn(),
      fetchCollectionAssets: vi.fn(),
      fetchProtocolParameters: vi.fn().mockResolvedValue(PREPROD_PARAMS),
      fetchTxInfo: vi.fn(),
      fetchUTxOs: vi.fn().mockResolvedValue([payerUtxo]),
      fetchGovernanceProposal: vi.fn(),
      get: vi.fn(),
    };
    const builder = new TxBuilder({ network: "preprod", provider: fakeFetcher });
    const built = await builder.build(
      [
        output({ address: DEV_ADDR, value: { lovelace: 10_000_000n } }),
        guard.pubKey({ keyHash: APPROVER_1 }),
        guard.pubKey({ keyHash: APPROVER_2 }),
      ],
      {
        payer: {
          changeAddress: SPONSOR_ADDR,
          utxos: [payerUtxo],
        },
      },
    );
    return { built, builder };
  }

  it("serializes, parses, and inspects a valid partial tx and rejects is_valid = false", async () => {
    const { built, builder } = await buildRealSampleTx();
    const rawJson = serializeTxPayload({
      v: 1,
      network: "preprod",
      cbor: built.tx,
    });
    const parsed = parseTxPayload(rawJson);
    expect(parsed).toEqual({
      v: 1,
      network: "preprod",
      cbor: built.tx.toLowerCase(),
    });

    // Bare CBOR hex also accepted
    const bare = parseTxPayload(built.tx);
    expect(bare.network).toBeUndefined();
    expect(bare.cbor).toBe(built.tx.toLowerCase());

    // Tampered is_valid = false MUST be rejected
    const tamperedCbor = flipTxIsValidToFalse(built.tx);
    expect(core.Transaction.fromCbor(core.TxCBOR(tamperedCbor)).isValid()).toBe(false);
    expect(() =>
      parseTxPayload(
        JSON.stringify({ v: 1, network: "preprod", cbor: tamperedCbor }),
      ),
    ).toThrow(/is_valid = false/);

    // Rejects unsupported version and malformed payloads
    expect(() =>
      parseTxPayload(JSON.stringify({ v: 2, network: "preprod", cbor: built.tx })),
    ).toThrow(/Unsupported transaction payload version/);
    expect(() => parseTxPayload("not-hex-at-all")).toThrow(/even-length hex/);

    // Inspect decoded tx details
    const loaded = await builder.fromCbor(parsed.cbor);
    const inspection = await inspectPartialTx({
      cbor: parsed.cbor,
      built: loaded,
      network: "preprod",
      myKeyHash: "22".repeat(28),
    });
    expect(inspection.txHash).toBe(built.txHash);
    expect(inspection.isValid).toBe(true);
    expect(inspection.requiredSigners).toContain(APPROVER_1);
    expect(inspection.requiredSigners).toContain(APPROVER_2);
    expect(inspection.missingSigners.length).toBeGreaterThanOrEqual(2);
    expect(inspection.spendsMyWalletUtxo).toBe(true);

    const rendered = formatPartialTxInspection(inspection);
    expect(rendered).toContain("is_valid flag:    true (safe)");
    expect(rendered).toContain("spends an input or collateral from your wallet");

    // Strict cosign envelope rejects unexpected extra keys on preprod/devnet
    expect(() =>
      parseTxPayload(
        JSON.stringify({ v: 1, network: "preprod", cbor: built.tx, extra: true }),
      ),
    ).toThrow(/exact keys v, network, and cbor/);
  });

  it("formats independent inspectCosignTx reports for passing and failing payloads", () => {
    const passingText = formatCosignInspection(
      {
        ok: true,
        issues: [],
        action: "pay",
        txHash: "ab".repeat(32),
        fee: 267_737n,
        validFrom: null,
        validUntil: Date.UTC(2026, 11, 27, 18, 0, 0),
        closesCampaign: false,
        milestoneIndex: 0,
        evidence: "milestone-1-report",
        payouts: {
          developer: { address: DEV_ADDR, lovelace: 294_000_000n },
          protocolFee: { address: FEE_ADDR, lovelace: 6_000_000n },
          sponsorReserve: null,
          refunds: [],
        },
        requiredApprovers: [APPROVER_1, APPROVER_2],
        signedApprovers: [APPROVER_1],
        missingApprovers: [APPROVER_2],
        verifiedSigners: [APPROVER_1],
        quorumMet: false,
        spendsApproverInputs: false,
      },
      { campaignId: DUMMY_CAMPAIGN_ID, title: "Epoch Reports", network: "devnet" },
    );
    expect(passingText).toContain("Verification:     PASSED");
    expect(passingText).toContain("Pay milestone 1");
    expect(passingText).toContain('Evidence:         "milestone-1-report"');
    expect(passingText).toContain(`Developer:       294 ADA -> ${DEV_ADDR}`);
    expect(passingText).toContain(`Protocol fee:    6 ADA -> ${FEE_ADDR}`);
    expect(passingText).toContain("Quorum:           NOT YET MET");

    const failingText = formatCosignInspection({
      ok: false,
      issues: ["Output 1 (developer payout) pays wrong address."],
      action: "pay",
      txHash: "cd".repeat(32),
      fee: 250_000n,
      validFrom: null,
      validUntil: null,
      closesCampaign: false,
      milestoneIndex: 0,
      evidence: "bad",
      payouts: {
        developer: null,
        protocolFee: null,
        sponsorReserve: null,
        refunds: [],
      },
      requiredApprovers: [APPROVER_1, APPROVER_2],
      signedApprovers: [],
      missingApprovers: [APPROVER_1, APPROVER_2],
      verifiedSigners: [],
      quorumMet: false,
      spendsApproverInputs: true,
    });
    expect(failingText).toContain("Verification:     FAILED (1 issue(s))");
    expect(failingText).toContain("Output 1 (developer payout) pays wrong address.");
    expect(failingText).toContain("spends an input or collateral belonging to your wallet");
  });
});

// ------------------ 5. Error formatting, read-only env, secret redaction -----

describe("error formatting, secret redaction, and read-only env loading", () => {
  it("redacts Demeter API keys in error messages and provider labels", () => {
    const hostKey = "fake-provider-host-token";
    const leaked = `getaddrinfo ENOTFOUND ${hostKey}.cardano-preprod.blockfrost-m1.demeter.run`;
    const fullUrl = `fetch failed: https://${hostKey}.cardano-preprod.blockfrost-m1.demeter.run/api/v0/blocks/latest`;

    expect(redactSecrets(fullUrl)).not.toContain(hostKey);
    expect(redactSecrets(fullUrl)).toContain("<REDACTED>");
    expect(formatCliError(new Error(fullUrl))).toContain("Provider error:");
    expect(formatCliError(new Error(fullUrl))).not.toContain(hostKey);
    expect(formatCliError(new Error(leaked))).toContain("Provider error:");
    expect(formatCliError(new Error(leaked))).not.toContain(hostKey);

    expect(
      formatProviderLabel(
        {
          kind: "blockfrost",
          url: `https://${hostKey}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`,
        },
        "preprod",
      ),
    ).toBe("demeter (preprod)");
  });

  it("classifies insufficient funds, expired deadlines, and provider auth errors", () => {
    expect(formatCliError(new Error("Not enough ADA to cover min UTxO"))).toContain(
      "Insufficient funds or collateral:",
    );
    expect(
      formatCliError(new Error("Funding deadline has passed; contributions are closed.")),
    ).toContain("Deadline or validity window error:");
    expect(formatCliError(new Error("Request failed with status code 401"))).toContain(
      "authentication failed",
    );
  });

  it("allows read-only env loading without MNEMONIC while full loadEnv requires it", () => {
    const saved = {
      CARDANO_NETWORK: process.env.CARDANO_NETWORK,
      INDEXER_URL: process.env.INDEXER_URL,
      DEMETER_API_KEY: process.env.DEMETER_API_KEY,
      MNEMONIC: process.env.MNEMONIC,
    };
    try {
      process.env.CARDANO_NETWORK = "preprod";
      process.env.INDEXER_URL = "http://localhost:8080/api/v1/";
      delete process.env.DEMETER_API_KEY;
      delete process.env.MNEMONIC;

      const ro = loadReadOnlyEnv([]);
      expect(ro.ok).toBe(true);
      if (ro.ok) {
        expect(ro.env.network).toBe("preprod");
        expect(ro.env.provider.kind).toBe("yaci");
      }

      const full = loadEnv([]);
      expect(full.ok).toBe(false);
      if (!full.ok) {
        expect(full.missing).toEqual(["MNEMONIC"]);
      }
    } finally {
      for (const [key, val] of Object.entries(saved)) {
        if (val === undefined) delete process.env[key];
        else process.env[key] = val;
      }
    }
  });
});

// ------------------ 6. Deploy idempotency ------------------------------------

describe("runDeploy idempotency and output artifacts", () => {
  const existingDeployment: SettingsDeployment = {
    seedUtxo: { txHash: "11".repeat(32), outputIndex: 0 },
    authKeyHash: "22".repeat(28),
    applyDelay: 0,
  };
  const settingsRef = settingsRefFor(existingDeployment, 0);
  const protocol = resolveCampaignProtocol({
    settings: settingsRef,
    networkId: 0,
    blueprint: ALWAYS_SUCCEEDS_BLUEPRINT,
  });

  const fakeBuilt = (txHash: string, fee = 200_000n) =>
    ({ txHash, fee }) as unknown as BuiltTx;

  const liveSettingsUtxo: UTxO = {
    input: { txHash: "33".repeat(32), outputIndex: 0 },
    output: {
      address: settingsRef.address,
      amount: [
        { unit: "lovelace", quantity: "3000000" },
        { unit: settingsRef.policyId + settingsRef.tokenName, quantity: "1" },
      ],
    },
  };

  const liveRefScriptUtxo: UTxO = {
    input: { txHash: "44".repeat(32), outputIndex: 0 },
    output: {
      address: protocol.address,
      amount: [{ unit: "lovelace", quantity: "28000000" }],
      scriptHash: protocol.scriptHash,
    },
  };

  it("launches Settings and publishes reference script when neither exists", async () => {
    const launchSettings = vi.fn().mockResolvedValue({
      built: fakeBuilt("aa".repeat(32)),
      deployment: existingDeployment,
      rules: defaultRules(FEE_ADDR),
    });
    const saveDeployment = vi.fn();
    const buildPublishScript = vi.fn().mockResolvedValue({
      built: fakeBuilt("bb".repeat(32)),
      cbor: "80",
      txHash: "bb".repeat(32),
      summary: {
        action: "publishScript",
        recipients: [
          { role: "referenceScript", address: protocol.address, lovelace: 28_000_000n },
        ],
        fee: 200_000n,
        nextCampaign: null,
        closed: false,
        requiredSigners: ["22".repeat(28)],
      },
    });
    const confirmAndSubmit = vi
      .fn()
      .mockResolvedValueOnce("aa".repeat(32))
      .mockResolvedValueOnce("bb".repeat(32));

    const result = await runDeploy({
      network: "preprod",
      networkId: 0,
      walletAddress: SPONSOR_ADDR,
      requestedRules: defaultRules(FEE_ADDR),
      applyDelay: 0,
      existingDeployment: null,
      findSettingsUtxo: vi.fn().mockResolvedValue(undefined),
      launchSettings,
      saveDeployment,
      resolveProtocol: () => protocol,
      findReferenceScript: vi.fn().mockResolvedValue(null),
      buildPublishScript,
      confirmAndSubmit,
      log: vi.fn(),
    });

    expect(launchSettings).toHaveBeenCalledTimes(1);
    expect(saveDeployment).toHaveBeenCalledTimes(1);
    expect(buildPublishScript).toHaveBeenCalledTimes(1);
    expect(confirmAndSubmit).toHaveBeenCalledTimes(2);
    expect(result.settingsReused).toBe(false);
    expect(result.referenceScriptReused).toBe(false);
    expect(result.settingsDeployTx).toBe("aa".repeat(32));
    expect(result.referenceScript).toEqual({ txHash: "bb".repeat(32), outputIndex: 0 });
    expect(result.tsBlock).toContain(`scriptHash: "${protocol.scriptHash}"`);
    expect(result.readmeRows).toContain(`\`${protocol.scriptHash}\``);
    expect(result.readmeRows).toContain(`\`${settingsRef.policyId}\``);
  });

  it("resumes halfway without duplicating Settings when Settings is already live", async () => {
    const launchSettings = vi.fn();
    const saveDeployment = vi.fn();
    const buildPublishScript = vi.fn().mockResolvedValue({
      built: fakeBuilt("cc".repeat(32)),
      cbor: "80",
      txHash: "cc".repeat(32),
      summary: {
        action: "publishScript",
        recipients: [
          { role: "referenceScript", address: protocol.address, lovelace: 28_000_000n },
        ],
        fee: 200_000n,
        nextCampaign: null,
        closed: false,
        requiredSigners: ["22".repeat(28)],
      },
    });
    const confirmAndSubmit = vi.fn().mockResolvedValue("cc".repeat(32));

    const result = await runDeploy({
      network: "preprod",
      networkId: 0,
      walletAddress: SPONSOR_ADDR,
      requestedRules: defaultRules(FEE_ADDR),
      applyDelay: 0,
      existingDeployment,
      findSettingsUtxo: vi.fn().mockResolvedValue(liveSettingsUtxo),
      launchSettings,
      saveDeployment,
      resolveProtocol: () => protocol,
      findReferenceScript: vi.fn().mockResolvedValue(null),
      buildPublishScript,
      confirmAndSubmit,
      log: vi.fn(),
    });

    expect(launchSettings).not.toHaveBeenCalled();
    expect(saveDeployment).not.toHaveBeenCalled();
    expect(buildPublishScript).toHaveBeenCalledTimes(1);
    expect(confirmAndSubmit).toHaveBeenCalledTimes(1);
    expect(result.settingsReused).toBe(true);
    expect(result.referenceScriptReused).toBe(false);
  });

  it("submits zero transactions when both Settings and reference script already exist", async () => {
    const launchSettings = vi.fn();
    const saveDeployment = vi.fn();
    const buildPublishScript = vi.fn();
    const confirmAndSubmit = vi.fn();

    const result = await runDeploy({
      network: "preprod",
      networkId: 0,
      walletAddress: SPONSOR_ADDR,
      requestedRules: defaultRules(FEE_ADDR),
      applyDelay: 0,
      existingDeployment,
      findSettingsUtxo: vi.fn().mockResolvedValue(liveSettingsUtxo),
      launchSettings,
      saveDeployment,
      resolveProtocol: () => protocol,
      findReferenceScript: vi.fn().mockResolvedValue(liveRefScriptUtxo),
      buildPublishScript,
      confirmAndSubmit,
      log: vi.fn(),
    });

    expect(launchSettings).not.toHaveBeenCalled();
    expect(saveDeployment).not.toHaveBeenCalled();
    expect(buildPublishScript).not.toHaveBeenCalled();
    expect(confirmAndSubmit).not.toHaveBeenCalled();
    expect(result.settingsReused).toBe(true);
    expect(result.referenceScriptReused).toBe(true);
    expect(result.referenceScript).toEqual({ txHash: "44".repeat(32), outputIndex: 0 });

    const formatted = formatDeployOutputs({
      network: "preprod",
      deployment: existingDeployment,
      settingsRef,
      settingsDeployTx: "33".repeat(32),
      protocol,
      referenceScript: result.referenceScript,
    });
    expect(formatted.tsBlock).toContain("preprod: {");
    expect(formatted.readmeRows).toContain("| `settings_typed` (Protocol Rules) |");
    expect(formatted.readmeRows).toContain("| `campaign` (mint + spend) |");
  });
});
