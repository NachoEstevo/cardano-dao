import { describe, expect, it, vi } from "vitest";

import { campaignLink, workedReceiptId, workedReceiptLink } from "./campaignLink";
import * as library from "../lib/offchain";
import {
  parseManualSettingsRef,
  parseSessionProtocolJson,
  resolveProtocolState,
  submitCampaignTx,
} from "./protocol";

const SAMPLE_TX_HASH = "aa".repeat(32);
const SAMPLE_BLOCK_HASH = "77".repeat(32);
const SAMPLE_AUTH_HASH = "bb".repeat(28);
const SAMPLE_POLICY_ID = "cc".repeat(28);
const SAMPLE_SCRIPT_HASH = "dd".repeat(28);

// Minimal valid Plutus V3 blueprint validator accepting two parameters and script context.
const FAKE_CAMPAIGN_BLUEPRINT = {
  validators: [
    {
      title: "campaign.campaign.spend",
      compiledCode: "46010100222499",
    },
  ],
};

describe("protocol configuration parsing and blueprint verification", () => {
  it("parses NetworkDeployment, SettingsDeployment, and SettingsRef JSON objects", () => {
    const netDep = parseSessionProtocolJson(
      JSON.stringify({
        settings: {
          seedUtxo: { txHash: SAMPLE_TX_HASH, outputIndex: 0 },
          authKeyHash: SAMPLE_AUTH_HASH,
          applyDelay: 60_000,
        },
        scriptHash: SAMPLE_SCRIPT_HASH,
        referenceScript: { txHash: SAMPLE_TX_HASH, outputIndex: 1 },
      }),
    );
    expect(netDep.ok).toBe(true);
    if (netDep.ok && netDep.override.kind === "deployment") {
      expect(netDep.override.expectedScriptHash).toBe(SAMPLE_SCRIPT_HASH);
      expect(netDep.override.referenceScript).toEqual({
        txHash: SAMPLE_TX_HASH,
        outputIndex: 1,
      });
    }

    const bareDep = parseSessionProtocolJson(
      JSON.stringify({
        seedUtxo: { txHash: SAMPLE_TX_HASH, outputIndex: 2 },
        authKeyHash: SAMPLE_AUTH_HASH,
        applyDelay: 0,
      }),
    );
    expect(bareDep.ok).toBe(true);
    if (bareDep.ok) {
      expect(bareDep.override.kind).toBe("deployment");
    }

    const refJson = parseSessionProtocolJson(
      JSON.stringify({
        policyId: SAMPLE_POLICY_ID,
        tokenName: "73657474696e6773",
        address: "addr_test1wzexample",
      }),
    );
    expect(refJson.ok).toBe(true);
    if (refJson.ok && refJson.override.kind === "settings-ref") {
      expect(refJson.override.settings.policyId).toBe(SAMPLE_POLICY_ID);
      expect(refJson.override.settings.tokenName).toBe("73657474696e6773");
    }
  });

  it("rejects malformed deployment JSON and invalid manual Settings policyId", () => {
    expect(parseSessionProtocolJson("{bad json").ok).toBe(false);
    expect(parseSessionProtocolJson("{}").ok).toBe(false);
    expect(
      parseManualSettingsRef({
        policyId: "not-hex",
        tokenName: "73657474696e6773",
      }).ok,
    ).toBe(false);
    expect(
      parseManualSettingsRef({
        policyId: SAMPLE_POLICY_ID,
        tokenName: "abc",
      }).ok,
    ).toBe(false);
  });

  it("shares the public URL for a saved override of the registered deployment", async () => {
    const deployment = (await library.loadOffChainLibrary()).getDeployment("preprod")!;
    const override = { kind: "deployment" as const, settings: deployment.settings };
    const id = "ab".repeat(32);
    const ready = await resolveProtocolState({ network: "preprod", override });
    expect(campaignLink(id, ready)).toBe(`https://rally-cardano-preprod.vercel.app/#/campaign/${id}`);
    const devnet = await resolveProtocolState({ network: "preprod", override, devnet: true });
    expect(campaignLink(id, devnet)).toBe(`#/campaign/${id}`);
    expect(workedReceiptLink(ready)).toBe(`#/campaign/${workedReceiptId}`);
    expect(workedReceiptLink(devnet)).toBe(`https://rally-cardano-preprod.vercel.app/#/campaign/${workedReceiptId}`);
  });

  it("never loads the public Preprod registry for a local devnet", async () => {
    const state = await resolveProtocolState({
      network: "preprod",
      devnet: true,
      override: null,
      blueprint: null,
    });
    expect(state.status).toBe("undeployed");
  }, 20_000);

  it("reports missing-blueprint when session config is provided without campaign validator", async () => {
    const state = await resolveProtocolState({
      network: "preprod",
      override: {
        kind: "settings-ref",
        settings: { policyId: SAMPLE_POLICY_ID, tokenName: "73657474696e6773", address: "" },
      },
      blueprint: { validators: [{ title: "giftcard.gift_card.mint", compiledCode: "00" }] },
    });
    expect(state.status).toBe("missing-blueprint");
  }, 20_000);

  it("rejects malformed script hashes in every JSON deployment form", () => {
    const settings = {
      seedUtxo: { txHash: SAMPLE_TX_HASH, outputIndex: 0 },
      authKeyHash: SAMPLE_AUTH_HASH,
      applyDelay: 0,
    };
    const reference = { policyId: SAMPLE_POLICY_ID, tokenName: "73657474696e6773" };
    for (const entry of [settings, { settings }, reference]) {
      expect(parseSessionProtocolJson(JSON.stringify({ ...entry, scriptHash: 1 })).ok).toBe(false);
      expect(parseSessionProtocolJson(JSON.stringify(entry)).ok).toBe(true);
    }
  });

  it("blocks a deployment whose recorded hash disagrees with the compiled script", async () => {
    const parsed = parseSessionProtocolJson(
      JSON.stringify({
        settings: {
          seedUtxo: { txHash: SAMPLE_TX_HASH, outputIndex: 0 },
          authKeyHash: SAMPLE_AUTH_HASH,
          applyDelay: 0,
        },
        scriptHash: SAMPLE_SCRIPT_HASH,
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const state = await resolveProtocolState({
      network: "preprod",
      override: parsed.override,
      blueprint: FAKE_CAMPAIGN_BLUEPRINT,
    });

    expect(state).toMatchObject({
      status: "error",
      message: expect.stringContaining(SAMPLE_SCRIPT_HASH),
    });
  }, 20_000);
});

describe("campaign submission receipts", () => {
  it.each([
    {
      name: "a lost response and incomplete receipt",
      submitError: "SUBMIT_FAILED",
      observation: { validContract: true },
      phase: "submission-uncertain",
    },
    {
      name: "a receipt missing its block",
      submitError: null,
      observation: { hash: SAMPLE_TX_HASH, validContract: true },
      phase: "submitted",
    },
    {
      name: "a receipt for a different transaction",
      submitError: null,
      observation: { hash: SAMPLE_BLOCK_HASH, block: SAMPLE_TX_HASH, validContract: true },
      phase: "submitted",
    },
    {
      name: "a confirmed script failure",
      submitError: null,
      observation: { hash: SAMPLE_TX_HASH, block: SAMPLE_BLOCK_HASH, validContract: false },
      phase: "rejected",
    },
    {
      name: "a confirmed successful transaction after a lost response",
      submitError: "SUBMIT_FAILED",
      observation: { hash: SAMPLE_TX_HASH, block: SAMPLE_BLOCK_HASH, validContract: true },
      phase: "confirmed",
    },
  ])("retains the transaction identity for $name", async ({ submitError, observation, phase }) => {
    const offchain = await library.loadOffChainLibrary();
    const submitSignedTx = vi.fn().mockImplementation(() => {
      if (submitError) throw Object.assign(new Error(submitError), { code: submitError });
      return Promise.resolve(SAMPLE_TX_HASH);
    });
    const loader = vi.spyOn(library, "loadOffChainLibrary")
      .mockResolvedValue({ ...offchain, submitSignedTx });
    const tx = {
      txHash: SAMPLE_TX_HASH,
      summary: { fee: 180_000n, action: "contribute", closed: false },
      built: { inputs: [] },
    };
    const summary = { what: "Contribution of 50 tADA", to: "this campaign's contract" };
    const onProgress = vi.fn();
    const input = {
      tx,
      summary,
      provider: { fetchTxInfo: async () => observation },
      wallet: { rawChangeAddressHex: "" },
      onProgress,
    };
    try {
      await expect(submitCampaignTx(input as unknown as Parameters<typeof submitCampaignTx>[0]))
        .resolves.toMatchObject({ phase, txHash: SAMPLE_TX_HASH, summary });
      expect(onProgress).toHaveBeenNthCalledWith(1, {
        phase: "submitting", txHash: SAMPLE_TX_HASH, summary,
      });
      expect(onProgress).toHaveBeenNthCalledWith(2, {
        phase: "confirming", txHash: SAMPLE_TX_HASH, summary, acknowledged: submitError === null,
      });
      expect(submitSignedTx).toHaveBeenCalledTimes(1);
    } finally {
      loader.mockRestore();
    }
  }, 20_000);
});
