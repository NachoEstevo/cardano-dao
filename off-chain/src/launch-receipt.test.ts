import {
  core, DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST, type IFetcher, mConStr0, mConStr1, pubKeyAddress, serializeAddressObj,
  serializeData, TxBuilder,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";
import { hasBundledBlueprint } from "./blueprint.js";
import { campaignBalance, campaignDatum, encodeCampaignDatum, type Terms } from "./campaign.js";
import { getDeployment } from "./deployments.js";
import { readLaunchReceipt } from "./launch-receipt.js";
import { parseLiveCampaign, resolveCampaignProtocol } from "./protocol.js";
import { defaultRules, protocolSettingsData, settingsRefFor } from "./settings.js";
import { type Read, type StateRecord } from "./state-receipt.js";
import { buildCreateCampaignTx } from "./transactions.js";

const now = 1_800_000_000_000;
type Body = ReturnType<core.TransactionBody["toCore"]>;

function actor(seed: number) {
  const key = core.Ed25519PrivateKey.fromNormalBytes(new Uint8Array(32).fill(seed));
  const hash = key.toPublic().hash().hex();
  return { key, hash, address: serializeAddressObj(pubKeyAddress(hash), 0) };
}

async function fixture() {
  await core.Crypto.ready();
  const [sponsor, developer, a, b, other] = [1, 2, 3, 4, 5].map(actor);
  const settings = settingsRefFor(getDeployment("preprod")!.settings, 0);
  const protocol = resolveCampaignProtocol({ networkId: 0, settings });
  const settingsUtxo = {
    input: { txHash: "ee".repeat(32), outputIndex: 0 },
    output: {
      address: settings.address,
      amount: [{ unit: "lovelace", quantity: "3000000" }, { unit: settings.policyId + settings.tokenName, quantity: "1" }],
      plutusData: serializeData(mConStr0([
        protocolSettingsData(defaultRules(other.address)), mConStr1([]), mConStr1([]),
      ]), "Mesh"),
    },
  };
  async function create(launchSigners?: "developer" | "team", overrides?: Partial<Terms>) {
    const built = await buildCreateCampaignTx({
      protocol, now, network: "preprod", provider: {} as IFetcher, settingsUtxo, launchSigners,
      referenceScriptUtxo: null,
      builder: new TxBuilder({
        network: "preprod", params: DEFAULT_PROTOCOL_PARAMETERS,
        costModels: [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST],
      }),
      payer: {
        changeAddress: sponsor.address,
        utxos: [500_000_000, 10_000_000].map((balance, outputIndex) => ({
          input: { txHash: "aa".repeat(32), outputIndex },
          output: { address: sponsor.address, amount: [{ unit: "lovelace", quantity: String(balance) }] },
        })),
      },
      terms: {
        title: "Café", brief: "Batch reports", sponsor: sponsor.address, developer: developer.address,
        approvers: [a.hash, b.hash], quorum: 1, goal: 10, minimum: 1, fundingDeadline: now + 300_000,
        milestones: [{ unitPrice: 3_000_000n, deadline: now + 3_600_000 }], ...overrides,
      },
    });
    const raw = core.TxCBOR(built.cbor);
    const live = parseLiveCampaign(core.getTransactionOutputs(raw)[0], protocol)!;
    const tx = core.Transaction.fromCbor(raw);
    function sign(signers: typeof sponsor[], amend?: (body: Body) => void): StateRecord {
      const body = tx.body().toCore();
      amend?.(body);
      const signed = amend ? core.TransactionBody.fromCore(body) : tx.body();
      const hash = signed.hash();
      const witnesses = tx.witnessSet();
      const keys = signers.map(({ key }) =>
        new core.VkeyWitness(key.toPublic().hex(), key.sign(core.HexBlob(hash)).hex()).toCore());
      witnesses.setVkeys(core.CborSet.fromCore(keys, core.VkeyWitness.fromCore));
      return {
        tx_hash: hash, block_hash: "dd".repeat(32),
        cbor: new core.Transaction(signed, witnesses).toCbor(),
      };
    }
    function reader(records: StateRecord[], quantities = ["1"]): Read {
      const opened = records[0]?.tx_hash ?? built.txHash;
      return async <T>(path: string, body?: Record<string, unknown>) => {
        if (path === "/tx_cbor") {
          expect(body).toEqual({ _tx_hashes: [opened] });
          return records as T[];
        }
        expect(path).toBe(`/asset_history?_asset_policy=${protocol.policyId}&_asset_name=${live.id}`);
        const minting_txs = quantities.map(quantity => ({
          quantity, tx_hash: quantity === "1" ? opened : "ff".repeat(32),
        }));
        return [{ policy_id: protocol.policyId, asset_name: live.id, minting_txs }] as T[];
      };
    }
    return { built, live, sign, reader };
  }
  return { sponsor, developer, a, b, other, protocol, create, single: await create() };
}

describe.skipIf(!hasBundledBlueprint())("Preprod campaign launch receipt", () => {
  let sample: Awaited<ReturnType<typeof fixture>>;
  beforeAll(async () => { sample = await fixture(); }, 30_000);

  it("distinguishes required signatures from extra valid key witnesses", async () => {
    const { protocol, sponsor, developer, a, other, single: { live, sign, reader, built } } = sample;
    const read = reader([sign([sponsor, developer, a, other])]);
    await expect(readLaunchReceipt(protocol, live, read)).resolves.toEqual({
      id: live.id, opened: built.txHash, sponsorKey: sponsor.hash, developerKey: developer.hash,
      developerSigned: false, reviewersSigned: [], required: [sponsor.hash], fee: built.summary.fee,
    });
  });

  it("verifies the whole team from the mint after contributions and a burn", async () => {
    const { protocol, sponsor, developer, a, b, create } = sample;
    const { live, reader, sign, built } = await create("team");
    const campaign = { ...live.campaign, positions: [{ refundTo: a.address, units: 3 }] };
    const utxo = structuredClone(live.utxo);
    utxo.input.txHash = "ab".repeat(32);
    utxo.output.plutusData = encodeCampaignDatum(campaign);
    utxo.output.amount.find(asset => asset.unit === "lovelace")!.quantity = String(campaignBalance(campaign));
    const historical = parseLiveCampaign(utxo, protocol)!;
    const read = reader([sign([b, sponsor, developer, a])], ["-1", "1"]);
    const receipt = await readLaunchReceipt(protocol, historical, read);
    expect(receipt).toMatchObject({
      opened: built.txHash, developerSigned: true, reviewersSigned: [a.hash, b.hash],
    });
    expect(new Set(receipt.required)).toEqual(new Set([sponsor.hash, developer.hash, a.hash, b.hash]));
    await expect(readLaunchReceipt(protocol, live, reader([sign([sponsor, developer, a])]))).rejects.toThrow(/signature/i);
  });

  it("counts a required key in all of its declared roles, never an unrelated key", async () => {
    const { protocol, sponsor, developer, other, create } = sample;
    const self = await create(undefined, { developer: sponsor.address });
    const opening = self.sign([sponsor, other], body => {
      body.requiredExtraSignatures = [sponsor.hash, other.hash];
    });
    const read = self.reader([opening]);
    await expect(readLaunchReceipt(protocol, self.live, read)).rejects.toThrow(/snapshot/i);
    const live = parseLiveCampaign(core.getTransactionOutputs(core.TxCBOR(opening.cbor))[0], protocol)!;
    await expect(readLaunchReceipt(protocol, live, read)).resolves.toMatchObject({
      developerSigned: true, reviewersSigned: [],
    });
    const reviewer = await create("developer", { approvers: [sponsor.hash] });
    await expect(readLaunchReceipt(protocol, reviewer.live, reviewer.reader([reviewer.sign([sponsor, developer])])))
      .resolves.toMatchObject({ developerSigned: true, reviewersSigned: [sponsor.hash] });
  });

  it("rejects missing or ambiguous history and invalid inclusion, hash, validity or signature evidence", async () => {
    const { protocol, sponsor, developer, single: { live, sign, reader } } = sample;
    const record = sign([sponsor]);
    const verify = (read: Read) => readLaunchReceipt(protocol, live, read);
    await expect(verify(async () => [])).rejects.toThrow(/history/i);
    await expect(verify(reader([record], ["1", "1"]))).rejects.toThrow(/history/i);
    await expect(verify(reader([]))).rejects.toThrow(/missing/i);
    await expect(verify(reader([record, record]))).rejects.toThrow(/ambiguous/i);
    await expect(verify(reader([{ ...record, block_hash: "" }]))).rejects.toThrow(/confirmed/i);
    await expect(verify(reader([{ ...record, tx_hash: "ef".repeat(32) }]))).rejects.toThrow(/body/i);
    const invalid = core.Transaction.fromCbor(core.TxCBOR(record.cbor)).toCore();
    invalid.isValid = false;
    await expect(verify(reader([{ ...record, cbor: core.Transaction.fromCore(invalid).toCbor() }]))).rejects.toThrow(/body/i);
    await expect(verify(reader([sign([developer])]))).rejects.toThrow(/signature/i);
    const changed = sign([sponsor], body => { body.fee++; });
    const forged = core.Transaction.fromCbor(core.TxCBOR(changed.cbor));
    forged.setWitnessSet(core.Transaction.fromCbor(core.TxCBOR(record.cbor)).witnessSet());
    await expect(verify(reader([{ ...changed, cbor: forged.toCbor() }]))).rejects.toThrow(/signature/i);
  });

  it("rejects an unregistered deployment, a substituted role and byte changes with identical display text", async () => {
    const { protocol, sponsor, other, create } = sample;
    const { live, sign, reader } = await create(undefined, { title: "\uFFFD", titleHex: "fe" });
    const read = reader([sign([sponsor])]);
    await expect(readLaunchReceipt(protocol, live, read)).resolves.toMatchObject({ developerSigned: false });
    await expect(readLaunchReceipt({ ...protocol, policyId: "ab".repeat(28) }, live, read)).rejects.toThrow();
    const copy = structuredClone(live);
    copy.campaign.terms.developer = other.address;
    await expect(readLaunchReceipt(protocol, copy, read)).rejects.toThrow(/snapshot/i);
    const changed = structuredClone(live);
    changed.campaign.terms.titleHex = "ff";
    changed.utxo.output.plutusData = encodeCampaignDatum(changed.campaign);
    await expect(readLaunchReceipt(protocol, changed, read)).rejects.toThrow(/terms/i);
  });

  it("rejects re-signed bodies with a wrong signer, mint, seed, validity window or initial output", async () => {
    const { protocol, sponsor, a, single: { live, sign, reader } } = sample;
    async function reject(amend: (body: Body) => void, error: RegExp) {
      const record = sign([sponsor, a], amend);
      await expect(readLaunchReceipt(protocol, live, reader([record]))).rejects.toThrow(error);
    }
    await reject(body => { body.requiredExtraSignatures = [a.hash]; }, /signer/i);
    await reject(body => { body.mint = new Map([[core.AssetId(live.unit), 2n]]); }, /mint/i);
    await reject(body => { body.inputs[0].index++; }, /seed/i);
    await reject(body => { body.validityInterval!.invalidHereafter =
      core.Cardano.Slot(Number(body.validityInterval!.invalidHereafter) + 1); }, /deadline/i);
    await reject(body => { body.outputs[0].value.coins--; }, /output/i);
    await reject(body => { body.outputs[0].address = core.Cardano.PaymentAddress(a.address); }, /output/i);
    await reject(body => { body.outputs[0].datum =
      core.toPlutusData(campaignDatum({ ...live.campaign, evidence: ["early"] })).toCore(); }, /output/i);
    await reject(body => { body.outputs.push(body.outputs[0]); }, /token/i);
  });
});
