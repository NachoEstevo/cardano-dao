import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { parseCosignInput, readCosignWallet, signForExchange } from "../components/cosign/cosignHelpers";
import { loadMeshCore, loadOffChainLibrary } from "../lib/offchain";
import type { ConnectedWalletSession } from "../wallet/cip30";
import { CosignDetails, CosignView } from "./CosignView";

const NOW_MS = 1_750_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MINIMAL_V3_BLUEPRINT = {
  validators: [{ title: "campaign.campaign.spend", compiledCode: "46010100222499" }],
};

async function createReal2of3PayFixture() {
  const [mesh, offchain] = await Promise.all([loadMeshCore(), loadOffChainLibrary()]);

  await mesh.core.Crypto.ready();

  const mkKey = (seedByte: number) => {
    const seed = new Uint8Array(32).fill(seedByte);
    const priv = mesh.core.Ed25519PrivateKey.fromNormalBytes(seed);
    const pub = priv.toPublic();
    const keyHash = pub.hash().hex().toLowerCase();
    const address = mesh.serializeAddressObj(mesh.pubKeyAddress(keyHash, "99".repeat(28)), 0);
    const signWitness = (txHex: string): string => {
      const txHash = mesh.core.Transaction.fromCbor(mesh.core.TxCBOR(txHex)).getId();
      const sig = priv.sign(mesh.core.HexBlob(txHash));
      const tuple = `825820${pub.hex()}5840${sig.hex()}`;
      return `a100d9010281${tuple}`;
    };
    return { priv, pubHex: pub.hex(), keyHash, address, signWitness };
  };

  const approver1 = mkKey(1);
  const approver2 = mkKey(2);
  const approver3 = mkKey(3);
  const developer = mkKey(4);
  const sponsor = mkKey(5);
  const payer = mkKey(6);

  const protocol = offchain.resolveCampaignProtocol({
    settings: {
      policyId: "bb".repeat(28),
      tokenName: "73657474696e6773",
      address: mesh.serializeAddressObj(mesh.scriptAddress("bb".repeat(28)), 0),
    },
    networkId: 0,
    blueprint: MINIMAL_V3_BLUEPRINT,
  });

  const reserve = 6_000_000n;
  const campaign = {
    terms: {
      title: "Solar Telemetry",
      brief: "Deliver open-source sensor node.\nCheck \u202e<firmware>.",
      developer: developer.address,
      sponsor: sponsor.address,
      reserve,
      approvers: [approver1.keyHash, approver2.keyHash, approver3.keyHash],
      quorum: 2,
      goal: 100,
      minimum: 10,
      fundingDeadline: NOW_MS - 5 * DAY_MS,
      milestones: [
        { unitPrice: 3_000_000n, deadline: NOW_MS + 10 * DAY_MS },
        { unitPrice: 7_000_000n, deadline: NOW_MS + 20 * DAY_MS },
      ],
      fee: 200,
      feeTo: sponsor.address,
    },
    positions: [
      { refundTo: sponsor.address, units: 25 },
      { refundTo: payer.address, units: 75 },
    ],
    evidence: [],
  };

  const tokenName = "77".repeat(32);
  const unit = protocol.policyId + tokenName;
  const totalLovelace = reserve + 100n * 10_000_000n;
  const campaignUtxo = {
    input: { txHash: "88".repeat(32), outputIndex: 0 },
    output: {
      address: protocol.address,
      amount: [
        { unit: "lovelace", quantity: totalLovelace.toString() },
        { unit, quantity: "1" },
      ],
      plutusData: offchain.encodeCampaignDatum(campaign),
    },
  };

  const payerUtxo = {
    input: { txHash: "99".repeat(32), outputIndex: 0 },
    output: {
      address: payer.address,
      amount: [{ unit: "lovelace", quantity: "50000000" }],
    },
  };
  const unusedChangeAddress = mkKey(7).address;
  const collateralUtxo = {
    input: { txHash: "99".repeat(32), outputIndex: 1 },
    output: {
      address: payer.address,
      amount: [{ unit: "lovelace", quantity: "5000000" }],
    },
  };

  const rawOutputs = [campaignUtxo, payerUtxo, collateralUtxo].map(u => mesh.core.toTxUnspentOutput(u).output());
  const body = new mesh.core.TransactionBody(mesh.core.CborSet.fromCore([], mesh.core.TransactionInput.fromCore), rawOutputs, 0n);
  const original = body.toCbor();
  const txid = mesh.core.blake2b.hash(original, 32).toString();
  [campaignUtxo, payerUtxo, collateralUtxo].forEach((u, index) => { u.input = { txHash: txid, outputIndex: index }; });
  const parents = `84${original}a0f5f6`;
  const models = [mesh.DEFAULT_V1_COST_MODEL_LIST, mesh.DEFAULT_V2_COST_MODEL_LIST, mesh.DEFAULT_V3_COST_MODEL_LIST];
  const provider = {
    get: async (path: string) => {
      if (path !== `txs/${txid}/cbor`) throw new Error("Unknown parent");
      return { cbor: parents };
    },
    fetchLatestBlock: async () => ({ time: NOW_MS / 1000 }),
    fetchAddressUTxOs: async (address: string) => [campaignUtxo, payerUtxo, collateralUtxo].filter(u => u.output.address === address),
    fetchProtocolParameters: async () => mesh.DEFAULT_PROTOCOL_PARAMETERS,
    fetchCostModels: async () => models,
  };
  const offlineBuilder = new mesh.TxBuilder({
    network: "preprod",
    provider: provider as never,
    params: mesh.DEFAULT_PROTOCOL_PARAMETERS,
    costModels: [
      mesh.DEFAULT_V1_COST_MODEL_LIST,
      mesh.DEFAULT_V2_COST_MODEL_LIST,
      mesh.DEFAULT_V3_COST_MODEL_LIST,
    ],
  });

  const live = {
    id: tokenName,
    unit,
    utxo: campaignUtxo,
    lovelace: totalLovelace,
    campaign,
  };

  const built = await offchain.buildPayTx({
    provider: {} as never,
    builder: offlineBuilder,
    network: "preprod",
    protocol,
    payer: {
      changeAddress: unusedChangeAddress,
      utxos: [payerUtxo, collateralUtxo],
    },
    live,
    evidence: "https://example.org/milestone-1",
    approvers: [approver1.keyHash, approver2.keyHash],
    referenceScriptUtxo: null,
    now: NOW_MS,
  });

  expect(built.built.outputs.at(-1)?.address).toBe(payer.address);
  const payerWit = payer.signWitness(built.cbor);
  const app1Wit = approver1.signWitness(built.cbor);
  await offchain.acceptFeePayerWitness(built.built, payerWit);
  await built.built.addWitnesses(app1Wit);

  return {
    mesh,
    offchain,
    provider,
    protocol,
    live,
    approver1,
    approver2,
    payer,
    knownUtxos: [payerUtxo, collateralUtxo],
    txHash: built.txHash,
    partialCbor: built.built.partialTx,
  };
}


describe("Approver wallet review", () => {
  it("opens the exchange envelope, displays the payouts and signs its verified bytes", async () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW_MS);
    try {
      const f = await createReal2of3PayFixture();
      const parsed = await parseCosignInput(f.offchain.encodeCosignEnvelope({ v: 1, network: "preprod", cbor: f.partialCbor }));
      if (!parsed.ok) throw new Error(parsed.error);
      const keys = { paymentKeys: [f.approver2.keyHash], inputs: [] };
      const inspect = (cbor: string) => f.offchain.inspectLiveCosignTx(cbor, { protocol: f.protocol, network: "preprod",
        provider: f.provider as never, wallet: keys });
      const { review, campaign } = await inspect(parsed.cbor);
      const brief = campaign.campaign.terms.brief;
      const html = renderToStaticMarkup(<CosignDetails review={review} brief={brief} unit="tADA" />);
      expect(html).toContain("Deliver open-source sensor node.");
      expect(html).toContain("Check &lt;firmware&gt;.");
      expect(html).not.toContain("\u202e");
      expect(html).toContain("Evidence for milestone 1");
      expect(html).toContain('href="https://example.org/milestone-1"');
      expect(html).toContain("1 of 2 required approvals");
      expect(html).toContain("Network fee paid by the initiator");
      expect(html).toContain(campaign.campaign.terms.developer);
      expect(html).toContain("294 tADA");
      expect(html).toContain("6 tADA");
      expect(html).toContain("Maximum collateral loss");
      expect(html).toContain("Exact evidence bytes");
      expect(review.missing).toEqual([f.approver2.keyHash]);
      const submitter = { submitTx: vi.fn(async (_bytes: string) => f.txHash) };
      const publicMissing = [...review.missing];
      review.missing.length = 0;
      await expect(f.offchain.submitReviewedCosign(review, submitter)).rejects.toThrow(/fully signed/);
      review.missing.push(...publicMissing);
      const sign = vi.fn(async (bytes: string) => {
        expect(bytes).toBe(f.partialCbor);
        return f.approver2.signWitness(bytes);
      });
      let saved = "";
      const signed = await signForExchange(review, "preprod", sign, json => { saved = json; });
      const unavailable = { ...f.provider, fetchCostModels: async () => { throw new Error("No connection"); } };
      await expect(f.offchain.inspectLiveCosignTx(signed.cbor, {
        protocol: f.protocol, network: "preprod", provider: unavailable as never, wallet: keys,
      })).rejects.toThrow("No connection");
      expect(submitter.submitTx).not.toHaveBeenCalled();
      const recovered = await parseCosignInput(saved);
      if (!recovered.ok) throw new Error(recovered.error);
      expect(recovered.cbor).toBe(signed.cbor);
      const after = await inspect(recovered.cbor);
      expect(sign).toHaveBeenCalledTimes(1);
      expect(after.review.missing).toEqual([]);
      const complete = renderToStaticMarkup(<CosignDetails review={after.review} brief={brief} unit="tADA" />);
      expect(complete).toContain("2 of 2 required approvals");
      expect(complete).not.toContain("Waiting");
      expect(after.review.txHash).toBe(f.txHash);
      await expect(f.offchain.submitReviewedCosign({ ...after.review }, submitter)).rejects.toThrow(/live chain/);
      expect(submitter.submitTx).not.toHaveBeenCalled();
      await expect(f.offchain.submitReviewedCosign(after.review, submitter)).resolves.toBe(f.txHash);
      expect(submitter.submitTx).toHaveBeenCalledExactlyOnceWith(signed.cbor);
      await expect(inspect(parsed.cbor.slice(0, -2))).rejects.toBeInstanceOf(f.offchain.CosignReviewError);
      const closed = { ...f.provider, fetchAddressUTxOs: async () => [] };
      await expect(f.offchain.inspectLiveCosignTx(parsed.cbor, { protocol: f.protocol, network: "preprod",
        provider: closed as never, wallet: keys })).rejects.toThrow(/live campaign/);
      await expect(f.offchain.inspectLiveCosignTx(parsed.cbor, { protocol: f.protocol, network: "preprod",
        provider: f.provider as never, wallet: { ...keys, inputs: [f.knownUtxos[0]!.input] } })).rejects.toThrow(/wallet/);
    } finally { vi.restoreAllMocks(); }
  }, 30000);

  it("refuses to approve when the wallet cannot report its collateral", async () => {
    await expect(readCosignWallet({ api: {} } as ConnectedWalletSession)).rejects.toThrow(/collateral/);
  });

  it("exposes accessible region landmark, styled inputs, and keyboard-focusable file upload button", () => {
    const html = renderToStaticMarkup(
      <CosignView
        initialFragment={null}
        providerPlan={{
          kind: "koios-proxy",
          network: "preprod",
          transport: "koios",
          endpoint: "http://localhost:5173/chain",
          label: "Koios public fallback",
          detail: "Public preprod Koios API",
        }}
        protocolState={{
          status: "undeployed",
          network: "preprod",
          hasBlueprint: true,
          message: "No deployment configured.",
        }}
        protocolOverride={null}
        onApplyProtocolOverride={() => {}}
        wallet={{
          wallets: [],
          session: null,
          status: "idle",
          error: null,
          refreshWallets: () => {},
          connect: async () => false,
          disconnect: () => {},
          refreshSession: async () => {},
          clearError: () => {},
        }}
        onOpenWalletDialog={() => {}}
      />,
    );
    expect(html).toContain('aria-labelledby="cosign-title"');
    expect(html).toContain('id="cosign-title"');
    expect(html).toContain("field__input field__textarea mono");
    expect(html).toContain("file-upload-btn");
    expect(html).toContain("Paste the link you were sent.");
  });
});
