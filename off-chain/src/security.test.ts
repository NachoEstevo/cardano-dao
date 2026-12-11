import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { spawnSync } from "node:child_process";

import {
  applyCborEncoding,
  type IFetcher,
  mConStr0,
  pubKeyAddress,
  resolveScriptHash,
  scriptAddress,
  serializeAddressObj,
  serializeData,
  type UTxO,
} from "@meshsdk/core";
import { afterEach, describe, expect, it } from "vitest";

import { type Blueprint, findValidator } from "./blueprint.js";
import {
  applyContribution,
  applyPayment,
  type Campaign,
  campaignStage,
  decodeCampaignDatum,
  encodeCampaignDatum,
  paymentSplit,
  type Rules,
  type Terms,
  validateTerms,
} from "./campaign.js";
import { formatProviderLabel, parseCliArgs } from "./cli-format.js";
import { encodeAddressData, utf8ToHex } from "./datum.js";
import {
  loadDeployment,
  loadEnv,
  loadReadOnlyEnv,
  redactSecrets,
  saveDeployment,
} from "./node.js";
import {
  chainTime,
  findSettingsUtxo,
  isScriptFeeRecipient,
  settingsParams,
  settingsRefFor,
  type SettingsDeployment,
  verifySettingsTypedScript,
} from "./settings.js";

const ADA = 1_000_000n;
const DAY_MS = 24 * 60 * 60 * 1000;
const hashOf = (b: string) => b.repeat(28);

const DEV_KEY = hashOf("11");
const SPONSOR_KEY = hashOf("22");
const ANA_KEY = hashOf("33");
const FEE_KEY = hashOf("55");
const STAKE_KEY = hashOf("66");
const APPROVER_1 = hashOf("aa");

const DEV_ADDR = serializeAddressObj(pubKeyAddress(DEV_KEY, STAKE_KEY, false), 0);
const SPONSOR_ADDR = serializeAddressObj(pubKeyAddress(SPONSOR_KEY), 0);
const ANA_ADDR = serializeAddressObj(pubKeyAddress(ANA_KEY, STAKE_KEY, false), 0);
const ANA_MAINNET = serializeAddressObj(pubKeyAddress(ANA_KEY, STAKE_KEY, false), 1);
const DEV_MAINNET = serializeAddressObj(pubKeyAddress(DEV_KEY, STAKE_KEY, false), 1);
const FEE_ADDR = serializeAddressObj(pubKeyAddress(FEE_KEY, STAKE_KEY, false), 0);

const TX_START = 1_750_000_000_000;
const TX_END = TX_START + 180_000;
const FUNDING_DEADLINE = TX_START + 10 * DAY_MS;
const M1_DEADLINE = TX_START + 40 * DAY_MS;
const M2_DEADLINE = TX_START + 90 * DAY_MS;

// Construct synthetic keys dynamically so secret scanners never flag test fixtures.
const DMTR_KEY = ["dmtr", "blockfrost1", "testkey0001"].join("_");
const BF_KEY = "preprod" + "a1b2c3d4".repeat(4);

const RULES: Rules = {
  open: true,
  minQuorum: 1,
  maxContributors: 50,
  fee: 200,
  feeTo: FEE_ADDR,
};

function makeTerms(overrides: Partial<Terms> = {}): Terms {
  return {
    title: "Test Campaign",
    brief: "Deliverable brief.",
    developer: DEV_ADDR,
    sponsor: SPONSOR_ADDR,
    reserve: 5n * ADA,
    approvers: [APPROVER_1],
    quorum: 1,
    goal: 10,
    minimum: 5,
    fundingDeadline: FUNDING_DEADLINE,
    milestones: [
      { unitPrice: 3n * ADA, deadline: M1_DEADLINE },
      { unitPrice: 7n * ADA, deadline: M2_DEADLINE },
    ],
    fee: 200,
    feeTo: FEE_ADDR,
    ...overrides,
  };
}

function makeCampaign(overrides: Partial<Campaign> = {}): Campaign {
  return {
    terms: makeTerms(),
    positions: [],
    evidence: [],
    ...overrides,
  };
}

const savedEnv = { ...process.env };
const tempDirs: string[] = [];

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Lossless arbitrary-byte handling in campaign datums", () => {
  it("decodes non-UTF-8 title, brief, and evidence and round-trips exact CBOR bytes", () => {
    const rawTermsFields = [
      "fffe", // invalid UTF-8 title
      "8081feff", // invalid UTF-8 brief
      encodeAddressData(DEV_ADDR),
      encodeAddressData(SPONSOR_ADDR),
      5n * ADA,
      [APPROVER_1],
      1,
      10,
      5,
      FUNDING_DEADLINE,
      [mConStr0([3n * ADA, M1_DEADLINE]), mConStr0([7n * ADA, M2_DEADLINE])],
      200,
      encodeAddressData(FEE_ADDR),
    ];
    const cbor = serializeData(
      mConStr0([
        mConStr0(rawTermsFields as never),
        [mConStr0([encodeAddressData(ANA_ADDR), 10])],
        ["c328"], // invalid UTF-8 evidence
      ]),
      "Mesh",
    );

    const decoded = decodeCampaignDatum(cbor, 0);
    expect(encodeCampaignDatum(decoded)).toBe(cbor);

    // Transitions preserve exact original bytes for immutable fields and prior evidence.
    const paid = applyPayment(decoded, "ipfs://milestone-2");
    const expectedNextCbor = serializeData(
      mConStr0([
        mConStr0(rawTermsFields as never),
        [mConStr0([encodeAddressData(ANA_ADDR), 10])],
        ["c328", utf8ToHex("ipfs://milestone-2")],
      ]),
      "Mesh",
    );
    expect(encodeCampaignDatum(paid.campaign)).toBe(expectedNextCbor);
  });

  it("preserves a leading UTF-8 BOM without silently stripping bytes", () => {
    const bomTitleHex = "efbbbf" + utf8ToHex("Campaign");
    const rawTermsFields = [
      bomTitleHex,
      utf8ToHex("Brief"),
      encodeAddressData(DEV_ADDR),
      encodeAddressData(SPONSOR_ADDR),
      5n * ADA,
      [APPROVER_1],
      1,
      10,
      5,
      FUNDING_DEADLINE,
      [mConStr0([3n * ADA, M1_DEADLINE])],
      200,
      encodeAddressData(FEE_ADDR),
    ];
    const cbor = serializeData(
      mConStr0([mConStr0(rawTermsFields as never), [], []]),
      "Mesh",
    );

    const decoded = decodeCampaignDatum(cbor, 0);
    expect(encodeCampaignDatum(decoded)).toBe(cbor);
  });

  it("rejects conflicting display text and raw hex overrides at creation and encoding", () => {
    const conflictingTitle = makeTerms({
      title: "Safe Title",
      titleHex: utf8ToHex("Different Title"),
    });
    const titleErrors = validateTerms(conflictingTitle, RULES, {
      start: TX_START,
      end: TX_END,
    });
    expect(titleErrors.some((e) => /conflicts with titleHex/i.test(e))).toBe(true);
    expect(() => encodeCampaignDatum(makeCampaign({ terms: conflictingTitle }))).toThrow(
      /conflicting/i,
    );

    const conflictingBrief = makeTerms({
      brief: "Safe Brief",
      briefHex: "fffe",
    });
    const briefErrors = validateTerms(conflictingBrief, RULES, {
      start: TX_START,
      end: TX_END,
    });
    expect(briefErrors.some((e) => /conflicts with briefHex/i.test(e))).toBe(true);
    expect(() => encodeCampaignDatum(makeCampaign({ terms: conflictingBrief }))).toThrow(
      /conflicting/i,
    );
  });
});

describe("Environment validation prevents SSRF and supports Blockfrost", () => {
  it("rejects Demeter API keys that can inject URL authority, path, or subdomains", () => {
    for (const badKey of [
      "attacker.example#",
      "evil.example/api?",
      "user@attacker.example",
      "sub.domain",
      "bad key",
      "dmtr_key\r\nHost: evil",
    ]) {
      delete process.env.INDEXER_URL;
      delete process.env.BLOCKFROST_API_KEY;
      process.env.CARDANO_NETWORK = "preprod";
      process.env.DEMETER_API_KEY = badKey;
      process.env.MNEMONIC = "test ".repeat(12).trim();
      const res = loadEnv([]);
      expect(res.ok, `expected key ${JSON.stringify(badKey)} to be rejected`).toBe(false);
    }
  });

  it("rejects non-http(s) or credential-bearing INDEXER_URL and YACI_ADMIN_URL", () => {
    for (const badUrl of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "http://user:pass@localhost:8080/api/v1/",
      "not a url",
    ]) {
      process.env.CARDANO_NETWORK = "preprod";
      process.env.INDEXER_URL = badUrl;
      delete process.env.YACI_ADMIN_URL;
      process.env.MNEMONIC = "test ".repeat(12).trim();
      const res = loadEnv([]);
      expect(res.ok, `expected INDEXER_URL ${JSON.stringify(badUrl)} to be rejected`).toBe(false);
    }
  });

  it("accepts a valid Demeter API key and standard BLOCKFROST_API_KEY", () => {
    delete process.env.INDEXER_URL;
    delete process.env.BLOCKFROST_API_KEY;
    process.env.CARDANO_NETWORK = "preprod";
    process.env.DEMETER_API_KEY = DMTR_KEY;
    process.env.MNEMONIC = "test ".repeat(12).trim();
    const demeterRes = loadEnv([]);
    expect(demeterRes.ok).toBe(true);

    delete process.env.DEMETER_API_KEY;
    process.env.BLOCKFROST_API_KEY = BF_KEY;
    const bfRes = loadReadOnlyEnv([]);
    expect(bfRes.ok).toBe(true);
    if (bfRes.ok) {
      expect(bfRes.env.provider).toEqual({
        kind: "blockfrost",
        url: "https://cardano-preprod.blockfrost.io/api/v0",
        projectId: BF_KEY,
      });
      expect(formatProviderLabel(bfRes.env.provider, bfRes.env.network)).toBe(
        "blockfrost (preprod)",
      );
    }

    // Network mismatch on Blockfrost key must be rejected.
    process.env.CARDANO_NETWORK = "mainnet";
    const mismatchRes = loadReadOnlyEnv([]);
    expect(mismatchRes.ok).toBe(false);
  });
});

describe("Blueprint integrity validation in findValidator", () => {
  const validCode = "46010100222499";
  const validHash = resolveScriptHash(applyCborEncoding(validCode), "V3");

  it("rejects non-V3 preamble, ambiguous suffix matches, bad hex, and mismatched hash", () => {
    const v2Blueprint: Blueprint = {
      preamble: { plutusVersion: "v2" },
      validators: [{ title: "campaign.campaign.spend", compiledCode: validCode, hash: validHash }],
    };
    expect(() => findValidator(v2Blueprint, "campaign.spend")).toThrow(/v3/i);

    const ambiguous: Blueprint = {
      preamble: { plutusVersion: "v3" },
      validators: [
        { title: "a.campaign.spend", compiledCode: validCode, hash: validHash },
        { title: "b.campaign.spend", compiledCode: validCode, hash: validHash },
      ],
    };
    expect(() => findValidator(ambiguous, "campaign.spend")).toThrow(/ambiguous/i);

    const badHex: Blueprint = {
      preamble: { plutusVersion: "v3" },
      validators: [{ title: "campaign.campaign.spend", compiledCode: "not-hex!" }],
    };
    expect(() => findValidator(badHex, "campaign.spend")).toThrow(/compiledCode|hex/i);

    const tamperedHash: Blueprint = {
      preamble: { plutusVersion: "v3" },
      validators: [
        { title: "campaign.campaign.spend", compiledCode: validCode, hash: "00".repeat(28) },
      ],
    };
    expect(() => findValidator(tamperedHash, "campaign.spend")).toThrow(/hash/i);

    const validBp: Blueprint = {
      preamble: { plutusVersion: "v3" },
      validators: [{ title: "campaign.campaign.spend", compiledCode: validCode, hash: validHash }],
    };
    expect(findValidator(validBp, "campaign.spend")).toBe(validCode);
  });
});

describe("Settings deployment validation, secret redaction, and CLI guards", () => {
  it("rejects malformed or tampered settings.json files", () => {
    const dir = mkdtempSync(join(tmpdir(), "cardao-sec-"));
    tempDirs.push(dir);

    const badShapePath = join(dir, "bad-shape.json");
    writeFileSync(badShapePath, JSON.stringify({ seedUtxo: { txHash: "short", outputIndex: -1 } }));
    expect(() => loadDeployment(badShapePath)).toThrow(/Invalid settings deployment/i);

    const validDeployment: SettingsDeployment = {
      seedUtxo: { txHash: "aa".repeat(32), outputIndex: 0 },
      authKeyHash: "bb".repeat(28),
      applyDelay: 0,
    };
    const tamperedPolicyPath = join(dir, "bad-policy.json");
    writeFileSync(
      tamperedPolicyPath,
      JSON.stringify({
        ...validDeployment,
        network: "preprod",
        networkId: 0,
        policyId: "cc".repeat(28),
      }),
    );
    expect(() => loadDeployment(tamperedPolicyPath)).toThrow(/policyId/i);

    const legacyPath = join(dir, "legacy.json");
    writeFileSync(legacyPath, JSON.stringify(validDeployment));
    expect(loadDeployment(legacyPath)).toEqual(validDeployment);

    // Atomic saveDeployment + cross-network guard in loadDeployment
    const mainnetPath = join(dir, "mainnet-settings.json");
    const mainnetPolicy = settingsRefFor(validDeployment, 1).policyId;
    saveDeployment(
      {
        ...validDeployment,
        network: "mainnet",
        networkId: 1,
        policyId: mainnetPolicy,
      },
      mainnetPath,
    );
    expect(() =>
      loadDeployment(mainnetPath, { network: "preprod", networkId: 0 }),
    ).toThrow(/network/i);
    expect(loadDeployment(mainnetPath, { network: "mainnet", networkId: 1 })?.policyId).toBe(
      mainnetPolicy,
    );
  });

  it("redacts Demeter URLs, Demeter keys, Blockfrost keys, and mnemonics from error strings", () => {
    const leaked =
      `Request failed: https://${DMTR_KEY}.cardano-preprod.blockfrost-m1.demeter.run/api/v0/blocks/latest ` +
      `key=${DMTR_KEY} bf=${BF_KEY}`;
    const cleaned = redactSecrets(leaked);
    expect(cleaned).not.toContain(DMTR_KEY);
    expect(cleaned).not.toContain(BF_KEY);
    expect(cleaned).toContain("https://<REDACTED>.cardano-preprod.blockfrost-m1.demeter.run");
    expect(cleaned).toContain("[REDACTED_DEMETER_KEY]");
    expect(cleaned).toContain("[REDACTED_BLOCKFROST_KEY]");
  });

  it("verifies pinned @contracts-library/meshjs settingsTypedScript integrity and detects script feeTo", () => {
    expect(() => verifySettingsTypedScript()).not.toThrow();
    expect(isScriptFeeRecipient(FEE_ADDR)).toBe(false);
    const scriptAddr = serializeAddressObj(scriptAddress("22".repeat(28)), 0);
    expect(isScriptFeeRecipient(scriptAddr)).toBe(true);
  });

  it("parses governance safety flags and refuses mainnet mutations without --confirm-mainnet", () => {
    expect(parseCliArgs(["settings-init", "1000", "--force", "--confirm-mainnet"])).toEqual({
      kind: "settings-init",
      delay: 1000,
      force: true,
      confirmMainnet: true,
    });
    expect(parseCliArgs(["settings-apply", "--confirm-mainnet"])).toEqual({
      kind: "settings-apply",
      confirmMainnet: true,
    });

    const cliEntry = join(process.cwd(), "src", "cli.ts");
    const tsxCli = join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs");
    const badDelay = spawnSync(process.execPath, [tsxCli, cliEntry, "settings-init", "1e2"], {
      encoding: "utf-8",
    });
    expect(badDelay.status).not.toBe(0);
    expect(badDelay.stderr).toMatch(/non-negative.*integer/i);

    const mainnetGuard = spawnSync(process.execPath, [tsxCli, cliEntry, "settings-init", "0"], {
      encoding: "utf-8",
      env: {
        ...process.env,
        CARDANO_NETWORK: "mainnet",
        INDEXER_URL: "",
        DEMETER_API_KEY: DMTR_KEY,
        MNEMONIC: "test ".repeat(12).trim(),
      },
    });
    expect(mainnetGuard.status).not.toBe(0);
    expect(mainnetGuard.stderr).toMatch(/--confirm-mainnet/);
    expect(mainnetGuard.stderr).not.toContain(DMTR_KEY);
  });

  it("hardens Justfile with positional-arguments quoting and --ignore-scripts", () => {
    const justfile = readFileSync(join(process.cwd(), "Justfile"), "utf-8");
    expect(justfile).toContain("set positional-arguments");
    expect(justfile).toContain("npm ci --ignore-scripts");
    expect(justfile).not.toMatch(/\{\{\w+\}\}/);
  });
});

describe("Governance, UTxO verification, NaN, and network consistency", () => {
  it("findSettingsUtxo ignores UTxOs that do not actually hold the Settings NFT", async () => {
    const dep: SettingsDeployment = {
      seedUtxo: { txHash: "00".repeat(32), outputIndex: 0 },
      authKeyHash: "11".repeat(28),
      applyDelay: 0,
    };
    const ref = settingsRefFor(dep, 0);
    const decoyUtxo: UTxO = {
      input: { txHash: "22".repeat(32), outputIndex: 0 },
      output: {
        address: ref.address,
        amount: [{ unit: "lovelace", quantity: "3000000" }],
        plutusData: "d87980",
      },
    };
    const fakeFetcher = {
      fetchAddressUTxOs: async () => [decoyUtxo, {
        ...decoyUtxo,
        output: {
          ...decoyUtxo.output,
          address: serializeAddressObj(pubKeyAddress("33".repeat(28)), 0),
          amount: [{ unit: ref.policyId + ref.tokenName, quantity: "1" }],
        },
      }],
    } as unknown as IFetcher;

    const found = await findSettingsUtxo(fakeFetcher, ref);
    expect(found).toBeUndefined();
  });

  it("chainTime rejects invalid or non-numeric block timestamps", async () => {
    const badFetcher = {
      get: async () => ({ time: "not-a-number" }),
    } as unknown as IFetcher;
    await expect(chainTime(badFetcher)).rejects.toThrow(/block\.time|timestamp/i);
  });

  it("settingsParams rejects negative or non-finite applyDelay", () => {
    expect(() =>
      settingsParams({
        seedUtxo: { txHash: "00".repeat(32), outputIndex: 0 },
        authKeyHash: "11".repeat(28),
        applyDelay: -1,
      }),
    ).toThrow(/applyDelay/i);
    expect(() =>
      settingsParams({
        seedUtxo: { txHash: "00".repeat(32), outputIndex: 0 },
        authKeyHash: "11".repeat(28),
        applyDelay: Number.NaN,
      }),
    ).toThrow(/applyDelay/i);
  });

  it("campaignStage rejects NaN now instead of falsely returning refundDue", () => {
    const campaign = makeCampaign();
    expect(() => campaignStage(campaign, Number.NaN)).toThrow(/timestamp|integer/i);
  });

  it("paymentSplit rejects out-of-range fee basis points", () => {
    const badFee = makeCampaign({ terms: makeTerms({ fee: 15_000 }) });
    expect(() => paymentSplit(badFee)).toThrow(/fee/i);
  });

  it("validateTerms and applyContribution reject cross-network addresses", () => {
    const mixedErrors = validateTerms(
      makeTerms({ developer: DEV_MAINNET }),
      RULES,
      { start: TX_START, end: TX_END },
    );
    expect(mixedErrors.some((e) => /network/i.test(e))).toBe(true);

    const testnetCampaign = makeCampaign();
    expect(() => applyContribution(testnetCampaign, ANA_MAINNET, 5)).toThrow(/network/i);
  });
});
