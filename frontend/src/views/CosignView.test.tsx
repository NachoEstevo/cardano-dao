import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ProviderPlan } from "../chain/config";
import type { ResolvedProtocolState } from "../chain/protocol";
import {
  buildSecurityChecklist,
  mergeVerifiedWitness,
  parseCosignInput,
  resolveAndInspectCosignTx,
} from "../components/cosign/cosignHelpers";
import { loadMeshCore, loadOffChainLibrary } from "../lib/offchain";
import type { UseWalletResult } from "../wallet/useWallet";
import { CosignView } from "./CosignView";

const PLAN: ProviderPlan = {
  kind: "koios-proxy",
  network: "preprod",
  transport: "koios",
  endpoint: "http://localhost:5173/chain",
  label: "Koios public fallback",
  detail: "Public preprod Koios API",
};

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
      brief: "Deliver open-source sensor node.",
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
  const collateralUtxo = {
    input: { txHash: "99".repeat(32), outputIndex: 1 },
    output: {
      address: payer.address,
      amount: [{ unit: "lovelace", quantity: "5000000" }],
    },
  };

  const offlineBuilder = new mesh.TxBuilder({
    network: "preprod",
    evaluator: {
      evaluateTx: async () => [
        { tag: "SPEND", index: 0, budget: { mem: 600_000, steps: 200_000_000 } },
      ],
    },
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
      changeAddress: payer.address,
      utxos: [payerUtxo, collateralUtxo],
    },
    live,
    evidence: "https://example.org/milestone-1",
    approvers: [approver1.keyHash, approver2.keyHash],
    referenceScriptUtxo: null,
    now: NOW_MS,
  });

  const payerWit = payer.signWitness(built.cbor);
  const app1Wit = approver1.signWitness(built.cbor);
  const partial1 = await offchain.mergeCosignWitness(built.cbor, payerWit);
  const partial2 = await offchain.mergeCosignWitness(partial1, app1Wit);

  return {
    mesh,
    offchain,
    protocol,
    live,
    approver1,
    approver2,
    payer,
    knownUtxos: [payerUtxo, collateralUtxo],
    txHash: built.txHash,
    partialCbor: partial2,
  };
}

function flipIsValidToFalse(
  mesh: Awaited<ReturnType<typeof loadMeshCore>>,
  txCbor: string,
): string {
  const items = mesh.core.readTransactionItems(txCbor);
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

function makeCosignerWallet(keyHash: string, address: string): UseWalletResult {
  return {
    wallets: [],
    session: {
      walletId: "cosigner",
      walletName: "PureCosigner",
      networkId: 0,
      expectedNetwork: "preprod",
      isMainnetWarning: false,
      isWrongNetwork: false,
      address,
      rawChangeAddressHex: `60${keyHash}`,
      paymentKeyHash: keyHash,
      addresses: [address],
      paymentKeyHashes: [keyHash],
      utxoOutpoints: [],
      collateralOutpoints: [],
      balanceLovelace: 0n,
      utxoCount: 0,
      isPureCosigner: true,
      api: {
        getNetworkId: async () => 0,
        getChangeAddress: async () => `60${keyHash}`,
        getUtxos: async () => [],
        signTx: async () => "",
      },
    },
    status: "connected",
    error: null,
    refreshWallets: () => {},
    connect: async () => false,
    disconnect: () => {},
    refreshSession: async () => {},
    clearError: () => {},
  };
}

describe("CosignView independent verification, adversarial blocking, and witness merging", () => {
  it("verifies a genuine 2-of-3 Pay envelope/fragment, enables Sign for 0-ADA approver, and merges preserving txHash", async () => {
    const fx = await createReal2of3PayFixture();

    const envJson = fx.offchain.encodeCosignEnvelope({
      v: 1,
      network: "preprod",
      cbor: fx.partialCbor,
    });
    const parsedEnv = await parseCosignInput(envJson);
    expect(parsedEnv.ok).toBe(true);

    const fragment = fx.offchain.encodeCosignFragment(fx.partialCbor);
    const parsedFrag = await parseCosignInput(fragment);
    expect(parsedFrag.ok).toBe(true);
    if (!parsedFrag.ok) return;
    expect(parsedFrag.cbor).toBe(fx.partialCbor);

    const res = await resolveAndInspectCosignTx({
      cbor: parsedFrag.cbor,
      envelopeNetwork: "preprod",
      protocol: fx.protocol,
      providerPlan: PLAN,
      approverKeyHash: fx.approver2.keyHash,
      nowMs: NOW_MS,
      liveCampaignOverride: fx.live,
      knownUtxosOverride: fx.knownUtxos,
    });

    expect(res.blockingError).toBeNull();
    expect(res.inspection?.ok).toBe(true);
    expect(res.inspection?.quorumMet).toBe(false);
    expect(res.inspection?.spendsApproverInputs).toBe(false);
    expect(res.inspection?.signedApprovers).toEqual([fx.approver1.keyHash]);
    expect(res.inspection?.missingApprovers).toEqual([fx.approver2.keyHash]);

    const checklist = buildSecurityChecklist(res.inspection!, fx.approver2.keyHash);
    expect(checklist.every((item) => item.status === "pass")).toBe(true);

    const readyProtocol: ResolvedProtocolState = {
      status: "ready",
      network: "preprod",
      source: "session",
      protocol: fx.protocol,
      settingsDeployment: null,
      hashVerification: { ok: true, scriptHash: fx.protocol.scriptHash },
    };
    const html = renderToStaticMarkup(
      <CosignView
        initialFragment={fragment}
        providerPlan={PLAN}
        protocolState={readyProtocol}
        protocolOverride={null}
        onApplyProtocolOverride={() => {}}
        wallet={makeCosignerWallet(fx.approver2.keyHash, fx.approver2.address)}
        onOpenWalletDialog={() => {}}
        initialResult={res}
      />,
    );
    expect(html).toContain("All independent raw-CBOR checks passed");
    expect(html).toContain("Pure cosigner wallet connected (0 tADA)");
    expect(html).toContain("294 tADA");
    expect(html).toContain("6 tADA");
    expect(html).toContain("Sign as approver");
    expect(html).not.toContain("Signing blocked by failed checks");

    const app2Wit = fx.approver2.signWitness(fx.partialCbor);
    const mergedCbor = await mergeVerifiedWitness({
      baseCbor: fx.partialCbor,
      expectedTxHash: fx.txHash,
      witnessCbor: app2Wit,
      knownUtxos: fx.knownUtxos,
    });

    const finalRes = await resolveAndInspectCosignTx({
      cbor: mergedCbor,
      envelopeNetwork: "preprod",
      protocol: fx.protocol,
      providerPlan: PLAN,
      approverKeyHash: fx.approver2.keyHash,
      nowMs: NOW_MS,
      liveCampaignOverride: fx.live,
      knownUtxosOverride: fx.knownUtxos,
    });
    expect(finalRes.inspection?.ok).toBe(true);
    expect(finalRes.inspection?.txHash).toBe(fx.txHash);
    expect(finalRes.inspection?.quorumMet).toBe(true);
    expect(finalRes.inspection?.missingApprovers).toEqual([]);
  }, 25_000);

  it("blocks signing on adversarial is_valid=false, tampered outputs, and spendsApproverInputs warning", async () => {
    const fx = await createReal2of3PayFixture();

    // Attack 1: Flip top-level CBOR is_valid byte from 0xf5 to 0xf4.
    const flippedCbor = flipIsValidToFalse(fx.mesh, fx.partialCbor);
    const flippedRes = await resolveAndInspectCosignTx({
      cbor: flippedCbor,
      envelopeNetwork: "preprod",
      protocol: fx.protocol,
      providerPlan: PLAN,
      approverKeyHash: fx.approver2.keyHash,
      nowMs: NOW_MS,
      liveCampaignOverride: fx.live,
      knownUtxosOverride: fx.knownUtxos,
    });

    expect(flippedRes.inspection?.ok).toBe(false);
    expect(
      flippedRes.inspection?.issues.some((i) => /is_valid = false/i.test(i)),
    ).toBe(true);

    const flippedChecklist = buildSecurityChecklist(flippedRes.inspection!, fx.approver2.keyHash);
    expect(flippedChecklist.find((c) => c.id === "is-valid")?.status).toBe("fail");

    const readyProtocol: ResolvedProtocolState = {
      status: "ready",
      network: "preprod",
      source: "session",
      protocol: fx.protocol,
      settingsDeployment: null,
      hashVerification: { ok: true, scriptHash: fx.protocol.scriptHash },
    };
    const blockedHtml = renderToStaticMarkup(
      <CosignView
        initialFragment={null}
        providerPlan={PLAN}
        protocolState={readyProtocol}
        protocolOverride={null}
        onApplyProtocolOverride={() => {}}
        wallet={makeCosignerWallet(fx.approver2.keyHash, fx.approver2.address)}
        onOpenWalletDialog={() => {}}
        initialResult={flippedRes}
      />,
    );
    expect(blockedHtml).toContain("Signing blocked by failed checks");
    expect(blockedHtml).toContain("FAIL");
    expect(blockedHtml).toContain("is_valid = false");

    // Attack 2: Tamper Output 1 (developer payout) to pay 100 ADA less.
    const tamperedCore = fx.mesh.core.Transaction.fromCbor(
      fx.mesh.core.TxCBOR(fx.partialCbor),
    ).toCore();
    const out1 = tamperedCore.body.outputs[1]!;
    out1.value.coins = out1.value.coins - 100_000_000n;
    const tamperedCbor = fx.mesh.core.Transaction.fromCore(tamperedCore).toCbor();

    const tamperedRes = await resolveAndInspectCosignTx({
      cbor: tamperedCbor,
      envelopeNetwork: "preprod",
      protocol: fx.protocol,
      providerPlan: PLAN,
      approverKeyHash: fx.approver2.keyHash,
      nowMs: NOW_MS,
      liveCampaignOverride: fx.live,
      knownUtxosOverride: fx.knownUtxos,
    });

    expect(tamperedRes.inspection?.ok).toBe(false);
    const tamperedChecklist = buildSecurityChecklist(tamperedRes.inspection!, fx.approver2.keyHash);
    expect(tamperedChecklist.find((c) => c.id === "outputs")?.status).toBe("fail");

    // Attack 3: Inspect with payer's keyHash as approverKeyHash -> spendsApproverInputs red warning.
    const payerWarningRes = await resolveAndInspectCosignTx({
      cbor: fx.partialCbor,
      envelopeNetwork: "preprod",
      protocol: fx.protocol,
      providerPlan: PLAN,
      approverKeyHash: fx.payer.keyHash,
      nowMs: NOW_MS,
      liveCampaignOverride: fx.live,
      knownUtxosOverride: fx.knownUtxos,
    });
    expect(payerWarningRes.inspection?.spendsApproverInputs).toBe(true);
    const payerHtml = renderToStaticMarkup(
      <CosignView
        initialFragment={null}
        providerPlan={PLAN}
        protocolState={readyProtocol}
        protocolOverride={null}
        onApplyProtocolOverride={() => {}}
        wallet={makeCosignerWallet(fx.payer.keyHash, fx.payer.address)}
        onOpenWalletDialog={() => {}}
        initialResult={payerWarningRes}
      />,
    );
    expect(payerHtml).toContain("WARNING: Transaction spends your connected wallet UTxO or collateral");

    // Attack 4: Multi-address wallet where primary key is approver2, but a secondary HD key OR
    // collateral outpoint matches the transaction's spending/collateral inputs -> blocked!
    const multiAddrRes = await resolveAndInspectCosignTx({
      cbor: fx.partialCbor,
      envelopeNetwork: "preprod",
      protocol: fx.protocol,
      providerPlan: PLAN,
      approverKeyHash: fx.approver2.keyHash,
      approverKeyHashes: [fx.approver2.keyHash, fx.payer.keyHash],
      walletCollateralOutpoints: [`${"99".repeat(32)}#1`],
      nowMs: NOW_MS,
      liveCampaignOverride: fx.live,
      knownUtxosOverride: fx.knownUtxos,
    });
    expect(multiAddrRes.walletOwnsSpentInputs).toBe(true);
    expect(multiAddrRes.walletOwnedSpentRefs?.length).toBeGreaterThan(0);

    const multiChecklist = buildSecurityChecklist(multiAddrRes.inspection!, fx.approver2.keyHash, {
      walletOwnsSpentInputs: multiAddrRes.walletOwnsSpentInputs,
      walletOwnedSpentRefs: multiAddrRes.walletOwnedSpentRefs,
      checkedKeyCount: 2,
    });
    expect(multiChecklist.find((c) => c.id === "approver-inputs")?.status).toBe("fail");

    const multiHtml = renderToStaticMarkup(
      <CosignView
        initialFragment={null}
        providerPlan={PLAN}
        protocolState={readyProtocol}
        protocolOverride={null}
        onApplyProtocolOverride={() => {}}
        wallet={makeCosignerWallet(fx.approver2.keyHash, fx.approver2.address)}
        onOpenWalletDialog={() => {}}
        initialResult={multiAddrRes}
      />,
    );
    expect(multiHtml).toContain("Signing blocked by failed checks");
    expect(multiHtml).toContain("matches wallet collateral UTxO");
  }, 25_000);
});
