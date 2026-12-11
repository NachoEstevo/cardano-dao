// Adapted from cardano-init v0.6.1 (Apache-2.0); modified for Cardao Build.
import {
  BlockfrostProvider,
  core,
  deserializeDatum,
  type IFetcher,
  KoiosProvider,
  mConStr0,
  mConStr1,
  pubKeyAddress,
  scriptAddress,
  serializeAddressObj,
  serializeData,
  YaciProvider,
} from "@meshsdk/core";
import { settingsDatumToData } from "@contracts-library/meshjs";
import { describe, expect, it, vi } from "vitest";

import type { Rules } from "./campaign.js";
import { encodeAddressData, encodeBool } from "./datum.js";
import {
  chainTime,
  decodeSettings,
  defaultRules,
  protocolSettingsData,
  rulesEqual,
  type SettingsDeployment,
  settingsRefFor,
  validateSettingsDeployment,
  validateRules,
} from "./settings.js";

const hashOf = (byte: string) => byte.repeat(28);
const PAY_KEY = hashOf("11");
const PAY_SCRIPT = hashOf("22");
const STAKE_KEY = hashOf("33");
const STAKE_SCRIPT = hashOf("44");

const ENT_KEY = serializeAddressObj(pubKeyAddress(PAY_KEY), 0);
const BASE_KEY_KEY = serializeAddressObj(pubKeyAddress(PAY_KEY, STAKE_KEY, false), 0);
const BASE_KEY_SCRIPT = serializeAddressObj(pubKeyAddress(PAY_KEY, STAKE_SCRIPT, true), 0);
const ENT_SCRIPT = serializeAddressObj(scriptAddress(PAY_SCRIPT), 0);
const BASE_SCRIPT_KEY = serializeAddressObj(scriptAddress(PAY_SCRIPT, STAKE_KEY, false), 0);
const BASE_SCRIPT_SCRIPT = serializeAddressObj(
  scriptAddress(PAY_SCRIPT, STAKE_SCRIPT, true),
  0,
);
const MAINNET_SCRIPT = serializeAddressObj(scriptAddress(PAY_SCRIPT, STAKE_KEY, false), 1);
const POINTER_ADDR = core.Cardano.PointerAddress.fromCredentials(
  0,
  { type: core.Cardano.CredentialType.KeyHash, hash: core.Crypto.Hash28ByteBase16(PAY_KEY) },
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

const DEPLOYMENT: SettingsDeployment = {
  seedUtxo: {
    txHash: "0000000000000000000000000000000000000000000000000000000000000000",
    outputIndex: 0,
  },
  authKeyHash: "00000000000000000000000000000000000000000000000000000000",
  applyDelay: 0,
};

describe("ProtocolSettings off-chain", () => {
  it("retains a valid launch transaction hash in a deployment descriptor", () => {
    const launchTxHash = "ab".repeat(32);
    const recorded = validateSettingsDeployment({
      ...DEPLOYMENT,
      launchTxHash: launchTxHash.toUpperCase(),
    });
    expect(recorded.launchTxHash).toBe(launchTxHash);
    expect(settingsRefFor(recorded, 0)).toEqual(settingsRefFor(DEPLOYMENT, 0));
    expect(validateSettingsDeployment(DEPLOYMENT)).toEqual(DEPLOYMENT);
    expect(() => validateSettingsDeployment({ ...DEPLOYMENT, launchTxHash: "invalid" })).toThrow();
  });

  it("preserves a pending deployment without promoting it to a confirmed record", () => {
    const txHash = "ab".repeat(32);
    const pendingDeployment = { kind: "settings", txHash: txHash.toUpperCase() };
    expect(validateSettingsDeployment({ ...DEPLOYMENT, pendingDeployment })).toEqual({
      ...DEPLOYMENT,
      pendingDeployment: { kind: "settings", txHash },
    });
    expect(() => validateSettingsDeployment({
      ...DEPLOYMENT,
      pendingDeployment,
      launchTxHash: txHash,
    })).toThrow();
  });

  it("derives the settings NFT and address from a deployment", () => {
    const ref = settingsRefFor(DEPLOYMENT, 0);
    expect(ref.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(ref.tokenName).toBe("73657474696e6773"); // "settings"
    expect(ref.address.startsWith("addr_test")).toBe(true);
    expect(settingsRefFor(DEPLOYMENT, 1).address.startsWith("addr1")).toBe(true);
  });

  it("binds the instance to its seed UTxO", () => {
    const other = { ...DEPLOYMENT, seedUtxo: { ...DEPLOYMENT.seedUtxo, outputIndex: 1 } };
    expect(settingsRefFor(other, 0).policyId).not.toBe(
      settingsRefFor(DEPLOYMENT, 0).policyId,
    );
  });

  it("encodes Rules inside Constr(0, [Constr(0, [Bool, Int, Int, Int, Address])])", () => {
    const rules = defaultRules(BASE_KEY_KEY);
    const decoded = deserializeDatum(serializeData(protocolSettingsData(rules), "Mesh"));
    expect(decoded.constructor).toBe(0n);
    expect(decoded.fields).toHaveLength(1);
    expect(decoded.fields[0].constructor).toBe(0n);
    expect(decoded.fields[0].fields).toHaveLength(5);
  });

  it.each([
    ["enterprise key", ENT_KEY, 0 as const],
    ["base key + key stake", BASE_KEY_KEY, 0 as const],
    ["base key + script stake", BASE_KEY_SCRIPT, 0 as const],
    ["enterprise script", ENT_SCRIPT, 0 as const],
    ["base script + key stake", BASE_SCRIPT_KEY, 0 as const],
    ["base script + script stake", BASE_SCRIPT_SCRIPT, 0 as const],
    ["mainnet script + key stake", MAINNET_SCRIPT, 1 as const],
  ])("round-trips Rules with %s feeTo address", (_label, feeTo, networkId) => {
    const current: Rules = {
      open: true,
      minQuorum: 2,
      maxContributors: 50,
      fee: 200,
      feeTo,
    };
    const next: Rules = {
      open: false,
      minQuorum: 3,
      maxContributors: 25,
      fee: 500,
      feeTo,
    };
    const cbor = serializeData(
      settingsDatumToData({
        current: protocolSettingsData(current),
        next: protocolSettingsData(next),
        nextApply: 1_750_000_000_000,
      }),
      "Mesh",
    );
    const decoded = decodeSettings(cbor, networkId);
    expect(decoded.state).toEqual({
      rules: current,
      pending: { rules: next, applyAfter: 1_750_000_000_000 },
    });
    expect(serializeData(settingsDatumToData(decoded.datum), "Mesh")).toBe(cbor);
  });

  it("decodes a datum with no pending proposal", () => {
    const rules = defaultRules(ENT_KEY);
    const cbor = serializeData(
      settingsDatumToData({
        current: protocolSettingsData(rules),
        next: null,
        nextApply: null,
      }),
      "Mesh",
    );
    expect(decodeSettings(cbor, 0).state).toEqual({ rules, pending: null });
  });

  it("validates Rules bounds and compares Rules equality", () => {
    const base = defaultRules(BASE_KEY_KEY);
    expect(validateRules(base)).toEqual([]);
    expect(rulesEqual(base, { ...base })).toBe(true);
    expect(rulesEqual(base, { ...base, open: false })).toBe(false);
    expect(rulesEqual(base, { ...base, feeTo: ENT_KEY })).toBe(false);

    expect(validateRules({ ...base, minQuorum: 0 })).toHaveLength(1);
    expect(validateRules({ ...base, minQuorum: 6 })).toHaveLength(1);
    expect(validateRules({ ...base, maxContributors: 0 })).toHaveLength(1);
    expect(validateRules({ ...base, fee: -1 })).toHaveLength(1);
    expect(validateRules({ ...base, fee: 501 })).toHaveLength(1);
    expect(validateRules({ ...base, feeTo: POINTER_ADDR })).toHaveLength(1);
    expect(validateRules({ ...base, feeTo: REWARD_ADDR })).toHaveLength(1);
    expect(validateRules({ ...base, feeTo: "invalid" })).toHaveLength(1);
    expect(() => protocolSettingsData({ ...base, fee: 501 })).toThrow(/Invalid protocol rules/);
  });

  it("rejects malformed and out-of-bounds Settings datums", () => {
    const mkCbor = (current: unknown, next: unknown = null, nextApply: number | null = null) =>
      serializeData(
        settingsDatumToData({
          current: current as never,
          next: next as never,
          nextApply,
        }),
        "Mesh",
      );

    // Wrong outer shape (old pause_protocol boolean, wrong constructor, wrong field count)
    expect(() => decodeSettings(mkCbor(mConStr0([encodeBool(false)])), 0)).toThrow(
      /Malformed datum/,
    );
    expect(() => decodeSettings(mkCbor(mConStr1([mConStr0([])])), 0)).toThrow(
      /Malformed datum/,
    );
    expect(() =>
      decodeSettings(
        mkCbor(mConStr0([mConStr0([encodeBool(true), 1, 50, 200])])),
        0,
      ),
    ).toThrow(/5 fields/);

    // Out-of-bounds Rules fields
    const addrData = encodeAddressData(ENT_KEY);
    expect(() =>
      decodeSettings(mkCbor(mConStr0([mConStr0([encodeBool(true), 0, 50, 200, addrData])])), 0),
    ).toThrow(/positive integer/);
    expect(() =>
      decodeSettings(mkCbor(mConStr0([mConStr0([encodeBool(true), 6, 50, 200, addrData])])), 0),
    ).toThrow(/minQuorum/);
    expect(() =>
      decodeSettings(mkCbor(mConStr0([mConStr0([encodeBool(true), 1, 0, 200, addrData])])), 0),
    ).toThrow(/positive integer/);
    expect(() =>
      decodeSettings(mkCbor(mConStr0([mConStr0([encodeBool(true), 1, 50, 501, addrData])])), 0),
    ).toThrow(/fee/);
    expect(() =>
      decodeSettings(mkCbor(mConStr0([mConStr0([encodeBool(true), 1, 50, -1, addrData])])), 0),
    ).toThrow(/non-negative integer/);

    // Pointer stake credential in fee_to
    const pointerAddrData = mConStr0([mConStr0([PAY_KEY]), mConStr0([mConStr1([1, 2, 3])])]);
    expect(() =>
      decodeSettings(
        mkCbor(mConStr0([mConStr0([encodeBool(true), 1, 50, 200, pointerAddrData])])),
        0,
      ),
    ).toThrow(/Malformed datum/);

    // Mismatched next and next_apply
    const validCurrent = protocolSettingsData(defaultRules(ENT_KEY));
    expect(() => decodeSettings(mkCbor(validCurrent, validCurrent, null), 0)).toThrow(
      /next and next_apply/,
    );
    expect(() => decodeSettings(mkCbor(validCurrent, null, 1_750_000_000_000), 0)).toThrow(
      /next and next_apply/,
    );
  });
});

describe("chainTime provider support", () => {
  it("reads chain time through fetchLatestBlock on Koios, Blockfrost, and Yaci without hitting blocks/latest on Koios", async () => {
    const koios = new KoiosProvider("preprod");
    const koiosGet = vi.spyOn(koios, "get").mockRejectedValue(new Error("404 Not Found"));
    const koiosLatest = vi
      .spyOn(koios, "fetchLatestBlock")
      .mockResolvedValue({ time: 1_750_000_100 } as never);
    expect(await chainTime(koios)).toBe(1_750_000_100_000);
    expect(koiosLatest).toHaveBeenCalledTimes(1);
    expect(koiosGet).not.toHaveBeenCalled();

    const bf = new BlockfrostProvider("https://example.invalid/api/v0");
    vi.spyOn(bf, "get").mockResolvedValue({ time: 1_750_000_200 } as never);
    expect(await chainTime(bf)).toBe(1_750_000_200_000);

    const yaci = new YaciProvider("http://localhost:8080/api/v1/");
    vi.spyOn(yaci, "fetchLatestBlock").mockResolvedValue({ time: 1_750_000_300 } as never);
    expect(await chainTime(yaci)).toBe(1_750_000_300_000);
  });

  it("falls back to Koios tip endpoint when fetchLatestBlock fails or blocks/latest returns 404", async () => {
    const koios = new KoiosProvider("preprod");
    vi.spyOn(koios, "fetchLatestBlock").mockRejectedValue(new Error("block_info denied"));
    const koiosGet = vi
      .spyOn(koios, "get")
      .mockResolvedValue([{ block_time: 1_750_000_400 }] as never);
    expect(await chainTime(koios)).toBe(1_750_000_400_000);
    expect(koiosGet).toHaveBeenCalledWith("tip");

    const getOnlyKoiosMock = {
      get: vi.fn(async (path: string) => {
        if (path === "blocks/latest") throw new Error("404 Not Found");
        if (path === "tip") return [{ block_time: 1_750_000_500 }];
        throw new Error(`unexpected path ${path}`);
      }),
    } as unknown as IFetcher;
    expect(await chainTime(getOnlyKoiosMock)).toBe(1_750_000_500_000);
  });

  it("fails closed on provider errors and invalid, zero, missing, or non-finite timestamps", async () => {
    const koios = new KoiosProvider("preprod");
    vi.spyOn(koios, "fetchLatestBlock").mockRejectedValue(new Error("503 Service Unavailable"));
    vi.spyOn(koios, "get").mockRejectedValue(new Error("503 Service Unavailable"));
    await expect(chainTime(koios)).rejects.toThrow(/503/);

    for (const bad of [{}, { time: 0 }, { time: -5 }, { time: Number.NaN }, { time: "abc" }, []]) {
      const fetcher = {
        fetchLatestBlock: async () => bad,
      } as unknown as IFetcher;
      await expect(chainTime(fetcher)).rejects.toThrow(/timestamp/i);
    }
  });
});
