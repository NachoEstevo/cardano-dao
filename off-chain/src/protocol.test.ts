import {
  BlockfrostProvider,
  core,
  type IFetcher,
  KoiosProvider,
  mConStr0,
  pubKeyAddress,
  serializeAddressObj,
  serializeData,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";
import { describe, expect, it, vi } from "vitest";

import type { Blueprint } from "./blueprint.js";
import { type Campaign, encodeCampaignDatum, type Terms } from "./campaign.js";
import { parseAddress } from "./datum.js";
import {
  DEPLOYMENTS,
  getDeployment,
  type NetworkDeployment,
  verifyDeploymentScriptHash,
} from "./deployments.js";
import {
  campaignAddress,
  type CampaignProtocol,
  campaignTokenName,
  findReferenceScript,
  getCampaign,
  hasCampaignValidator,
  isMatchingReferenceScriptUtxo,
  listCampaigns,
  parseLiveCampaign,
  resolveCampaignProtocol,
} from "./protocol.js";
import { findSettingsUtxo, type SettingsRef } from "./settings.js";

// Minimal valid Plutus V3 blueprint validator accepting two parameters and
// script context: `(program 1.1.0 (lam a (lam b (lam ctx (con unit ())))))`.
const MINIMAL_V3_COMPILED_CODE = "46010100222499";

function keyAddr(fill: string): string {
  return serializeAddressObj(pubKeyAddress(fill.repeat(28), "99".repeat(28)), 0);
}

const SETTINGS_REF: SettingsRef = {
  policyId: "bb".repeat(28),
  tokenName: "73657474696e6773",
  address: serializeAddressObj(pubKeyAddress("cc".repeat(28)), 0),
};

function sampleTerms(): Terms {
  return {
    title: "Community Pump",
    brief: "Build and test a solar water pump.",
    developer: keyAddr("01"),
    sponsor: keyAddr("02"),
    reserve: 10_000_000n,
    approvers: ["03".repeat(28), "04".repeat(28)],
    quorum: 2,
    goal: 100,
    minimum: 2,
    fundingDeadline: 1_800_000_000_000,
    milestones: [
      { unitPrice: 3_000_000n, deadline: 1_800_010_000_000 },
      { unitPrice: 7_000_000n, deadline: 1_800_020_000_000 },
    ],
    fee: 200,
    feeTo: keyAddr("05"),
  };
}

function sampleCampaign(): Campaign {
  return {
    terms: sampleTerms(),
    positions: [{ refundTo: keyAddr("06"), units: 25 }],
    evidence: [],
  };
}

function mockFetcher(
  fetchAddressUTxOs: IFetcher["fetchAddressUTxOs"],
): IFetcher {
  return {
    fetchAddressUTxOs,
  } as unknown as IFetcher;
}

describe("deployments", () => {
  it("records public networks as undeployed until published", () => {
    expect(DEPLOYMENTS.preprod).toBeNull();
    expect(DEPLOYMENTS.preview).toBeNull();
    expect(DEPLOYMENTS.mainnet).toBeNull();
    expect(getDeployment("preprod")).toBeNull();
  });

  it("verifies matching and mismatched compiled script hashes", () => {
    const deployment: NetworkDeployment = {
      settings: {
        seedUtxo: { txHash: "aa".repeat(32), outputIndex: 0 },
        authKeyHash: "11".repeat(28),
        applyDelay: 0,
      },
      scriptHash: "Ab".repeat(28),
    };

    expect(verifyDeploymentScriptHash(deployment, "ab".repeat(28))).toEqual({
      ok: true,
      scriptHash: "ab".repeat(28),
    });

    const mismatch = verifyDeploymentScriptHash(deployment, "cd".repeat(28));
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.expectedScriptHash).toBe("ab".repeat(28));
      expect(mismatch.compiledScriptHash).toBe("cd".repeat(28));
      expect(mismatch.message).toMatch(/does not match/i);
    }
  });
});

describe("campaignTokenName", () => {
  it("matches Aiken blake2b_256(serialise_data(OutputReference)) golden vector", () => {
    // Golden vector from on-chain OutputReference { transaction_id: 00..00, output_index: 0 }.
    expect(
      campaignTokenName({ txHash: "00".repeat(32), outputIndex: 0 }),
    ).toBe("a2e5e227858e84f1a8f9b0c1246e6cbc9336d707d43ba43d0e1cb7c51c45f4c9");
  });

  it("produces distinct 32-byte hex names for different seeds", () => {
    const a = campaignTokenName({ txHash: "aa".repeat(32), outputIndex: 0 });
    const b = campaignTokenName({ txHash: "aa".repeat(32), outputIndex: 1 });
    const c = campaignTokenName({ txHash: "bb".repeat(32), outputIndex: 0 });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set([a, b, c]).size).toBe(3);
  });

  it("rejects malformed seed inputs", () => {
    expect(() => campaignTokenName({ txHash: "abcd", outputIndex: 0 })).toThrow(/txHash/i);
    expect(() => campaignTokenName({ txHash: "aa".repeat(32), outputIndex: -1 })).toThrow(
      /outputIndex/i,
    );
  });
});

describe("protocol resolution", () => {
  it("degrades cleanly when blueprint is missing or lacks campaign validator", () => {
    expect(hasCampaignValidator(null)).toBe(false);
    expect(
      hasCampaignValidator({
        validators: [{ title: "giftcard.redeem.spend", compiledCode: "48010100224801" }],
      }),
    ).toBe(false);

    expect(() =>
      resolveCampaignProtocol({
        settings: SETTINGS_REF,
        networkId: 0,
        blueprint: null,
      }),
    ).toThrow(/not built yet/i);

    expect(() =>
      resolveCampaignProtocol({
        settings: SETTINGS_REF,
        networkId: 0,
        blueprint: {
          validators: [{ title: "giftcard.redeem.spend", compiledCode: "48010100224801" }],
        },
      }),
    ).toThrow(/not found in blueprint/i);
  });

  it("derives deterministic stake-less address from script hash", () => {
    const hash = "ab".repeat(28);
    const addr = campaignAddress(hash, 0);
    const parsed = parseAddress(addr);
    expect(parsed).toEqual({
      networkId: 0,
      payment: { kind: "script", hash },
      stake: null,
    });
  });

  it("parameterizes a blueprint validator and binds hash to Settings", () => {
    // Use real Plutus V3 compiled code from a minimal 2-param UPLC script:
    // (program 1.1.0 (lam a (lam b (con unit ()))))
    const bp: Blueprint = {
      validators: [
        {
          title: "campaign.campaign.spend",
          compiledCode: MINIMAL_V3_COMPILED_CODE,
        },
      ],
    };
    expect(hasCampaignValidator(bp)).toBe(true);
    const p1 = resolveCampaignProtocol({ settings: SETTINGS_REF, networkId: 0, blueprint: bp });
    const p2 = resolveCampaignProtocol({
      settings: { ...SETTINGS_REF, policyId: "dd".repeat(28) },
      networkId: 0,
      blueprint: bp,
    });
    expect(p1.scriptHash).toMatch(/^[0-9a-f]{56}$/);
    expect(p1.policyId).toBe(p1.scriptHash);
    expect(p1.address).toBe(campaignAddress(p1.scriptHash, 0));
    expect(p1.scriptHash).not.toBe(p2.scriptHash);
  });
});

describe("listCampaigns, getCampaign and findReferenceScript", () => {
  const protocol: CampaignProtocol = {
    settings: SETTINGS_REF,
    networkId: 0,
    scriptCbor: "47" + MINIMAL_V3_COMPILED_CODE,
    scriptHash: "ab".repeat(28),
    policyId: "ab".repeat(28),
    address: campaignAddress("ab".repeat(28), 0),
  };

  const tokenA = campaignTokenName({ txHash: "11".repeat(32), outputIndex: 0 });
  const tokenB = campaignTokenName({ txHash: "22".repeat(32), outputIndex: 1 });
  const unitA = protocol.policyId + tokenA;
  const unitB = protocol.policyId + tokenB;
  const campaignA = sampleCampaign();
  const validUtxoA: UTxO = {
    input: { txHash: "aa".repeat(32), outputIndex: 0 },
    output: {
      address: protocol.address,
      amount: [
        { unit: "lovelace", quantity: "260000000" },
        { unit: unitA, quantity: "1" },
      ],
      plutusData: encodeCampaignDatum(campaignA),
    },
  };

  it("lists valid live campaigns and ignores junk or reference-script UTxOs", async () => {
    const junkUtxos: UTxO[] = [
      // Tokenless ADA-only junk
      {
        input: { txHash: "01".repeat(32), outputIndex: 0 },
        output: {
          address: protocol.address,
          amount: [{ unit: "lovelace", quantity: "2000000" }],
        },
      },
      // Reference script UTxO
      {
        input: { txHash: "02".repeat(32), outputIndex: 0 },
        output: {
          address: protocol.address,
          amount: [{ unit: "lovelace", quantity: "25000000" }],
          scriptHash: protocol.scriptHash,
        },
      },
      // Wrong policy token
      {
        input: { txHash: "03".repeat(32), outputIndex: 0 },
        output: {
          address: protocol.address,
          amount: [
            { unit: "lovelace", quantity: "2000000" },
            { unit: "ff".repeat(28) + tokenB, quantity: "1" },
          ],
          plutusData: encodeCampaignDatum(campaignA),
        },
      },
      // Quantity != 1
      {
        input: { txHash: "04".repeat(32), outputIndex: 0 },
        output: {
          address: protocol.address,
          amount: [
            { unit: "lovelace", quantity: "2000000" },
            { unit: unitB, quantity: "2" },
          ],
          plutusData: encodeCampaignDatum(campaignA),
        },
      },
      // Foreign asset attached alongside valid campaign token
      {
        input: { txHash: "05".repeat(32), outputIndex: 0 },
        output: {
          address: protocol.address,
          amount: [
            { unit: "lovelace", quantity: "2000000" },
            { unit: unitB, quantity: "1" },
            { unit: "ee".repeat(28) + "01", quantity: "1" },
          ],
          plutusData: encodeCampaignDatum(campaignA),
        },
      },
      // Valid token with malformed datum
      {
        input: { txHash: "06".repeat(32), outputIndex: 0 },
        output: {
          address: protocol.address,
          amount: [
            { unit: "lovelace", quantity: "2000000" },
            { unit: unitB, quantity: "1" },
          ],
          plutusData: serializeData(mConStr0([42]), "Mesh"),
        },
      },
      // Valid token with scriptRef attached (forbidden by spec)
      {
        input: { txHash: "07".repeat(32), outputIndex: 0 },
        output: {
          address: protocol.address,
          amount: [
            { unit: "lovelace", quantity: "2000000" },
            { unit: unitB, quantity: "1" },
          ],
          plutusData: encodeCampaignDatum(campaignA),
          scriptHash: protocol.scriptHash,
        },
      },
      // Valid live campaign
      validUtxoA,
    ];

    const fetcher = mockFetcher(vi.fn(async () => junkUtxos));
    const live = await listCampaigns(fetcher, protocol);
    expect(live).toHaveLength(1);
    expect(live[0]!.id).toBe(tokenA);
    expect(live[0]!.lovelace).toBe(260_000_000n);
    expect(live[0]!.campaign).toEqual(campaignA);
    expect(parseLiveCampaign(junkUtxos[0]!, protocol)).toBeNull();

    // Live BlockfrostProvider / YaciProvider responses set scriptHash to null
    // when no reference script is attached.
    const liveProviderShapeUtxo: UTxO = {
      ...validUtxoA,
      output: {
        ...validUtxoA.output,
        scriptHash: null as unknown as string,
      },
    };
    const parsedFromProvider = parseLiveCampaign(liveProviderShapeUtxo, protocol);
    expect(parsedFromProvider?.id).toBe(tokenA);
  });

  it("distinguishes missing/closed campaign (null) from provider errors in getCampaign", async () => {
    const emptyFetcher = mockFetcher(vi.fn(async () => []));
    expect(await getCampaign(emptyFetcher, protocol, tokenA)).toBeNull();
    expect(await getCampaign(emptyFetcher, protocol, "not-a-hex-id")).toBeNull();

    const foundFetcher = mockFetcher(vi.fn(async () => [validUtxoA]));
    const found = await getCampaign(foundFetcher, protocol, tokenA);
    expect(found?.id).toBe(tokenA);

    const failingFetcher = mockFetcher(
      vi.fn(async () => {
        throw new Error("provider 503 unavailable");
      }),
    );
    await expect(getCampaign(failingFetcher, protocol, tokenA)).rejects.toThrow(
      /503 unavailable/,
    );
    await expect(listCampaigns(failingFetcher, protocol)).rejects.toThrow(
      /503 unavailable/,
    );
  });

  it("finds a tokenless reference script with matching hash and rejects mismatches", async () => {
    // Use real scriptRef CBOR derived from a valid Plutus V3 script so
    // `core.fromScriptRef` verifies the hash end to end.
    const bp: Blueprint = {
      validators: [
        {
          title: "campaign.campaign.spend",
          compiledCode: MINIMAL_V3_COMPILED_CODE,
        },
      ],
    };
    const realProtocol = resolveCampaignProtocol({
      settings: SETTINGS_REF,
      networkId: 0,
      blueprint: bp,
    });
    const otherProtocol = resolveCampaignProtocol({
      settings: { ...SETTINGS_REF, policyId: "dd".repeat(28) },
      networkId: 0,
      blueprint: bp,
    });

    const goodRefCbor = core
      .toScriptRef({ code: realProtocol.scriptCbor, version: "V3" })
      .toCbor()
      .toString();
    const wrongRefCbor = core
      .toScriptRef({ code: otherProtocol.scriptCbor, version: "V3" })
      .toCbor()
      .toString();

    const tokenizedRef: UTxO = {
      input: { txHash: "10".repeat(32), outputIndex: 0 },
      output: {
        address: realProtocol.address,
        amount: [
          { unit: "lovelace", quantity: "25000000" },
          { unit: realProtocol.policyId + tokenA, quantity: "1" },
        ],
        scriptHash: realProtocol.scriptHash,
        scriptRef: goodRefCbor,
      },
    };
    const wrongHashRef: UTxO = {
      input: { txHash: "20".repeat(32), outputIndex: 0 },
      output: {
        address: realProtocol.address,
        amount: [{ unit: "lovelace", quantity: "25000000" }],
        scriptHash: otherProtocol.scriptHash,
        scriptRef: wrongRefCbor,
      },
    };
    const spoofedHashRef: UTxO = {
      input: { txHash: "25".repeat(32), outputIndex: 0 },
      output: {
        address: realProtocol.address,
        amount: [{ unit: "lovelace", quantity: "25000000" }],
        scriptHash: realProtocol.scriptHash,
        scriptRef: wrongRefCbor,
      },
    };
    const goodRef1: UTxO = {
      input: { txHash: "30".repeat(32), outputIndex: 0 },
      output: {
        address: realProtocol.address,
        amount: [{ unit: "lovelace", quantity: "25000000" }],
        scriptHash: realProtocol.scriptHash,
        scriptRef: goodRefCbor,
      },
    };
    const goodRef2: UTxO = {
      input: { txHash: "40".repeat(32), outputIndex: 1 },
      output: {
        address: realProtocol.address,
        amount: [{ unit: "lovelace", quantity: "25000000" }],
        scriptHash: realProtocol.scriptHash,
        scriptRef: goodRefCbor,
      },
    };

    const onlyBad = mockFetcher(vi.fn(async () => [tokenizedRef, wrongHashRef]));
    expect(await findReferenceScript(onlyBad, realProtocol)).toBeNull();
    const hashOnly = { ...goodRef1, output: { ...goodRef1.output, scriptRef: undefined } };
    const inconsistent = { ...goodRef1, output: { ...goodRef1.output, scriptHash: otherProtocol.scriptHash } };
    for (const incomplete of [hashOnly, spoofedHashRef, inconsistent]) {
      expect(isMatchingReferenceScriptUtxo(incomplete, realProtocol)).toBe(false);
      const fetcher = mockFetcher(vi.fn(async () => [incomplete]));
      await expect(findReferenceScript(fetcher, realProtocol)).rejects.toThrow(/verify.*reference script/i);
    }

    const withGood = mockFetcher(
      vi.fn(async () => [tokenizedRef, wrongHashRef, hashOnly, goodRef1, goodRef2]),
    );
    expect(await findReferenceScript(withGood, realProtocol)).toEqual(goodRef1);
    expect(
      await findReferenceScript(withGood, realProtocol, {
        txHash: goodRef2.input.txHash,
        outputIndex: 1,
      }),
    ).toEqual(goodRef2);
  });

  it("rejects under-backed or over-backed campaign UTxOs and duplicate live NFTs or outpoints", async () => {
    const underBacked: UTxO = {
      ...validUtxoA,
      input: { txHash: "b1".repeat(32), outputIndex: 0 },
      output: {
        ...validUtxoA.output,
        amount: [
          { unit: "lovelace", quantity: "259999999" },
          { unit: unitA, quantity: "1" },
        ],
      },
    };
    const overBacked: UTxO = {
      ...validUtxoA,
      input: { txHash: "b2".repeat(32), outputIndex: 0 },
      output: {
        ...validUtxoA.output,
        amount: [
          { unit: "lovelace", quantity: "260000001" },
          { unit: unitA, quantity: "1" },
        ],
      },
    };
    expect(parseLiveCampaign(underBacked, protocol)).toBeNull();
    expect(parseLiveCampaign(overBacked, protocol)).toBeNull();

    const duplicateNft: UTxO = {
      ...validUtxoA,
      input: { txHash: "b3".repeat(32), outputIndex: 1 },
    };
    const dupNftFetcher = mockFetcher(vi.fn(async () => [validUtxoA, duplicateNft]));
    await expect(listCampaigns(dupNftFetcher, protocol)).rejects.toThrow(/multiple live utxos/i);
    await expect(getCampaign(dupNftFetcher, protocol, tokenA)).rejects.toThrow(
      /multiple live utxos/i,
    );

    const dupOutpointFetcher = mockFetcher(vi.fn(async () => [validUtxoA, validUtxoA]));
    await expect(listCampaigns(dupOutpointFetcher, protocol)).rejects.toThrow(
      /duplicate outpoint/i,
    );
    await expect(getCampaign(dupOutpointFetcher, protocol, tokenA)).rejects.toThrow(
      /duplicate outpoint/i,
    );
  });

  it("reports an unavailable address index even when the chain tip is healthy", async () => {
    const provider = new BlockfrostProvider("https://example.invalid/api/v0");
    vi.spyOn(provider, "fetchAddressUTxOs").mockResolvedValue([]);
    vi.spyOn(provider, "get").mockImplementation(async (path) => {
      if (path === "blocks/latest") return { time: 1_750_000_000 };
      throw JSON.stringify({ status: 503 });
    });
    await expect(listCampaigns(provider, protocol)).rejects.toThrow(/503/);
    await expect(findSettingsUtxo(provider, SETTINGS_REF)).rejects.toThrow(/503/);
  });

  it("probes tip health on empty responses for Koios, Blockfrost, and Yaci and fails closed on outages", async () => {
    const koios = new KoiosProvider("preprod");
    vi.spyOn(koios, "fetchAddressUTxOs").mockResolvedValue([]);
    const index = vi.spyOn(koios, "post").mockResolvedValue([{ address: protocol.address, utxo_set: [] }]);
    const koiosTip = vi
      .spyOn(koios, "fetchLatestBlock")
      .mockResolvedValue({ time: 1_750_000_000 } as never);
    expect(await listCampaigns(koios, protocol)).toEqual([]);
    expect(koiosTip).toHaveBeenCalledTimes(1);
    expect(index).toHaveBeenCalledWith("address_info", { _addresses: [protocol.address] });
    index.mockResolvedValueOnce([{ address: protocol.address, utxo_set: [{}] }]);
    await expect(getCampaign(koios, protocol, tokenA)).rejects.toThrow(/inconsistent/);

    koiosTip.mockRejectedValueOnce(new Error("Koios 503"));
    vi.spyOn(koios, "get").mockRejectedValueOnce(new Error("Koios 503"));
    await expect(getCampaign(koios, protocol, tokenA)).rejects.toThrow(/Koios 503/);

    const bf = new BlockfrostProvider("https://example.invalid/api/v0");
    vi.spyOn(bf, "fetchAddressUTxOs").mockResolvedValue([]);
    const bfTip = vi
      .spyOn(bf, "get")
      .mockImplementation(async (path) => path === "blocks/latest" ? { time: 1_750_000_000 } : []);
    expect(await listCampaigns(bf, protocol)).toEqual([]);
    expect(bfTip).toHaveBeenCalledWith("blocks/latest");
    expect(bfTip).toHaveBeenCalledWith(`addresses/${protocol.address}/utxos?page=1`);
    bfTip.mockRejectedValueOnce(JSON.stringify({ status: 404, data: { status_code: 404, error: "Not Found" } }));
    expect(await getCampaign(bf, protocol, tokenA)).toBeNull();
    expect(bfTip).toHaveBeenCalledWith(`addresses/${protocol.address}/utxos/${unitA}?page=1`);
    bfTip.mockRejectedValueOnce(JSON.stringify({ status: 404, data: "route not found" }));
    await expect(listCampaigns(bf, protocol)).rejects.toThrow(/HTTP 404/);

    const yaci = new YaciProvider("http://localhost:8080/api/v1/");
    vi.spyOn(yaci, "fetchAddressUTxOs").mockResolvedValue([]);
    const yaciIndex = vi.spyOn(yaci, "get").mockResolvedValue([]);
    const yaciTip = vi
      .spyOn(yaci, "fetchLatestBlock")
      .mockResolvedValue({ time: 1_750_000_000 } as never);
    expect(await listCampaigns(yaci, protocol)).toEqual([]);
    expect(yaciTip).toHaveBeenCalledTimes(1);
    yaciIndex.mockResolvedValueOnce({});
    await expect(listCampaigns(yaci, protocol)).rejects.toThrow(/inconsistent/);
    yaciTip.mockRejectedValueOnce(new Error("Yaci offline"));
    await expect(listCampaigns(yaci, protocol)).rejects.toThrow(/Yaci offline/);
  });
});
