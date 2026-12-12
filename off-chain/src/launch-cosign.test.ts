import {
  core, customNetwork, DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST, deserializeAddress, type IFetcher, mConStr0, mConStr1, MeshWallet,
  KoiosProvider, serializeData, TxBuilder, type UTxO,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { campaignDatum, type Campaign } from "./campaign.js";
import { inspectLiveCosignTx, inspectLiveLaunchTx, isLaunchRequest, submitReviewedLaunch } from "./cosign-chain.js";
import { getDeployment } from "./deployments.js";
import { hasCampaignValidator, resolveCampaignProtocol } from "./protocol.js";
import { defaultRules, protocolSettingsData, settingsRefFor } from "./settings.js";
import { acceptFeePayerWitness, buildCreateCampaignTx } from "./transactions.js";

const costModels = [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST];

async function actor() {
  const words = MeshWallet.brew();
  if (!Array.isArray(words)) throw Error("Expected wallet words.");
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  const key = deserializeAddress(address).pubKeyHash;
  return { address, key, sign: (tx: string) => wallet.signTxWitnesses(tx, [key]), view: { paymentKeys: [key], inputs: [] } };
}

// Use the real compiled policy, evaluator, signatures and parent bytes. Only the chain index is offline.
async function fixture(team = false) {
  const [sponsor, developer, ana, bruno] = await Promise.all([actor(), actor(), actor(), actor()]);
  const settings = settingsRefFor(getDeployment("preprod")!.settings, 0);
  const protocol = resolveCampaignProtocol({ networkId: 0, settings });
  const now = Math.floor(Date.now() / 1000) * 1000;
  const rules = defaultRules(ana.address);
  const terms = {
    title: "Release", brief: "Ship the archive.", sponsor: sponsor.address, developer: developer.address,
    approvers: [ana.key, bruno.key], quorum: 1, minimum: 1, goal: 2, fundingDeadline: now + 86_400_000,
    milestones: [{ unitPrice: 2_000_000n, deadline: now + 172_800_000 }],
  };
  const ada = (quantity: string) => ({ unit: "lovelace", quantity });
  const outputs: UTxO["output"][] = [
    { address: sponsor.address, amount: [ada("80000000")] },
    { address: sponsor.address, amount: [ada("5000000")] },
    {
      address: settings.address, amount: [ada("3000000"), { unit: settings.policyId + settings.tokenName, quantity: "1" }],
      plutusData: serializeData(mConStr0([protocolSettingsData(rules), mConStr1([]), mConStr1([])])),
    },
    { address: developer.address, amount: [ada("5000000")] },
    { address: protocol.address, amount: [ada("50000000")], scriptRef: core.toScriptRef({ version: "V3", code: protocol.scriptCbor }).toCbor() },
  ];
  const parent = core.TransactionBody.fromCore({
    fee: 0n, inputs: [], outputs: outputs.map(output => core.toTxUnspentOutput({
      input: { txHash: "00".repeat(32), outputIndex: 0 }, output,
    }).output().toCore()),
  });
  const txHash = String(parent.hash());
  const utxos = outputs.map((output, outputIndex) => ({ input: { txHash, outputIndex }, output }));
  const provider = {
    get: async (path: string) => {
      if (path !== "txs/" + txHash + "/cbor") throw Error("Unknown parent");
      return { cbor: "84" + parent.toCbor() + "a0f5f6" };
    },
    fetchAddressUTxOs: async (address: string) => utxos.filter(u => u.output.address === address),
    fetchLatestBlock: async () => ({ time: now / 1000 }),
    fetchProtocolParameters: async () => DEFAULT_PROTOCOL_PARAMETERS,
    fetchCostModels: async () => costModels,
  } as unknown as IFetcher;
  const network = team
    ? customNetwork({ name: "devnet", systemStart: now - 1_000_000, slotLengthMs: 1_000, epochLength: 432000 })
    : "preprod" as const;
  const options = { provider, network, protocol, wallet: developer.view };
  const built = await buildCreateCampaignTx({
    ...options, terms, now, launchSigners: team ? "team" : "developer", referenceScriptUtxo: team ? utxos[4] : null, settingsUtxo: utxos[2],
    payer: { changeAddress: sponsor.address, utxos: utxos.slice(0, 2) },
    builder: new TxBuilder({ network: options.network, params: DEFAULT_PROTOCOL_PARAMETERS, costModels }),
  });
  const partial = await acceptFeePayerWitness(built.built, await sponsor.sign(built.cbor));
  return { options, utxos, built, partial, sponsor, developer, ana, bruno };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
async function sponsorSigned(f: Fixture, cbor: string) {
  const witnesses = core.TransactionWitnessSet.fromCbor(core.HexBlob(await f.sponsor.sign(cbor)));
  return core.addVKeyWitnessesToTransaction(cbor, [...witnesses.vkeys()!.values()]);
}

async function changed(f: Fixture, change: (body: core.Cardano.TxBody, f: Fixture) => void) {
  const tx = core.Transaction.fromCbor(core.TxCBOR(f.built.cbor));
  const body = tx.body().toCore();
  change(body, f);
  tx.setBody(core.TransactionBody.fromCore(body));
  return sponsorSigned(f, tx.toCbor());
}

describe.skipIf(!hasCampaignValidator())("joint campaign launch", () => {
  let f: Fixture;
  beforeAll(async () => { f = await fixture(); });

  it("binds both Koios reads to one tip and stops before signing on an unavailable or mixed epoch", async () => {
    const base = f.options.provider;
    const tip = vi.fn(async () => [{ block_time: Math.floor(Date.now() / 1000), epoch_no: 331 }]);
    const models = vi.fn(async (_epoch?: number) => costModels);
    const params = vi.fn(async (_epoch?: number) => ({ ...DEFAULT_PROTOCOL_PARAMETERS, epoch: 331 }));
    const provider = Object.assign(new KoiosProvider("preprod"), {
      get: tip, fetchCostModels: models, fetchProtocolParameters: params, fetchAddressUTxOs: base.fetchAddressUTxOs,
      post: async (path: string, body: { _tx_hashes: string[] }) => {
        if (path !== "tx_cbor") throw new Error("Unexpected request");
        return [await base.get("txs/" + body._tx_hashes[0] + "/cbor")];
      },
    });
    const read = () => inspectLiveLaunchTx(f.partial, { ...f.options, provider });
    expect((await read()).review.txHash).toBe(f.built.txHash);
    expect(tip).toHaveBeenCalledTimes(1);
    expect(models).toHaveBeenCalledWith(331);
    expect(params).toHaveBeenCalledWith(331);
    params.mockResolvedValueOnce({ ...DEFAULT_PROTOCOL_PARAMETERS, epoch: 330 });
    await expect(read()).rejects.toThrow(/epoch and protocol parameters/);
    models.mockRejectedValueOnce(new Error("Network disconnected"));
    await expect(read()).rejects.toThrow(/epoch and protocol parameters/);
    tip.mockResolvedValueOnce([]);
    await expect(read()).rejects.toThrow(/epoch and protocol parameters/);
    expect(models).toHaveBeenCalledTimes(3);
  });

  it("reviews a sponsor-funded mint and relays only an independently inspected complete transaction", async () => {
    const { options, partial, built, sponsor, developer } = f;
    expect(isLaunchRequest(partial)).toBe(true);
    await expect(inspectLiveCosignTx(partial, options)).rejects.toThrow(/live campaign/);
    const { review } = await inspectLiveLaunchTx(partial, options);
    expect(review).toMatchObject({
      action: "create", terms: built.summary.nextCampaign!.terms, txHash: built.txHash, payer: sponsor.address,
      unit: options.protocol.policyId + built.summary.campaignId, network: "preprod", networkFee: built.built.fee,
      validFrom: built.summary.validFrom, validUntil: built.summary.validUntil,
      launchKeys: [sponsor.key, developer.key], signer: developer.key, signed: [sponsor.key], missing: [developer.key],
    });
    const signed = await review.signWith(developer.sign);
    expect(signed.missing).toEqual([]);
    expect(core.withoutKeyWitnesses(signed.cbor)).toBe(built.cbor);
    const submitter = { submitTx: vi.fn(async () => built.txHash) };
    await expect(submitReviewedLaunch(review, submitter)).rejects.toThrow(/fully signed/);
    const final = (await inspectLiveLaunchTx(signed.cbor, options)).review;
    expect(final.signer).toBeNull();
    await expect(submitReviewedLaunch({ ...final }, submitter)).rejects.toThrow(/fully signed/);
    expect(submitter.submitTx).not.toHaveBeenCalled();
    await expect(submitReviewedLaunch(final, submitter)).resolves.toBe(built.txHash);
    expect(submitter.submitTx).toHaveBeenCalledWith(signed.cbor);
    await expect(submitReviewedLaunch(final, submitter)).rejects.toThrow(/fully signed/);
  });

  it("collects the full team even for quorum one and verifies the published devnet reference", async () => {
    const { developer, ana, bruno, sponsor, options, partial } = await fixture(true);
    const inspect = async (cbor: string, actor: typeof developer) =>
      (await inspectLiveLaunchTx(cbor, { ...options, wallet: actor.view })).review;
    const first = await inspect(partial, developer);
    expect(first.launchKeys).toEqual([sponsor.key, developer.key, ana.key, bruno.key]);
    const accepted = await first.signWith(developer.sign);
    const firstVote = await (await inspect(partial, ana)).signWith(ana.sign);
    const joined = await (await inspect(accepted.cbor, bruno)).combine(firstVote.cbor);
    if (!joined.ok) throw Error(joined.reason);
    expect(joined.missing).toEqual([bruno.key]);
    const team = await (await inspect(joined.cbor, bruno)).signWith(bruno.sign);
    expect((await inspect(team.cbor, sponsor)).missing).toEqual([]);
  });

  it("requires the sponsor’s signature before receiving any other wallet signature", async () => {
    await expect(inspectLiveLaunchTx(f.built.cbor, f.options)).rejects.toThrow(/must sign/);
    const review = (await inspectLiveLaunchTx(f.partial, { ...f.options, wallet: f.ana.view })).review;
    expect(review.signer).toBeNull();
    await expect(review.signWith(f.ana.sign)).rejects.toThrow(/no missing/);
  });

  it("treats mint detection only as a hint and refuses other networks, deployments and encodings", async () => {
    expect(isLaunchRequest("abc")).toBe(false);
    await expect(inspectLiveLaunchTx(f.partial, { ...f.options, network: "mainnet" })).rejects.toThrow();
    const protocol = { ...f.options.protocol, scriptHash: "00".repeat(28) };
    await expect(inspectLiveLaunchTx(f.partial, { ...f.options, protocol })).rejects.toThrow();
    // Reorder the first two fields without changing the total size or invalidating the fee.
    const reader = new core.CborReader(core.HexBlob.fromBytes(core.readTransactionItems(f.built.cbor).top.items[0]));
    reader.readStartMap();
    const field = () => core.HexBlob.fromBytes(reader.readEncodedValue()) + core.HexBlob.fromBytes(reader.readEncodedValue());
    const inputs = field(), outputs = field();
    const raw = f.built.cbor.replace(inputs + outputs, outputs + inputs);
    const cbor = await sponsorSigned(f, raw);
    expect(isLaunchRequest(cbor)).toBe(true);
    await expect(inspectLiveLaunchTx(cbor, f.options)).rejects.toThrow(/canonical/);
  });

  it("runs the V3 mint even when the signed script hash matches an inadequate budget", async () => {
    const tx = core.Transaction.fromCbor(core.TxCBOR(f.built.cbor));
    const witnesses = tx.witnessSet();
    const redeemers = witnesses.redeemers()!;
    const [create] = redeemers.values();
    create.setExUnits(new core.ExUnits(1n, 1n));
    redeemers.setValues([create]);
    witnesses.setRedeemers(redeemers);
    const models = new core.Costmdls();
    models.insert(core.CostModel.newPlutusV3([...DEFAULT_V3_COST_MODEL_LIST]));
    const body = tx.body();
    body.setScriptDataHash(core.hashScriptData(models, redeemers)!);
    tx.setBody(body);
    tx.setWitnessSet(witnesses);
    const cbor = await sponsorSigned(f, tx.toCbor());
    await expect(inspectLiveLaunchTx(cbor, f.options)).rejects.toThrow(/within their budgets/);
  });

  it("rejects an unregistered copy of the right script on Preprod", async () => {
    const tx = core.Transaction.fromCbor(core.TxCBOR(f.built.cbor));
    const body = tx.body().toCore();
    body.referenceInputs!.push({ ...body.inputs[0], index: 4 });
    tx.setBody(core.TransactionBody.fromCore(body));
    tx.setWitnessSet(core.TransactionWitnessSet.fromCore({ ...tx.witnessSet().toCore(), scripts: undefined }));
    const cbor = await sponsorSigned(f, tx.toCbor());
    await expect(inspectLiveLaunchTx(cbor, f.options)).rejects.toThrow(/registered deployment/);
  });

  it("verifies live inputs anew and rejects a forged Settings snapshot or a renamed parent", async () => {
    const { provider } = f.options;
    for (const index of [0, 1, 2]) {
      const stale = { ...provider, fetchAddressUTxOs: async (a: string) =>
        (await provider.fetchAddressUTxOs(a)).filter(u => u.input.outputIndex !== index) };
      await expect(inspectLiveLaunchTx(f.partial, { ...f.options, provider: stale })).rejects.toThrow();
    }
    const forged = { ...provider, fetchAddressUTxOs: async (a: string) => {
      const result = structuredClone(await provider.fetchAddressUTxOs(a));
      if (a === f.options.protocol.settings.address) result[0].output.amount[0].quantity = "99999999";
      return result;
    } };
    await expect(inspectLiveLaunchTx(f.partial, { ...f.options, provider: forged })).rejects.toThrow(/original payment/);
    const renamed = { ...provider, get: async (path: string) => ({
      cbor: (await provider.get(path)).cbor.replace(f.sponsor.key, f.ana.key),
    }) };
    await expect(inspectLiveLaunchTx(f.partial, { ...f.options, provider: renamed })).rejects.toThrow();
  });

  it("does not pledge or spend any input or key from the requested wallet", async () => {
    const paymentKeys = [f.developer.key];
    for (const wallet of [
      { paymentKeys: [...paymentKeys, f.sponsor.key], inputs: [] },
      { paymentKeys, inputs: [f.utxos[0].input] },
      { paymentKeys, inputs: [f.utxos[1].input] },
    ]) {
      await expect(inspectLiveLaunchTx(f.partial, { ...f.options, wallet })).rejects.toThrow(/your wallet/);
    }
  });

  function refuses(name: string, reason: RegExp, change: Parameters<typeof changed>[1]) {
    it("rejects " + name + " even with a fresh sponsor signature", async () => {
      await expect(inspectLiveLaunchTx(await changed(f, change), f.options)).rejects.toThrow(reason);
    });
  }
  refuses("a treasury donation", /cannot approve/, body => { body.donation = 1n; });
  refuses("an excessive network fee", /agreed limit/, body => { body.fee = 2_000_001n; });
  refuses("excessive collateral", /collateral charge/, body => { body.totalCollateral = 5_000_001n; });
  refuses("diverted change", /directly to the fee payer/, (body, f) => { body.outputs[1].address = core.Cardano.PaymentAddress(f.ana.address); });
  refuses("diverted collateral return", /directly to the fee payer/, (body, f) => { body.collateralReturn!.address = core.Cardano.PaymentAddress(f.ana.address); });
  refuses("missing change", /does not account/, body => { body.outputs[1].value.coins -= 1n; });
  refuses("an incorrect reserve", /exact reserve/, body => { body.outputs[0].value.coins += 1n; });
  refuses("a different campaign address", /verified address/, (body, f) => { body.outputs[0].address = core.Cardano.PaymentAddress(f.ana.address); });
  refuses("an incomplete set of approvers", /every approver/, (body, f) => { body.requiredExtraSignatures!.push(core.Crypto.Ed25519KeyHashHex(f.ana.key)); });
  refuses("a single signer", /every approver/, body => { body.requiredExtraSignatures!.pop(); });
  refuses("another key as collateral", /belong to the fee payer/, body => { body.collaterals![0].index = 3; });
  refuses("another funding key", /belong to the fee payer/, body => { body.inputs.push({ ...body.inputs[0], index: 3 }); });
  refuses("a missing seed", /spend its campaign seed/, body => { body.inputs[0].index = 3; });
  refuses("different Settings", /current Settings/, body => { body.referenceInputs![0].index = 4; });
  refuses("an extra reference", /one copy/, body => { body.referenceInputs!.push({ ...body.inputs[0], index: 4 }); });
  refuses("a second campaign token", /must mint only/, body => { body.mint!.set([...body.mint!.keys()][0], 2n); });
  refuses("a missing lower bound", /signing window/, body => { delete body.validityInterval!.invalidBefore; });
  refuses("an extended signing window", /expiry/, body => { body.validityInterval!.invalidHereafter = core.Cardano.Slot(Number(body.validityInterval!.invalidHereafter) + 1); });
  refuses("a different script-data hash", /does not commit/, body => { body.scriptIntegrityHash = core.Crypto.Hash32ByteBase16("00".repeat(32)); });

  it("requires empty history, empty positions, readable terms and the current fee", async () => {
    const refused = async (reason: RegExp, change: (campaign: Campaign) => void) => {
      const campaign = structuredClone(f.built.summary.nextCampaign!);
      change(campaign);
      const cbor = await changed(f, body => {
        body.outputs[0].datum = core.deserializePlutusData(serializeData(campaignDatum(campaign))).toCore();
      });
      await expect(inspectLiveLaunchTx(cbor, f.options)).rejects.toThrow(reason);
    };
    await refused(/no contributions/, c => { c.positions.push({ refundTo: f.ana.address, units: 1 }); });
    await refused(/paid milestones/, c => { c.evidence.push("delivered"); });
    await refused(/current Settings/, c => { c.terms.fee = 300; });
    await refused(/could not verify/, c => { c.terms.title = "test\u202E"; });
  });
});
