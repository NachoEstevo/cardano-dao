import {
  core, DEFAULT_PROTOCOL_PARAMETERS as params, DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST, type IFetcher,
  mConStr0, mConStr1, pubKeyAddress, serializeAddressObj, serializeData, TxBuilder,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import { getDeployment } from "./deployments.js";
import { assertLaunchDeployment, launchKeys } from "./launch.js";
import { hasCampaignValidator, resolveCampaignProtocol } from "./protocol.js";
import { protocolSettingsData, settingsRefFor } from "./settings.js";
import { buildCreateCampaignTx, DEFAULT_COSIGN_TTL_MS } from "./transactions.js";

const now = 1_800_000_000_000;
const key = (i: number) => i.toString(16).padStart(56, "0");
const address = (i: number) => serializeAddressObj(pubKeyAddress(key(i), key(i + 100)), 0);
const rules = { open: true, minQuorum: 1, maxContributors: 7, fee: 200, feeTo: address(10) };
const terms = {
  title: "Joint launch", brief: "Publish a test release.\nBoth teams can install it.",
  sponsor: address(1), developer: address(2), approvers: [key(3), key(4), key(1)], quorum: 2,
  goal: 4, minimum: 1, fundingDeadline: now + 86_400_000, reserve: 9_000_000n, fee: rules.fee, feeTo: rules.feeTo,
  milestones: [{ unitPrice: 10_000_000n, deadline: now + 2 * 86_400_000 }],
};

it("distinguishes roles, deduplicates a sponsor-reviewer and rejects misleading text", () => {
  expect(launchKeys(terms, "developer")).toEqual([key(1), key(2)]);
  expect(launchKeys(terms, "team")).toEqual([key(1), key(2), key(3), key(4)]);
  expect(launchKeys({ ...terms, developer: terms.sponsor }, "developer")).toEqual([key(1)]);
  for (const fields of [{ title: "Pay\u202eme" }, { brief: "New\u200bYork" }, { titleHex: "ff" }, { brief: " " }]) {
    expect(() => launchKeys({ ...terms, ...fields }, "team")).toThrow("readable");
  }
  expect(() => launchKeys({ ...terms, sponsor: "bad" }, "team")).toThrow("payment keys");
  expect(() => launchKeys(terms, "sponsor" as "team")).toThrow("Unknown");
});

function setup() {
  const settings = settingsRefFor(getDeployment("preprod")!.settings, 0);
  return {
    protocol: resolveCampaignProtocol({ settings, networkId: 0 }),
    network: "preprod" as const, now, terms, provider: {} as IFetcher,
    builder: new TxBuilder({ network: "preprod", params,
      costModels: [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST] }),
    referenceScriptUtxo: null,
    settingsUtxo: {
      input: { txHash: "e1".repeat(32), outputIndex: 0 },
      output: {
        address: settings.address,
        amount: [{ unit: "lovelace", quantity: "3000000" },
          { unit: settings.policyId + settings.tokenName, quantity: "1" }],
        plutusData: serializeData(mConStr0([protocolSettingsData(rules), mConStr1([]), mConStr1([])])),
      },
    },
    payer: { changeAddress: terms.sponsor, utxos: [500, 10].map((n, outputIndex) => ({
      input: { txHash: "d1".repeat(32), outputIndex },
      output: { address: terms.sponsor, amount: [{ unit: "lovelace", quantity: String(n * 1e6) }] },
    })) },
  };
}

describe.skipIf(!hasCampaignValidator())("joint campaign mint", () => {
  it("requires exactly the selected keys without changing V1 campaign terms or reserves", async () => {
    const original = await buildCreateCampaignTx(setup());
    const one = await buildCreateCampaignTx({ ...setup(), launchSigners: "developer" });
    const all = await buildCreateCampaignTx({ ...setup(), launchSigners: "team" });
    for (const [built, ids] of [[original, [1]], [one, [1, 2]], [all, [1, 2, 3, 4]]] as const) {
      const body = core.Transaction.fromCbor(core.TxCBOR(built.cbor)).body().toCore();
      expect([...(body.requiredExtraSignatures ?? [])].sort()).toEqual(ids.map(key));
      expect(built.summary.nextCampaign).toEqual({ terms, positions: [], evidence: [] });
      expect(built.summary.campaignId).toEqual(original.summary.campaignId);
      expect(body.outputs[0]!.value.coins).toBe(terms.reserve);
      expect(body.outputs.slice(1).every(o => o.address === terms.sponsor)).toBe(true);
    }
    expect(one.summary.validUntil).toBe(now + DEFAULT_COSIGN_TTL_MS);
    expect(all.summary.fee).toBeGreaterThan(one.summary.fee);
    expect(one.summary.fee).toBeGreaterThan(original.summary.fee);
    const soon = await buildCreateCampaignTx({
      ...setup(), launchSigners: "team", terms: { ...terms, fundingDeadline: now + 60_000 },
    });
    expect(soon.summary.validUntil).toBe(now + 59_000);
  }, 30_000);

  it("keeps the sponsor’s funding and collateral when an HD wallet lists a different key first", async () => {
    const first = setup();
    const other = { input: { txHash: "d2".repeat(32), outputIndex: 2 },
      output: { address: address(7), amount: [{ unit: "lovelace", quantity: "100000000" }] } };
    first.payer.utxos.unshift(other);
    const tx = await buildCreateCampaignTx({ ...first, launchSigners: "team" });
    expect(tx.built.inputs.every(input => input.address === terms.sponsor)).toBe(true);
    expect(tx.built.collateral!.inputs.every(input => input.address === terms.sponsor)).toBe(true);
    await expect(buildCreateCampaignTx({ ...setup(), launchSigners: "team", seedUtxo: other }))
      .rejects.toThrow(/sponsor key/);
  });

  it("never asks a sponsor to sign with a second copy of the public reference script", async () => {
    const ctx = setup();
    const referenceScriptUtxo = {
      input: { txHash: "ba".repeat(32), outputIndex: 1 },
      output: {
        address: ctx.protocol.address, amount: [{ unit: "lovelace", quantity: "50000000" }],
        scriptRef: core.toScriptRef({ version: "V3", code: ctx.protocol.scriptCbor }).toCbor(),
      },
    };
    await expect(buildCreateCampaignTx({ ...ctx, launchSigners: "team", referenceScriptUtxo }))
      .rejects.toThrow("registered campaign reference");
  });

  it("rejects unexpected deployments, single-key launches, excessive time and third-party funding or change", async () => {
    const ctx = { ...setup(), launchSigners: "developer" as const };
    expect(() => assertLaunchDeployment(ctx.protocol, "mainnet")).toThrow("Preprod");
    expect(() => assertLaunchDeployment(ctx.protocol, "preview")).toThrow("Preprod");
    expect(() => assertLaunchDeployment({ ...ctx.protocol, scriptCbor: "00" }, "preprod")).toThrow("validator");
    await expect(buildCreateCampaignTx({
      ...ctx, terms: { ...terms, developer: terms.sponsor, approvers: [key(3), key(4)] },
    })).rejects.toThrow(/already signs/);
    await expect(buildCreateCampaignTx({ ...ctx, txTtlMs: DEFAULT_COSIGN_TTL_MS + 1 })).rejects.toThrow(/too long/);
    const payer = { ...ctx.payer, changeAddress: address(7) };
    await expect(buildCreateCampaignTx({ ...ctx, payer })).rejects.toThrow(/change to the sponsor/);
    const other = setup();
    other.payer.utxos.forEach(u => { u.output.address = address(8); });
    await expect(buildCreateCampaignTx({ ...other, launchSigners: "team" })).rejects.toThrow(/funding and collateral/);
  }, 20_000);
});
