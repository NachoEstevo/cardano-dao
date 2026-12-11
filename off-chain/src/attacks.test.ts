import {
  BlockfrostProvider,
  collateral,
  core,
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
  guard,
  type IFetcher,
  mConStr0,
  mConStr1,
  output,
  pubKeyAddress,
  resolveScriptHash,
  scriptAddress,
  serializeAddressObj,
  serializeData,
  signedKeyHashes,
  spend,
  TxBuilder,
  type UTxO,
  validity,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { Blueprint } from "./blueprint.js";
import {
  applyContribution,
  applyPayment,
  type Campaign,
  campaignBalance,
  decodeCampaignDatum,
  encodeCampaignDatum,
  MAX_CAMPAIGN_SPAN_MS,
  type Rules,
  type Terms,
  validateTerms,
} from "./campaign.js";
import { inspectCosignTx, mergeCosignWitness } from "./cosign.js";
import { encodeAddressData, utf8ToHex } from "./datum.js";
import {
  type CampaignProtocol,
  findReferenceScript,
  getCampaign,
  listCampaigns,
  resolveCampaignProtocol,
} from "./protocol.js";
import { protocolSettingsData, type SettingsRef } from "./settings.js";
import {
  addCosignature,
  buildContributeTx,
  buildCreateCampaignTx,
  buildPayTx,
  buildRefundTx,
  missingApprovers,
  submitSignedTx,
} from "./transactions.js";

// Offline adversarial security suite covering script-address/indexer poisoning,
// boundary & economic-edge bypasses, and multi-approver cosign deception.

const ADA = 1_000_000n;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const BUDGET = { mem: 600_000, steps: 200_000_000 };

// Minimal valid Plutus V3 compiled validators (different bodies -> different hashes).
const CAMPAIGN_V3_CODE = "46010100222499";
const FOREIGN_V3_CODE = "49480100002221200101";

const SETTINGS_REF: SettingsRef = {
  policyId: "bb".repeat(28),
  tokenName: "73657474696e6773",
  address: serializeAddressObj(pubKeyAddress("cc".repeat(28)), 0),
};

const TEST_BLUEPRINT: Blueprint = {
  validators: [{ title: "campaign.campaign.spend", compiledCode: CAMPAIGN_V3_CODE }],
};

const PROTOCOL: CampaignProtocol = resolveCampaignProtocol({
  settings: SETTINGS_REF,
  networkId: 0,
  blueprint: TEST_BLUEPRINT,
});

const hashOf = (byte: string) => byte.repeat(28);
const DEV_KEY = hashOf("11");
const SPONSOR_KEY = hashOf("22");
const ANA_KEY = hashOf("33");
const BRUNO_KEY = hashOf("44");
const FEE_KEY = hashOf("55");
const STAKE_KEY = hashOf("66");
const ATTACKER_STAKE = hashOf("88");
const ATTACKER_KEY = hashOf("99");

const DEV_ADDR = serializeAddressObj(pubKeyAddress(DEV_KEY, STAKE_KEY, false), 0);
const DEV_STOLEN_STAKE_ADDR = serializeAddressObj(
  pubKeyAddress(DEV_KEY, ATTACKER_STAKE, false),
  0,
);
const SPONSOR_ADDR = serializeAddressObj(pubKeyAddress(SPONSOR_KEY, STAKE_KEY, false), 0);
const ANA_ADDR = serializeAddressObj(pubKeyAddress(ANA_KEY, STAKE_KEY, false), 0);
const BRUNO_ADDR = serializeAddressObj(pubKeyAddress(BRUNO_KEY, STAKE_KEY, false), 0);
const FEE_ADDR = serializeAddressObj(pubKeyAddress(FEE_KEY, STAKE_KEY, false), 0);
const SCRIPT_ADDR = serializeAddressObj(scriptAddress(hashOf("77"), STAKE_KEY, false), 0);

// Genuine Cardano Shelley pointer address and reward (stake_test1...) address.
const POINTER_ADDR = core.Cardano.PointerAddress.fromCredentials(
  core.Cardano.NetworkId.Testnet,
  {
    type: core.Cardano.CredentialType.KeyHash,
    hash: core.Crypto.Hash28ByteBase16(ATTACKER_KEY),
  },
  {
    slot: core.Cardano.Slot(12345),
    txIndex: core.Cardano.TxIndex(1),
    certIndex: core.Cardano.CertIndex(0),
  },
)
  .toAddress()
  .toBech32();

const REWARD_ADDR = core.Cardano.RewardAddress.fromCredentials(
  core.Cardano.NetworkId.Testnet,
  {
    type: core.Cardano.CredentialType.KeyHash,
    hash: core.Crypto.Hash28ByteBase16(ATTACKER_KEY),
  },
)
  .toAddress()
  .toBech32();

const NOW = 1_750_000_000_000;
const TX_RANGE = { start: NOW, end: NOW + 60_000 };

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

function makeOfflineBuilder(): TxBuilder {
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

function defaultTestRules(overrides: Partial<Rules> = {}): Rules {
  return {
    open: true,
    minQuorum: 1,
    maxContributors: 50,
    fee: 200,
    feeTo: FEE_ADDR,
    ...overrides,
  };
}

function validTerms(overrides: Partial<Terms> = {}): Terms {
  return {
    title: "Solar Microgrid",
    brief: "Install and verify community solar panels.",
    developer: DEV_ADDR,
    sponsor: SPONSOR_ADDR,
    reserve: 5n * ADA,
    approvers: [approver1.keyHash, approver2.keyHash, approver3.keyHash],
    quorum: 2,
    goal: 100,
    minimum: 5,
    fundingDeadline: NOW + 7 * DAY_MS,
    milestones: [
      { unitPrice: 3n * ADA, deadline: NOW + 30 * DAY_MS },
      { unitPrice: 7n * ADA, deadline: NOW + 60 * DAY_MS },
    ],
    fee: 200,
    feeTo: FEE_ADDR,
    ...overrides,
  };
}

function fundedCampaign(overrides: Partial<Terms> = {}): Campaign {
  return {
    terms: validTerms({
      fundingDeadline: NOW - 5 * DAY_MS,
      milestones: [
        { unitPrice: 3n * ADA, deadline: NOW + 10 * DAY_MS },
        { unitPrice: 7n * ADA, deadline: NOW + 30 * DAY_MS },
      ],
      ...overrides,
    }),
    positions: [
      { refundTo: ANA_ADDR, units: 25 },
      { refundTo: BRUNO_ADDR, units: 75 },
    ],
    evidence: [],
  };
}

function makeKeyUtxo(
  address: string,
  lovelace: bigint,
  txHash: string,
  outputIndex = 0,
): UTxO {
  return {
    input: { txHash, outputIndex },
    output: {
      address,
      amount: [{ unit: "lovelace", quantity: lovelace.toString() }],
    },
  };
}

function makeSettingsUtxo(rules: Rules): UTxO {
  // SettingsDatum { current: ProtocolSettings, next: None, next_apply: None }
  const settingsDatumCbor = serializeData(
    mConStr0([protocolSettingsData(rules), mConStr1([]), mConStr1([])]),
    "Mesh",
  );
  return {
    input: { txHash: "55".repeat(32), outputIndex: 0 },
    output: {
      address: SETTINGS_REF.address,
      amount: [
        { unit: "lovelace", quantity: (3n * ADA).toString() },
        { unit: SETTINGS_REF.policyId + SETTINGS_REF.tokenName, quantity: "1" },
      ],
      plutusData: settingsDatumCbor,
    },
  };
}

function makeScriptRefCbor(scriptCbor: string): string {
  return core.toScriptRef({ code: scriptCbor, version: "V3" }).toCbor();
}

function signWitnessSet(txCbor: string, signer: TestSigner, tagged258 = true): string {
  const txHash = core.Transaction.fromCbor(core.TxCBOR(txCbor)).getId();
  const sig = signer.priv.sign(core.HexBlob(txHash));
  const tuple = `825820${signer.pubHex}5840${sig.hex()}`;
  return tagged258 ? `a100d9010281${tuple}` : `a10081${tuple}`;
}

function rawBodyHex(txCbor: string): string {
  const body = core.readTransactionItems(txCbor).top.items[0]!;
  let hex = "";
  for (const b of body) hex += b.toString(16).padStart(2, "0");
  return hex;
}

function flipIsValidToFalse(txCbor: string): string {
  const items = core.readTransactionItems(txCbor);
  expect(items.top.items[2]).toEqual(new Uint8Array([0xf5]));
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

/**
 * Rebuild the CBOR transaction body map with keys in reverse order so the body
 * is valid non-canonical CBOR. Re-serializing through `Transaction.fromCore`
 * would re-sort the keys and mutate `txHash`; body-preserving splices must not.
 */
function makeNonCanonicalBodyTx(txCbor: string): string {
  const items = core.readTransactionItems(txCbor);
  const bodyBytes = items.top.items[0]!;
  let bodyHex = "";
  for (const b of bodyBytes) bodyHex += b.toString(16).padStart(2, "0");

  const reader = new core.CborReader(core.HexBlob(bodyHex));
  const mapLen = reader.readStartMap();
  if (mapLen === null || mapLen < 2) {
    throw new Error("Expected definite CBOR map with at least 2 entries in tx body");
  }
  const entries: { key: Uint8Array; value: Uint8Array }[] = [];
  for (let i = 0; i < mapLen; i++) {
    const keyStart = bodyBytes.length - reader.getBytesRemaining();
    reader.readUInt();
    const keyEnd = bodyBytes.length - reader.getBytesRemaining();
    reader.skipValue();
    const valEnd = bodyBytes.length - reader.getBytesRemaining();
    entries.push({
      key: bodyBytes.slice(keyStart, keyEnd),
      value: bodyBytes.slice(keyEnd, valEnd),
    });
  }
  reader.readEndMap();

  // Reverse the map entry order to guarantee non-canonical key ordering.
  entries.reverse();
  const mapHeader =
    mapLen < 24 ? new Uint8Array([0xa0 + mapLen]) : new Uint8Array([0xb8, mapLen]);
  const parts: Uint8Array[] = [items.top.header, mapHeader];
  for (const e of entries) {
    parts.push(e.key, e.value);
  }
  parts.push(items.top.items[1]!, items.top.items[2]!, ...items.top.items.slice(3), items.top.trailer);

  let out = "";
  for (const p of parts) {
    for (const b of p) out += b.toString(16).padStart(2, "0");
  }
  return out;
}

beforeAll(async () => {
  await core.Crypto.ready();
  approver1 = makeSigner(0x11);
  approver2 = makeSigner(0x22);
  approver3 = makeSigner(0x33);
  outsider = makeSigner(0x99);
});

// ===========================================================================
// 1. Script-address & indexer poisoning attacks
// ===========================================================================
describe("Part A.1: script-address & indexer poisoning attacks", () => {
  const genuineTokenId = "aa".repeat(32);
  const genuineUnit = PROTOCOL.policyId + genuineTokenId;
  const poisonTokenId = (byte: string) => byte.repeat(32);

  function genuineCampaignUtxo(): UTxO {
    const camp = fundedCampaign();
    return {
      input: { txHash: "10".repeat(32), outputIndex: 0 },
      output: {
        address: PROTOCOL.address,
        amount: [
          { unit: "lovelace", quantity: campaignBalance(camp).toString() },
          { unit: genuineUnit, quantity: "1" },
        ],
        plutusData: encodeCampaignDatum(camp),
      },
    };
  }

  function makePoisonedDatumUtxo(txByte: string, tokenByte: string, plutusData: string): UTxO {
    return {
      input: { txHash: txByte.repeat(32), outputIndex: 0 },
      output: {
        address: PROTOCOL.address,
        amount: [
          { unit: "lovelace", quantity: (5n * ADA).toString() },
          { unit: PROTOCOL.policyId + poisonTokenId(tokenByte), quantity: "1" },
        ],
        plutusData,
      },
    };
  }

  function buildPoisonBatch(): UTxO[] {
    const validCamp = fundedCampaign();
    const validDatumCbor = encodeCampaignDatum(validCamp);

    // 1. Tokenless ADA dust output at campaignAddress.
    const tokenlessDust: UTxO = {
      input: { txHash: "21".repeat(32), outputIndex: 0 },
      output: {
        address: PROTOCOL.address,
        amount: [{ unit: "lovelace", quantity: (2n * ADA).toString() }],
        plutusData: validDatumCbor,
      },
    };

    // 2. Output holding a foreign policy token at campaignAddress.
    const foreignPolicy = "ef".repeat(28);
    const foreignToken: UTxO = {
      input: { txHash: "22".repeat(32), outputIndex: 0 },
      output: {
        address: PROTOCOL.address,
        amount: [
          { unit: "lovelace", quantity: (5n * ADA).toString() },
          { unit: foreignPolicy + "11".repeat(32), quantity: "1" },
        ],
        plutusData: validDatumCbor,
      },
    };

    // 3. Output holding quantity 2 of a campaign policy token.
    const qtyTwoToken: UTxO = {
      input: { txHash: "23".repeat(32), outputIndex: 0 },
      output: {
        address: PROTOCOL.address,
        amount: [
          { unit: "lovelace", quantity: (5n * ADA).toString() },
          { unit: PROTOCOL.policyId + poisonTokenId("b3"), quantity: "2" },
        ],
        plutusData: validDatumCbor,
      },
    };

    // 4a. Valid policy token + corrupted CBOR datum.
    const corruptedCbor = makePoisonedDatumUtxo("24", "b4", "deadbeef01ff");

    // 4b. Valid policy token + truncated valid datum bytes.
    const truncatedBytes = makePoisonedDatumUtxo("25", "b5", validDatumCbor.slice(0, 24));

    // 4c. Valid policy token + wrong top-level constructor (Constr 1 instead of Constr 0).
    const wrongConstructor = makePoisonedDatumUtxo(
      "26",
      "b6",
      serializeData(mConStr1([mConStr0([]), [], []]), "Mesh"),
    );

    // 4d. Valid policy token + Plutus pointer address in terms.developer.
    const pointerPlutusAddr = mConStr0([
      mConStr0([DEV_KEY]),
      mConStr0([mConStr1([12345, 1, 0])]), // Some(Pointer(slot, txIdx, certIdx))
    ]);
    const pointerDatum = serializeData(
      mConStr0([
        mConStr0([
          utf8ToHex("Title"),
          utf8ToHex("Brief"),
          pointerPlutusAddr,
          encodeAddressData(SPONSOR_ADDR),
          5n * ADA,
          [approver1.keyHash],
          1,
          10,
          1,
          NOW + DAY_MS,
          [mConStr0([2n * ADA, NOW + 2 * DAY_MS])],
          200,
          encodeAddressData(FEE_ADDR),
        ]),
        [],
        [],
      ]),
      "Mesh",
    );
    const pointerAddressUtxo = makePoisonedDatumUtxo("27", "b7", pointerDatum);

    // 4e. Valid policy token + script payment credential in key-only developer field.
    const scriptDevDatum = serializeData(
      mConStr0([
        mConStr0([
          utf8ToHex("Title"),
          utf8ToHex("Brief"),
          mConStr0([mConStr1([DEV_KEY]), mConStr1([])]),
          encodeAddressData(SPONSOR_ADDR),
          5n * ADA,
          [approver1.keyHash],
          1,
          10,
          1,
          NOW + DAY_MS,
          [mConStr0([2n * ADA, NOW + 2 * DAY_MS])],
          200,
          encodeAddressData(FEE_ADDR),
        ]),
        [],
        [],
      ]),
      "Mesh",
    );
    const scriptDevUtxo = makePoisonedDatumUtxo("28", "b8", scriptDevDatum);

    // 4f. Valid policy token + negative lovelace in reserve & milestone unitPrice + non-UTF-8 evidence.
    const negativeLovelaceDatum = serializeData(
      mConStr0([
        mConStr0([
          utf8ToHex("Title"),
          utf8ToHex("Brief"),
          encodeAddressData(DEV_ADDR),
          encodeAddressData(SPONSOR_ADDR),
          -5n,
          [approver1.keyHash],
          1,
          10,
          1,
          NOW + DAY_MS,
          [mConStr0([-1n, NOW + 2 * DAY_MS])],
          200,
          encodeAddressData(FEE_ADDR),
        ]),
        [],
        ["fffe"],
      ]),
      "Mesh",
    );
    const negativeLovelaceUtxo = makePoisonedDatumUtxo("29", "b9", negativeLovelaceDatum);

    // 5. Poisoned reference script carrying a different script hash.
    const poisonedRefScript: UTxO = {
      input: { txHash: "2a".repeat(32), outputIndex: 0 },
      output: {
        address: PROTOCOL.address,
        amount: [{ unit: "lovelace", quantity: (15n * ADA).toString() }],
        scriptRef: makeScriptRefCbor(FOREIGN_V3_CODE),
        scriptHash: resolveScriptHash(FOREIGN_V3_CODE, "V3"),
      },
    };

    return [
      tokenlessDust,
      foreignToken,
      qtyTwoToken,
      corruptedCbor,
      truncatedBytes,
      wrongConstructor,
      pointerAddressUtxo,
      scriptDevUtxo,
      negativeLovelaceUtxo,
      poisonedRefScript,
    ];
  }

  it("ignores every individual poisoned UTxO and returns only the 1 genuine campaign from a mixed batch", async () => {
    const genuine = genuineCampaignUtxo();
    const poisons = buildPoisonBatch();
    const mixed = [...poisons.slice(0, 5), genuine, ...poisons.slice(5)];

    const fetcher = {
      fetchAddressUTxOs: vi.fn(async (_addr: string, asset?: string) => {
        if (asset === undefined) return mixed;
        return mixed.filter((u) =>
          u.output.amount.some((a) => a.unit.toLowerCase() === asset.toLowerCase()),
        );
      }),
    } as unknown as IFetcher;

    const listed = await listCampaigns(fetcher, PROTOCOL);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.id).toBe(genuineTokenId);
    expect(listed[0]!.utxo.input.txHash).toBe(genuine.input.txHash);

    // Every poisoned datum fails strict decodeCampaignDatum directly.
    for (const bad of poisons.slice(3, 9)) {
      expect(() => decodeCampaignDatum(bad.output.plutusData!, 0)).toThrow();
    }

    // getCampaign returns null for poisoned campaign token IDs and finds only the genuine one.
    expect(await getCampaign(fetcher, PROTOCOL, poisonTokenId("b3"))).toBeNull();
    expect(await getCampaign(fetcher, PROTOCOL, poisonTokenId("b4"))).toBeNull();
    expect(await getCampaign(fetcher, PROTOCOL, poisonTokenId("b7"))).toBeNull();
    expect(await getCampaign(fetcher, PROTOCOL, poisonTokenId("b8"))).toBeNull();
    expect(await getCampaign(fetcher, PROTOCOL, poisonTokenId("b9"))).toBeNull();
    const found = await getCampaign(fetcher, PROTOCOL, genuineTokenId);
    expect(found?.id).toBe(genuineTokenId);
  });

  it("never selects a poisoned reference script with a different hash or attached token, even when hinted", async () => {
    const foreignHash = resolveScriptHash(FOREIGN_V3_CODE, "V3");
    const wrongRefCborOnly: UTxO = {
      input: { txHash: "31".repeat(32), outputIndex: 0 },
      output: {
        address: PROTOCOL.address,
        amount: [{ unit: "lovelace", quantity: (15n * ADA).toString() }],
        scriptRef: makeScriptRefCbor(FOREIGN_V3_CODE),
      },
    };
    const wrongDeclaredHash: UTxO = {
      input: { txHash: "32".repeat(32), outputIndex: 0 },
      output: {
        address: PROTOCOL.address,
        amount: [{ unit: "lovelace", quantity: (15n * ADA).toString() }],
        scriptHash: foreignHash,
      },
    };
    // Even a matching scriptRef MUST be rejected if it carries a token (spendable!).
    const tokenizedRefScript: UTxO = {
      input: { txHash: "33".repeat(32), outputIndex: 0 },
      output: {
        address: PROTOCOL.address,
        amount: [
          { unit: "lovelace", quantity: (15n * ADA).toString() },
          { unit: genuineUnit, quantity: "1" },
        ],
        scriptRef: makeScriptRefCbor(PROTOCOL.scriptCbor),
        scriptHash: PROTOCOL.scriptHash,
      },
    };
    const genuineRefScript: UTxO = {
      input: { txHash: "34".repeat(32), outputIndex: 0 },
      output: {
        address: PROTOCOL.address,
        amount: [{ unit: "lovelace", quantity: (15n * ADA).toString() }],
        scriptRef: makeScriptRefCbor(PROTOCOL.scriptCbor),
        scriptHash: PROTOCOL.scriptHash,
      },
    };

    const onlyPoisonedFetcher = {
      fetchAddressUTxOs: vi.fn(async () => [
        wrongRefCborOnly,
        wrongDeclaredHash,
        tokenizedRefScript,
      ]),
    } as unknown as IFetcher;

    expect(
      await findReferenceScript(onlyPoisonedFetcher, PROTOCOL, wrongRefCborOnly.input),
    ).toBeNull();
    expect(
      await findReferenceScript(onlyPoisonedFetcher, PROTOCOL, tokenizedRefScript.input),
    ).toBeNull();

    const mixedFetcher = {
      fetchAddressUTxOs: vi.fn(async () => [
        wrongRefCborOnly,
        tokenizedRefScript,
        genuineRefScript,
      ]),
    } as unknown as IFetcher;

    // Even when attacker supplies a poisoned hint, findReferenceScript skips it and finds the real one.
    const picked = await findReferenceScript(
      mixedFetcher,
      PROTOCOL,
      wrongRefCborOnly.input,
    );
    expect(picked?.input.txHash).toBe(genuineRefScript.input.txHash);

    // Passing a poisoned referenceScriptUtxo directly to a tx builder also fails fast.
    const liveCamp = fundedCampaign({ fundingDeadline: NOW + 7 * DAY_MS });
    const partialCamp: Campaign = {
      terms: liveCamp.terms,
      positions: [{ refundTo: ANA_ADDR, units: 10 }],
      evidence: [],
    };
    await expect(
      buildContributeTx({
        provider: mixedFetcher,
        network: "preprod",
        protocol: PROTOCOL,
        payer: {
          changeAddress: ANA_ADDR,
          utxos: [makeKeyUtxo(ANA_ADDR, 100n * ADA, "40".repeat(32), 0)],
        },
        builder: makeOfflineBuilder(),
        referenceScriptUtxo: wrongRefCborOnly,
        now: NOW,
        live: {
          id: genuineTokenId,
          unit: genuineUnit,
          utxo: {
            input: { txHash: "41".repeat(32), outputIndex: 0 },
            output: {
              address: PROTOCOL.address,
              amount: [
                { unit: "lovelace", quantity: campaignBalance(partialCamp).toString() },
                { unit: genuineUnit, quantity: "1" },
              ],
              plutusData: encodeCampaignDatum(partialCamp),
            },
          },
          lovelace: campaignBalance(partialCamp),
          campaign: partialCamp,
        },
        units: 5,
      }),
    ).rejects.toThrow(/does not match campaign script hash/i);
  });

  it("propagates provider outages in getCampaign/listCampaigns/findReferenceScript instead of falsely reporting closed", async () => {
    const failingFetcher = {
      fetchAddressUTxOs: vi.fn(async () => {
        throw new Error("HTTP 503 Service Unavailable");
      }),
    } as unknown as IFetcher;

    await expect(getCampaign(failingFetcher, PROTOCOL, genuineTokenId)).rejects.toThrow(
      /503/,
    );
    await expect(listCampaigns(failingFetcher, PROTOCOL)).rejects.toThrow(/503/);
    await expect(findReferenceScript(failingFetcher, PROTOCOL)).rejects.toThrow(/503/);

    // BlockfrostProvider swallows HTTP errors in fetchAddressUTxOs and returns [].
    // A failed address index must propagate through all three readers.
    const bfOutage = new BlockfrostProvider("https://example.invalid/api/v0");
    vi.spyOn(bfOutage, "fetchAddressUTxOs").mockResolvedValue([]);
    vi.spyOn(bfOutage, "get").mockRejectedValue(JSON.stringify({ status: 502 }));

    await expect(getCampaign(bfOutage, PROTOCOL, genuineTokenId)).rejects.toThrow(/502/);
    await expect(listCampaigns(bfOutage, PROTOCOL)).rejects.toThrow(/502/);
    await expect(findReferenceScript(bfOutage, PROTOCOL)).rejects.toThrow(/502/);

    // A healthy address index and chain tip confirm that the campaign is absent.
    const bfHealthy = new BlockfrostProvider("https://example.invalid/api/v0");
    vi.spyOn(bfHealthy, "fetchAddressUTxOs").mockResolvedValue([]);
    vi.spyOn(bfHealthy, "get").mockImplementation(async (path) =>
      path === "blocks/latest" ? { time: Math.floor(NOW / 1000) } : [],
    );

    expect(await getCampaign(bfHealthy, PROTOCOL, genuineTokenId)).toBeNull();
    expect(await listCampaigns(bfHealthy, PROTOCOL)).toEqual([]);
  });
});

// ===========================================================================
// 2. Boundary & economic-edge bypasses
// ===========================================================================
describe("Part A.2: boundary & economic-edge bypasses", () => {
  it("blocks contributor-slot griefing: goal > minimum * min(max_contributors, 50)", () => {
    // Tightened by Settings (maxContributors = 10 < 50).
    const tightRules = defaultTestRules({ maxContributors: 10 });
    expect(
      validateTerms(validTerms({ minimum: 2, goal: 21 }), tightRules, TX_RANGE),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/10 allowed contributors/i)]));
    expect(
      validateTerms(validTerms({ minimum: 2, goal: 20 }), tightRules, TX_RANGE),
    ).toEqual([]);

    // Hard validator cap of 50 even if Settings raises maxContributors above 50.
    const looseRules = defaultTestRules({ maxContributors: 120 });
    expect(
      validateTerms(validTerms({ minimum: 1, goal: 51 }), looseRules, TX_RANGE),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/50 allowed contributors/i)]));
    expect(
      validateTerms(validTerms({ minimum: 1, goal: 50 }), looseRules, TX_RANGE),
    ).toEqual([]);
  });

  it("blocks developer-as-approver smuggling and duplicate approver keys (including case variants)", async () => {
    const rules = defaultTestRules();

    // Developer key hash smuggled in uppercase.
    expect(
      validateTerms(
        validTerms({ approvers: [DEV_KEY.toUpperCase(), approver1.keyHash], quorum: 2 }),
        rules,
        TX_RANGE,
      ),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/developer cannot be an approver/i)]));

    // Duplicate approver key hash trying to fake quorum = 2 with 1 person.
    expect(
      validateTerms(
        validTerms({
          approvers: [approver1.keyHash, approver1.keyHash.toUpperCase()],
          quorum: 2,
        }),
        rules,
        TX_RANGE,
      ),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/distinct/i)]));

    // Also blocked when selecting approvers in buildPayTx and buildRefundTx.
    const camp = fundedCampaign();
    const live = {
      id: "cc".repeat(32),
      unit: PROTOCOL.policyId + "cc".repeat(32),
      utxo: {
        input: { txHash: "60".repeat(32), outputIndex: 0 },
        output: {
          address: PROTOCOL.address,
          amount: [
            { unit: "lovelace", quantity: campaignBalance(camp).toString() },
            { unit: PROTOCOL.policyId + "cc".repeat(32), quantity: "1" },
          ],
          plutusData: encodeCampaignDatum(camp),
        },
      },
      lovelace: campaignBalance(camp),
      campaign: camp,
    };
    const payer = {
      changeAddress: approver1.address,
      utxos: [
        makeKeyUtxo(approver1.address, 50n * ADA, "61".repeat(32), 0),
        makeKeyUtxo(approver1.address, 5n * ADA, "61".repeat(32), 1),
      ],
    };
    const dummyFetcher = {
      fetchAddressUTxOs: vi.fn(async () => []),
    } as unknown as IFetcher;

    await expect(
      buildPayTx({
        provider: dummyFetcher,
        network: "preprod",
        protocol: PROTOCOL,
        payer,
        builder: makeOfflineBuilder(),
        referenceScriptUtxo: null,
        now: NOW,
        live,
        evidence: "h1",
        approvers: [approver1.keyHash, approver1.keyHash.toUpperCase()],
      }),
    ).rejects.toThrow(/distinct/i);

    await expect(
      buildRefundTx({
        provider: dummyFetcher,
        network: "preprod",
        protocol: PROTOCOL,
        payer,
        builder: makeOfflineBuilder(),
        referenceScriptUtxo: null,
        now: NOW,
        live,
        approvers: [approver1.keyHash, approver1.keyHash],
      }),
    ).rejects.toThrow(/distinct/i);
  });

  it("blocks 365-day lock bypass and non-strict deadline chains", () => {
    const rules = defaultTestRules();
    const farEndRange = { start: NOW, end: NOW + 180 * DAY_MS };

    // 1 ms past 365 days from txRange.start -> rejected even if close to txRange.end.
    expect(
      validateTerms(
        validTerms({
          fundingDeadline: farEndRange.end + DAY_MS,
          milestones: [
            { unitPrice: 3n * ADA, deadline: farEndRange.end + 2 * DAY_MS },
            { unitPrice: 7n * ADA, deadline: farEndRange.start + MAX_CAMPAIGN_SPAN_MS + 1 },
          ],
        }),
        rules,
        farEndRange,
      ),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/365 days/i)]));

    // Exact 365-day boundary passes.
    expect(
      validateTerms(
        validTerms({
          fundingDeadline: farEndRange.end + DAY_MS,
          milestones: [
            { unitPrice: 3n * ADA, deadline: farEndRange.end + 2 * DAY_MS },
            { unitPrice: 7n * ADA, deadline: farEndRange.start + MAX_CAMPAIGN_SPAN_MS },
          ],
        }),
        rules,
        farEndRange,
      ),
    ).toEqual([]);

    // Non-strict: fundingDeadline === txRange.end.
    expect(
      validateTerms(validTerms({ fundingDeadline: TX_RANGE.end }), rules, TX_RANGE),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/funding deadline must be after/i)]));

    // Non-strict: fundingDeadline === milestones[0].deadline.
    const sameDeadline = NOW + 10 * DAY_MS;
    expect(
      validateTerms(
        validTerms({
          fundingDeadline: sameDeadline,
          milestones: [
            { unitPrice: 3n * ADA, deadline: sameDeadline },
            { unitPrice: 7n * ADA, deadline: sameDeadline + DAY_MS },
          ],
        }),
        rules,
        TX_RANGE,
      ),
    ).toEqual(
      expect.arrayContaining([expect.stringMatching(/milestone 1 deadline must be after/i)]),
    );

    // Non-strict: milestones[0].deadline === milestones[1].deadline.
    expect(
      validateTerms(
        validTerms({
          milestones: [
            { unitPrice: 3n * ADA, deadline: NOW + 20 * DAY_MS },
            { unitPrice: 7n * ADA, deadline: NOW + 20 * DAY_MS },
          ],
        }),
        rules,
        TX_RANGE,
      ),
    ).toEqual(
      expect.arrayContaining([expect.stringMatching(/milestone 2 deadline must be after/i)]),
    );
  });

  it("rejects pointer and reward addresses in developer, sponsor, refund_to, and fee_to", () => {
    expect(POINTER_ADDR.startsWith("addr_test1")).toBe(true);
    expect(REWARD_ADDR.startsWith("stake_test1")).toBe(true);

    const rules = defaultTestRules();

    for (const badAddr of [POINTER_ADDR, REWARD_ADDR]) {
      expect(() => encodeAddressData(badAddr)).toThrow(/invalid shelley base or enterprise/i);

      expect(
        validateTerms(validTerms({ developer: badAddr }), rules, TX_RANGE),
      ).toEqual(expect.arrayContaining([expect.stringMatching(/developer address/i)]));

      expect(
        validateTerms(validTerms({ sponsor: badAddr }), rules, TX_RANGE),
      ).toEqual(expect.arrayContaining([expect.stringMatching(/sponsor address/i)]));

      expect(
        validateTerms(
          validTerms({ feeTo: badAddr }),
          defaultTestRules({ feeTo: badAddr }),
          TX_RANGE,
        ),
      ).toEqual(expect.arrayContaining([expect.stringMatching(/fee recipient address/i)]));

      // refund_to in applyContribution rejects pointer & reward addresses.
      const openCamp: Campaign = {
        terms: validTerms(),
        positions: [],
        evidence: [],
      };
      expect(() => applyContribution(openCamp, badAddr, 5)).toThrow(/valid key address/i);
    }

    // Script address is also rejected in developer, sponsor, and refund_to, but allowed in feeTo.
    expect(
      validateTerms(validTerms({ developer: SCRIPT_ADDR }), rules, TX_RANGE),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/developer address/i)]));
    expect(
      validateTerms(validTerms({ sponsor: SCRIPT_ADDR }), rules, TX_RANGE),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/sponsor address/i)]));
    expect(
      validateTerms(
        validTerms({ feeTo: SCRIPT_ADDR }),
        defaultTestRules({ feeTo: SCRIPT_ADDR }),
        TX_RANGE,
      ),
    ).toEqual([]);
  });

  it("blocks creation when Settings.open === false, fee mismatches Settings, or fee > 500 bps", async () => {
    // Settings.open === false
    expect(
      validateTerms(validTerms(), defaultTestRules({ open: false }), TX_RANGE),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/closed by protocol settings/i)]));

    // Fee mismatch against Settings
    expect(
      validateTerms(validTerms({ fee: 100 }), defaultTestRules({ fee: 200 }), TX_RANGE),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/must match protocol settings/i)]));

    // Fee > 500 bps (even if attacker forged a matching rules object)
    expect(
      validateTerms(validTerms({ fee: 501 }), defaultTestRules({ fee: 501 }), TX_RANGE),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/between 0 and 500/i)]));

    // buildCreateCampaignTx refuses to build when on-chain Settings UTxO has open = false.
    const closedSettingsUtxo = makeSettingsUtxo(defaultTestRules({ open: false }));
    const dummyFetcher = {
      fetchAddressUTxOs: vi.fn(async () => []),
    } as unknown as IFetcher;

    await expect(
      buildCreateCampaignTx({
        provider: dummyFetcher,
        network: "preprod",
        protocol: PROTOCOL,
        payer: {
          changeAddress: SPONSOR_ADDR,
          utxos: [
            makeKeyUtxo(SPONSOR_ADDR, 50n * ADA, "70".repeat(32), 0),
            makeKeyUtxo(SPONSOR_ADDR, 5n * ADA, "70".repeat(32), 1),
          ],
        },
        builder: makeOfflineBuilder(),
        referenceScriptUtxo: null,
        settingsUtxo: closedSettingsUtxo,
        now: NOW,
        terms: validTerms(),
      }),
    ).rejects.toThrow(/closed by protocol settings/i);
  });
});

// ===========================================================================
// 3. Cosign deception attacks
// ===========================================================================
describe("Part A.3: cosign deception attacks", () => {
  const tokenName = "ab".repeat(32);
  const unit = PROTOCOL.policyId + tokenName;

  async function buildCraftedPayTx(overrides: {
    devAddress?: string;
    devInlineDatum?: string;
    feeLovelace?: bigint;
    omitFeeOutput?: boolean;
    extraApprover2Input?: UTxO;
    collateralUtxo?: UTxO;
    payer?: TestSigner;
  } = {}) {
    const camp = fundedCampaign();
    const liveUtxo: UTxO = {
      input: { txHash: "80".repeat(32), outputIndex: 0 },
      output: {
        address: PROTOCOL.address,
        amount: [
          { unit: "lovelace", quantity: campaignBalance(camp).toString() },
          { unit, quantity: "1" },
        ],
        plutusData: encodeCampaignDatum(camp),
      },
    };
    const payer = overrides.payer ?? approver1;
    const feeUtxo = makeKeyUtxo(payer.address, 50n * ADA, "81".repeat(32), 0);
    const colUtxo =
      overrides.collateralUtxo ?? makeKeyUtxo(payer.address, 5n * ADA, "82".repeat(32), 0);
    const evidence = "ipfs://QmDeliveryMilestone1";
    const transition = applyPayment(camp, evidence);
    const remaining = campaignBalance(camp) - transition.split.total;
    const feeAmount = overrides.feeLovelace ?? transition.split.fee;

    const parts = [
      spend.plutus({
        utxo: liveUtxo,
        script: { code: PROTOCOL.scriptCbor, version: "V3" },
        redeemer: { data: mConStr1([utf8ToHex(evidence)]), exUnits: BUDGET },
      }),
      ...(overrides.extraApprover2Input
        ? [spend.pubKey({ utxo: overrides.extraApprover2Input })]
        : []),
      output({
        address: PROTOCOL.address,
        value: { lovelace: remaining, [unit]: 1n },
        datum: {
          type: "inline",
          data: { type: "CBOR", content: encodeCampaignDatum(transition.campaign) },
        },
      }),
      output({
        address: overrides.devAddress ?? camp.terms.developer,
        value: { lovelace: transition.split.developer },
        ...(overrides.devInlineDatum
          ? {
              datum: {
                type: "inline" as const,
                data: { type: "CBOR" as const, content: overrides.devInlineDatum },
              },
            }
          : {}),
      }),
      ...(!overrides.omitFeeOutput && feeAmount > 0n
        ? [output({ address: camp.terms.feeTo, value: { lovelace: feeAmount } })]
        : []),
      guard.pubKey({ keyHash: approver1.keyHash }),
      guard.pubKey({ keyHash: approver2.keyHash }),
      collateral({ utxo: colUtxo }),
      validity({ from: NOW - 60_000, until: NOW + 6 * HOUR_MS }),
    ];

    const builder = makeOfflineBuilder();
    const built = await builder.build(parts, {
      payer: {
        changeAddress: payer.address,
        utxos: overrides.extraApprover2Input
          ? [feeUtxo, overrides.extraApprover2Input]
          : [feeUtxo],
      },
    });
    const knownUtxos = [
      feeUtxo,
      colUtxo,
      ...(overrides.extraApprover2Input ? [overrides.extraApprover2Input] : []),
    ];
    return { built, liveUtxo, knownUtxos };
  }

  it("catches stake-credential swap on developer payout address (same payment key, attacker stake key)", async () => {
    const { built, liveUtxo, knownUtxos } = await buildCraftedPayTx({
      devAddress: DEV_STOLEN_STAKE_ADDR,
    });
    const partial = await mergeCosignWitness(built.tx, signWitnessSet(built.tx, approver1));

    const report = await inspectCosignTx({
      cbor: partial,
      campaignAddress: PROTOCOL.address,
      policyId: PROTOCOL.policyId,
      tokenName,
      liveCampaignUtxo: liveUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
      approverKeyHash: approver2.keyHash,
    });

    expect(report.ok).toBe(false);
    expect(report.issues.some((m) => /developer payout/i.test(m))).toBe(true);
  });

  it("catches is_valid = false bit flip after honest approver #1 signed (collateral burn attack)", async () => {
    const { built, liveUtxo, knownUtxos } = await buildCraftedPayTx();
    const honestSigned = await mergeCosignWitness(
      built.tx,
      signWitnessSet(built.tx, approver1),
    );
    const flipped = flipIsValidToFalse(honestSigned);

    // Proof of why this attack is subtle: txHash and Ed25519 signature STILL verify!
    expect(rawBodyHex(flipped)).toBe(rawBodyHex(honestSigned));
    const stillVerified = await signedKeyHashes(flipped);
    expect(stillVerified.map((h) => h.toLowerCase())).toContain(approver1.keyHash);

    // Every cosign/submission guard must reject it.
    const report = await inspectCosignTx({
      cbor: flipped,
      campaignAddress: PROTOCOL.address,
      policyId: PROTOCOL.policyId,
      tokenName,
      liveCampaignUtxo: liveUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
      approverKeyHash: approver2.keyHash,
    });
    expect(report.ok).toBe(false);
    expect(report.issues.some((m) => /is_valid = false/i.test(m))).toBe(true);

    await expect(
      mergeCosignWitness(flipped, signWitnessSet(honestSigned, approver2)),
    ).rejects.toThrow(/is_valid = false/i);

    await expect(
      addCosignature({
        tx: flipped,
        witness: signWitnessSet(honestSigned, approver2),
        builder: makeOfflineBuilder(),
        knownUtxos,
      }),
    ).rejects.toThrow(/is_valid = false/i);

    await expect(
      missingApprovers({ tx: flipped, approvers: [approver1.keyHash, approver2.keyHash] }),
    ).rejects.toThrow(/is_valid = false/i);

    await expect(
      submitSignedTx({
        tx: flipped,
        submitter: { submitTx: vi.fn() },
      }),
    ).rejects.toThrow(/is_valid = false/i);
  });

  it("catches 1-lovelace protocol fee skim and omitted protocol fee output when fee >= 2 ADA", async () => {
    // 1-lovelace skim on 6 ADA fee (5,999,999 lovelace instead of 6,000,000).
    const skimmed = await buildCraftedPayTx({ feeLovelace: 6n * ADA - 1n });
    const skimReport = await inspectCosignTx({
      cbor: skimmed.built.tx,
      campaignAddress: PROTOCOL.address,
      policyId: PROTOCOL.policyId,
      tokenName,
      liveCampaignUtxo: skimmed.liveUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: skimmed.knownUtxos,
      approverKeyHash: approver2.keyHash,
    });
    expect(skimReport.ok).toBe(false);
    expect(skimReport.issues.some((m) => /protocol fee payout.*5999999.*6000000/i.test(m))).toBe(
      true,
    );

    // Completely omitted protocol fee output.
    const omitted = await buildCraftedPayTx({ omitFeeOutput: true });
    const omitReport = await inspectCosignTx({
      cbor: omitted.built.tx,
      campaignAddress: PROTOCOL.address,
      policyId: PROTOCOL.policyId,
      tokenName,
      liveCampaignUtxo: omitted.liveUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: omitted.knownUtxos,
      approverKeyHash: approver2.keyHash,
    });
    expect(omitReport.ok).toBe(false);
    expect(omitReport.issues.some((m) => /protocol fee payout/i.test(m))).toBe(true);
  });

  it("catches hidden extra input from approver #2's wallet (wallet-drain trap while cosigning)", async () => {
    const victimUtxo = makeKeyUtxo(approver2.address, 250n * ADA, "88".repeat(32), 0);
    const { built, liveUtxo, knownUtxos } = await buildCraftedPayTx({
      extraApprover2Input: victimUtxo,
    });

    const report = await inspectCosignTx({
      cbor: built.tx,
      campaignAddress: PROTOCOL.address,
      policyId: PROTOCOL.policyId,
      tokenName,
      liveCampaignUtxo: liveUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos,
      approverKeyHash: approver2.keyHash,
    });

    expect(report.ok).toBe(false);
    expect(report.spendsApproverInputs).toBe(true);
    expect(report.issues.some((m) => /inspecting approver/i.test(m))).toBe(true);

    // Hidden collateral input belonging to approver #2 is also caught.
    const victimCol = makeKeyUtxo(approver2.address, 5n * ADA, "89".repeat(32), 0);
    const colAttack = await buildCraftedPayTx({ collateralUtxo: victimCol });
    const colReport = await inspectCosignTx({
      cbor: colAttack.built.tx,
      campaignAddress: PROTOCOL.address,
      policyId: PROTOCOL.policyId,
      tokenName,
      liveCampaignUtxo: colAttack.liveUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: colAttack.knownUtxos,
      approverKeyHash: approver2.keyHash,
    });
    expect(colReport.ok).toBe(false);
    expect(colReport.spendsApproverInputs).toBe(true);
    expect(colReport.issues.some((m) => /collateral/i.test(m))).toBe(true);

    // Inline datum smuggled onto developer payout is caught off-chain too.
    const datumSmuggle = await buildCraftedPayTx({
      devInlineDatum: serializeData(mConStr0([]), "Mesh"),
    });
    const datumReport = await inspectCosignTx({
      cbor: datumSmuggle.built.tx,
      campaignAddress: PROTOCOL.address,
      policyId: PROTOCOL.policyId,
      tokenName,
      liveCampaignUtxo: datumSmuggle.liveUtxo,
      network: "preprod",
      now: NOW,
      knownUtxos: datumSmuggle.knownUtxos,
      approverKeyHash: approver2.keyHash,
    });
    expect(datumReport.ok).toBe(false);
    expect(datumReport.issues.some((m) => /must not carry a datum/i.test(m))).toBe(true);
  });

  it("preserves exact non-canonical txBody bytes and txHash during mergeCosignWitness without re-encoding", async () => {
    const { built, knownUtxos } = await buildCraftedPayTx();
    const nonCanonical = makeNonCanonicalBodyTx(built.tx);
    const nonCanonicalBody = rawBodyHex(nonCanonical);
    const nonCanonicalHash = core.blake2b
      .hash(core.HexBlob(nonCanonicalBody), 32)
      .toString()
      .toLowerCase();

    // Prove a naive fromCore/toCbor re-encode WOULD mutate body bytes and txHash!
    const reencoded = core.Transaction.fromCore(
      core.Transaction.fromCbor(core.TxCBOR(nonCanonical)).toCore(),
    ).toCbor();
    expect(rawBodyHex(reencoded)).not.toBe(nonCanonicalBody);
    expect(
      core.blake2b.hash(core.HexBlob(rawBodyHex(reencoded)), 32).toString().toLowerCase(),
    ).not.toBe(nonCanonicalHash);

    // Sign the non-canonical tx with approver1, approver2, and an unrequested outsider.
    const ws1 = signWitnessSet(nonCanonical, approver1, true);
    const ws2 = signWitnessSet(nonCanonical, approver2, false);
    const wsOutsider = signWitnessSet(nonCanonical, outsider, true);

    const step1 = await mergeCosignWitness(nonCanonical, ws1, { knownUtxos });
    const step2 = await mergeCosignWitness(step1, ws2, { knownUtxos });
    // Outsider's unrequested witness is stripped by default without touching body.
    const step3 = await mergeCosignWitness(step2, wsOutsider, { knownUtxos });

    expect(rawBodyHex(step1)).toBe(nonCanonicalBody);
    expect(rawBodyHex(step2)).toBe(nonCanonicalBody);
    expect(rawBodyHex(step3)).toBe(nonCanonicalBody);
    expect(step3).toBe(step2);

    const finalTx = core.Transaction.fromCbor(core.TxCBOR(step3));
    expect(finalTx.isValid()).toBe(true);
    const verified = (await signedKeyHashes(step3)).map((h) => h.toLowerCase());
    expect(verified.sort()).toEqual([approver1.keyHash, approver2.keyHash].sort());
  });
});
