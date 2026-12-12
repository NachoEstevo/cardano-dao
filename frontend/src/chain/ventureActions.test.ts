import {
  DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST, core, mConStr0, mConStr1, serializeData, TxBuilder,
} from "@meshsdk/core";
import * as lib from "cardao-build-off-chain";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MemberRecovery } from "../components/MemberTransaction";
import { VentureReview } from "../components/venture/VentureTransaction";
import * as loaders from "../lib/offchain";
import { formatAda, formatUtcDateTime } from "./format";
import { address, key, signWitness, wallet } from "./memberWallet.fixture";
import { ventureTransactions } from "./pendingVenture";
import * as chain from "./protocol";
import * as providers from "./provider";
import {
  prepareVentureTx, safeVentureText, signVentureTx, ventureError, VentureReviewError, ventureWalletProblem, type VentureQuote,
} from "./ventureActions";

const plan = {
  kind: "koios-proxy", network: "preprod", transport: "koios", endpoint: "/chain", label: "", detail: "",
} as const;
const ada = 1_000_000n;
const now = Math.floor(Date.now() / 1000) * 1000;
const rules = { open: true, minQuorum: 2, maxContributors: 7, fee: 200, feeTo: address(15) };
const terms: lib.VentureTerms = {
  title: "Reporting", brief: "Generate quarterly reports", developer: address(8), goal: 5, unitPrice: 25n * ada,
  minimumYes: 4, quorum: 2, fundingDeadline: now + 300_000, deliveryDeadline: now + 600_000,
  voteClose: now + 900_000, offer: "Install the tool", price: 100n * ada, perSale: 40n * ada,
  saleWindow: 3_600_000, fee: rules.fee, feeTo: rules.feeTo,
};
const opened = lib.openVenture(terms, rules, now, now + 1);
const funded = [1, 3, 1].reduce((v, units, i) => lib.backVenture(v, address(i + 1), units, now + 1), opened);
const delivered = lib.deliverVenture(funded, "Build #51", now + 1);
const yes = lib.voteOnVenture(delivered, key(1), true, now + 1);
const approved = lib.voteOnVenture(yes, key(2), true, now + 1);
const selling = lib.resolveVenture(approved, terms.voteClose, terms.voteClose + 1_000).next!;
const review = (quote: VentureQuote) => renderToStaticMarkup(createElement(VentureReview, { quote }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("requires a Preprod payment wallet and a public Preprod provider", () => {
  const { session } = wallet(3);
  expect(ventureWalletProblem(plan, session)).toBeNull();
  expect(ventureWalletProblem({ ...plan, network: "mainnet" }, session)).toBeTruthy();
  expect(ventureWalletProblem({ ...plan, kind: "devnet", transport: "yaci" }, session)).toBeTruthy();
  for (const drift of [{ networkId: 1 }, { networkMagic: 2 }, { isPureCosigner: true }, { paymentKeyHash: null }]) {
    expect(ventureWalletProblem(plan, { ...session, ...drift })).toBeTruthy();
  }
});

it("keeps deceptive public text and private provider details out of a review", () => {
  expect(safeVentureText("Entrega\n日本語")).toBe(true);
  for (const bad of ["  ", "bad\u202Etext", "bad\u200Btext", "bad\u0000text", "bad\ud800"]) {
    expect(safeVentureText(bad)).toBe(false);
  }
  expect(safeVentureText("�", "ff")).toBe(false);
  expect(ventureError(new VentureReviewError("Choose a key.")).message).toBe("Choose a key.");
  for (const error of [new Error("collateral return secret"), { code: -4, info: "secret" }, new Error("secret")]) {
    expect(JSON.stringify(ventureError(error))).not.toContain("secret");
  }
});

/** Use the registered script, real Mesh builder and offline CIP-30 inputs. */
function fixture(actor: number, venture = opened, block = now) {
  const { session, api, payer } = wallet(actor);
  const settings = lib.settingsRefFor(lib.getDeployment("preprod")!.settings, 0);
  const protocol = lib.resolveVentureProtocol(settings);
  const settingsUtxo = {
    input: { txHash: "ee".repeat(32), outputIndex: 0 },
    output: { address: settings.address, amount: [
      { unit: "lovelace", quantity: "3000000" },
      { unit: settings.policyId + settings.tokenName, quantity: "1" },
    ], plutusData: serializeData(mConStr0([lib.protocolSettingsData(rules), mConStr1([]), mConStr1([])])) },
  };
  const utxo = {
    input: { txHash: "aa".repeat(32), outputIndex: 0 },
    output: { address: protocol.address, plutusData: lib.encodeVentureDatum(venture), amount: [
      { unit: protocol.policyId + "bb".repeat(32), quantity: "1" },
      { unit: "lovelace", quantity: String(lib.ventureBalance(venture)) },
    ] },
  };
  const live = lib.parseLiveVenture(utxo, protocol)!;
  const read = vi.fn().mockImplementation(async target => [target === settings.address ? settingsUtxo : utxo]);
  const tip = { blockHash: "44".repeat(32), height: 3, slot: 4, epoch: 5, checkedAtMs: block, blockTimeMs: block };
  vi.spyOn(providers, "fetchChainTip").mockResolvedValue(tip);
  const send = vi.fn();
  const confirm = vi.fn();
  // With a CIP-30 payer Mesh resolves the opening seed by reference through the provider.
  const inputs = payer.utxos.map(cbor => core.fromTxUnspentOutput(core.TransactionUnspentOutput.fromCbor(cbor)));
  const provider = {
    fetchAddressUTxOs: read, submitTx: send,
    fetchUTxOs: async (hash: string) => inputs.filter(u => u.input.txHash === hash),
  } as unknown as providers.MeshChainProvider;
  const offline = {
    referenceScriptUtxo: null,
    builder: new TxBuilder({
      network: "preprod", provider, params: DEFAULT_PROTOCOL_PARAMETERS,
      costModels: [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST],
    }),
  };
  vi.spyOn(providers, "createMeshProvider").mockResolvedValue(provider);
  vi.spyOn(loaders, "loadOffChainLibrary").mockResolvedValue({ ...lib, default: lib, confirmCampaignTransaction: confirm });
  vi.spyOn(chain, "loadCampaignChain").mockResolvedValue({
    network: "preprod", provider,
    offchain: {
      ...lib, default: lib, confirmCampaignTransaction: confirm,
      buildVentureTx: args => lib.buildVentureTx({ ...args, ...offline }),
      buildOpenVentureTx: args => lib.buildOpenVentureTx({ ...args, ...offline }),
    },
  });
  return { session, api, protocol, live, read, settingsUtxo, send, confirm, tip };
}

function tab() {
  const items = new Map<string, string>();
  vi.stubGlobal("window", { sessionStorage: {
    getItem: (name: string) => items.get(name) ?? null,
    setItem: (name: string, value: string) => items.set(name, value),
    removeItem: (name: string) => items.delete(name),
  } });
  return items;
}

describe.skipIf(!lib.hasBundledBlueprint())("reviewing an executable backer project transaction", () => {
  it("requires the developer key, charges only the reserve and rechecks the opening Settings output", async () => {
    const { session, api, protocol, read, settingsUtxo } = fixture(8);
    const request = { action: "open", terms } as const;
    await expect(prepareVentureTx(request, protocol, plan, wallet(1).session)).rejects.toThrow(/key/);
    await expect(prepareVentureTx({ ...request, terms: { ...terms, fee: 0 } }, protocol, plan, session))
      .rejects.toThrow(/Settings/);
    const quote = await prepareVentureTx(request, protocol, plan, session);
    expect(quote.amounts).toMatchObject({ gross: 15n * ada, incoming: 0n, otherRecipients: false });
    expect(quote.spend.paymentKeys).toEqual([key(8)]);
    const html = review(quote);
    for (const item of [terms.brief, terms.offer, terms.developer, terms.feeTo, "15 tADA", "125 tADA",
      formatUtcDateTime(terms.voteClose), formatAda(15n * ada + quote.tx.summary.fee)]) expect(html).toContain(item);
    read.mockResolvedValue([{ ...settingsUtxo, input: { ...settingsUtxo.input, outputIndex: 1 } }]);
    await expect(signVentureTx(quote, () => true, vi.fn())).rejects.toMatchObject({ code: "UTXO_NOT_FOUND" });
    expect(api.signTx).not.toHaveBeenCalled();
  });

  it("rechecks the opening seed before signing and preserves the new project ID after a network interruption", async () => {
    const items = tab();
    const { session, api, protocol, send, confirm } = fixture(8);
    const quote = await prepareVentureTx({ action: "open", terms }, protocol, plan, session);
    const { txHash, summary } = quote.tx;
    api.getUtxos.mockResolvedValueOnce((await api.getUtxos()).slice(1));
    await expect(signVentureTx(quote, () => true, vi.fn())).rejects.toMatchObject({ code: "UTXO_NOT_FOUND" });
    expect(api.signTx).not.toHaveBeenCalled();
    api.signTx.mockImplementationOnce(async cbor => signWitness(8, cbor));
    send.mockResolvedValue(txHash);
    confirm.mockRejectedValueOnce(new Error("offline"));
    const receipt = await ventureTransactions.submit(quote, () => true, vi.fn());
    expect(receipt.phase).toBe("submitted");
    expect(JSON.parse(items.get("rally:preprod:venture:open")!)).toStrictEqual({
      txHash, openedVentureId: summary.ventureId, validUntil: summary.validUntil,
    });
    expect(ventureTransactions.read("open")?.openedId).toBe(summary.ventureId);
    await expect(ventureTransactions.submit(quote, () => true, vi.fn())).rejects.toThrow(/pending/);
    expect(await ventureTransactions.check("open", plan, receipt)).toMatchObject({ phase: "confirmed", txHash });
    expect(items.size).toBe(0);
    expect(send).toHaveBeenCalledExactlyOnceWith(quote.tx.built.signedTx);
  });

  it("binds a deposit to its refund key and rejects redirected change", async () => {
    const { session, live, protocol } = fixture(1);
    const back = { action: "back", refundTo: address(1), units: 3, live } as const;
    await expect(prepareVentureTx(back, protocol, plan, wallet(2).session)).rejects.toThrow(/key/);
    await expect(prepareVentureTx(back, protocol, plan, { ...session, address: address(4) })).rejects.toThrow(/change address/);
    const quote = await prepareVentureTx(back, protocol, plan, session);
    expect(quote.payment).toBe(75n * ada);
    expect(quote.spend.paymentKeys).toEqual([key(1)]);
    const html = review(quote);
    for (const item of ["75 tADA", address(1), "full deposit", "nothing from sales",
      formatAda(-75n * ada - quote.tx.summary.fee)]) expect(html).toContain(item);
  });

  it("only lets the developer publish immutable evidence and explains the limits of proof", async () => {
    const { session, live, protocol } = fixture(8, funded);
    const deliver = { action: "deliver", evidence: "Build #51", live } as const;
    await expect(prepareVentureTx(deliver, protocol, plan, wallet(1).session)).rejects.toThrow(/key/);
    await expect(prepareVentureTx({ ...deliver, evidence: "bad\u202Etext" }, protocol, plan, session))
      .rejects.toThrow(VentureReviewError);
    const quote = await prepareVentureTx(deliver, protocol, plan, session);
    expect(quote.amounts.gross).toBe(0n);
    const html = review(quote);
    for (const item of ["Build #51", "cannot be replaced", "does not prove fulfillment", terms.developer,
      formatUtcDateTime(terms.voteClose)]) expect(html).toContain(item);
  });

  it("reviews a backer's deposit at risk and the public vote it replaces", async () => {
    const { session, live, protocol } = fixture(2, approved);
    const vote = { action: "vote", voter: key(2), approve: false, live } as const;
    await expect(prepareVentureTx(vote, protocol, plan, wallet(1).session)).rejects.toThrow(/key/);
    await expect(prepareVentureTx({ ...vote, approve: true }, protocol, plan, session)).rejects.toThrow(/already recorded/);
    const quote = await prepareVentureTx(vote, protocol, plan, session);
    const html = review(quote);
    for (const item of [key(2), "Vote NO", "Vote replaced", "last confirmed vote", "75 tADA", "Build #51"]) {
      expect(html).toContain(item);
    }
    expect(quote.amounts.gross).toBe(0n);
    const before = fixture(2, yes);
    const approval = await prepareVentureTx({ ...vote, live: before.live, approve: true }, protocol, plan, session);
    expect(review(approval)).toContain("entire deposit permanently");
  });

  it("blocks YES but keeps a NO vote available without echoing deceptive evidence", async () => {
    const { session, live, protocol } = fixture(1, { ...delivered, evidence: "forged\u202Etext" });
    const vote = { action: "vote", voter: key(1), approve: true, live } as const;
    await expect(prepareVentureTx(vote, protocol, plan, session)).rejects.toThrow(VentureReviewError);
    const quote = await prepareVentureTx({ ...vote, approve: false }, protocol, plan, session);
    expect(review(quote)).not.toContain("forged");
    expect(review(quote)).toContain("Text hidden");
  });

  it("quotes a late public resolution using the actual sales deadline and exact payouts, independent of Settings", async () => {
    const { session, live, protocol, read } = fixture(9, approved, terms.voteClose + 90_000);
    const quote = await prepareVentureTx({ action: "resolve", live }, protocol, plan, session);
    expect(quote.amounts).toMatchObject({ gross: 0n, incoming: 0n, otherRecipients: true });
    const html = review(quote);
    for (const item of ["Developer payment · 98 tADA", "Protocol fee · 2 tADA", "Backer refund · 25 tADA",
      formatUtcDateTime(quote.tx.summary.validUntil + terms.saleWindow), formatAda(-quote.tx.summary.fee)]) {
      expect(html).toContain(item);
    }
    expect(read.mock.calls.map(call => call[0])).toEqual([protocol.address]);
  });

  it("retains the closing hash for a failed vote and identifies a refund to the change address", async () => {
    const items = tab();
    const { session, api, live, protocol, send, confirm } = fixture(2, yes, terms.voteClose);
    const quote = await prepareVentureTx({ action: "resolve", live }, protocol, plan, session);
    expect(quote.amounts).toMatchObject({ gross: 0n, incoming: 75n * ada });
    const { txHash, summary } = quote.tx;
    const html = review(quote);
    for (const item of ["refund all deposits", "Developer reserve returned · 15 tADA", "Wallet change",
      "+" + formatAda(75n * ada - summary.fee)]) expect(html).toContain(item);
    api.signTx.mockImplementationOnce(async cbor => signWitness(2, cbor));
    send.mockResolvedValue(txHash);
    confirm.mockRejectedValueOnce(new Error("offline"));
    const receipt = await ventureTransactions.submit(quote, () => true, vi.fn());
    const recovery = () => renderToStaticMarkup(createElement(MemberRecovery<VentureQuote>,
      { transactions: ventureTransactions, unit: live.unit, plan }));
    expect(recovery()).toContain("Check again");
    await ventureTransactions.check(live.unit, plan, receipt);
    expect(recovery()).toContain("Confirmed on chain");
    expect(recovery()).toContain(`https://preprod.cardanoscan.io/transaction/${txHash}`);
    expect(ventureTransactions.read(live.unit)).toMatchObject({ txHash, settlement: true, confirmed: true });
    expect(JSON.parse(items.get(`rally:preprod:venture:${live.unit}`)!)).toStrictEqual({
      txHash, validUntil: summary.validUntil, settlement: true,
    });
    ventureTransactions.clear(live.unit, txHash);
  });

  it("shows the complete buyer key, gross price, service and split even when the developer buys", async () => {
    const { session, live, protocol } = fixture(8, selling, terms.voteClose + 1_000);
    const buy = { action: "buy", buyer: key(4).toUpperCase(), live } as const;
    await expect(prepareVentureTx(buy, protocol, plan, session)).rejects.toThrow(/key/);
    const quote = await prepareVentureTx(buy, protocol, plan, { ...session, paymentKeyHashes: [key(4)] });
    expect(quote.spend.paymentKeys).toEqual([key(4)]);
    expect(core.Transaction.fromCbor(core.TxCBOR(quote.tx.cbor)).body().toCore().requiredExtraSignatures).toEqual([key(4)]);
    expect(quote.amounts).toMatchObject({ gross: 100n * ada, incoming: 60n * ada });
    const html = review(quote);
    for (const item of [key(4), "100 tADA", "60 tADA", "40 tADA", terms.offer, "no automatic refund",
      formatAda(-40n * ada - quote.tx.summary.fee)]) expect(html).toContain(item);
  });

  it("refuses an expired, stale, switched or missing payment before opening the signing prompt", async () => {
    const { session, live, protocol, api, tip, send } = fixture(4, selling, terms.voteClose + 1_000);
    const quote = await prepareVentureTx({ action: "buy", buyer: key(4), live }, protocol, plan, session);
    const sign = () => signVentureTx(quote, () => true, vi.fn());
    vi.mocked(providers.fetchChainTip).mockResolvedValueOnce({ ...tip, isStale: true });
    await expect(sign()).rejects.toThrow(/recent Preprod block/);
    vi.mocked(providers.fetchChainTip).mockResolvedValueOnce({ ...tip, blockTimeMs: quote.tx.summary.validUntil });
    await expect(sign()).rejects.toThrow(/EXPIRED/);
    api.getNetworkMagic.mockResolvedValueOnce(2);
    await expect(sign()).rejects.toThrow(/NETWORK_MISMATCH/);
    api.getChangeAddress.mockResolvedValueOnce("60" + key(7));
    await expect(sign()).rejects.toMatchObject({ code: -4 });
    api.getUtxos.mockResolvedValueOnce([]);
    await expect(sign()).rejects.toMatchObject({ code: "UTXO_NOT_FOUND" });
    expect(api.signTx).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("requires a secondary buyer key before and after signing, even with the same fee payer", async () => {
    const { session, live, protocol, api, send } = fixture(4, selling, terms.voteClose + 1_000);
    const quote = await prepareVentureTx({ action: "buy", buyer: key(5), live }, protocol, plan,
      { ...session, paymentKeyHashes: [key(5)] });
    const sign = () => signVentureTx(quote, () => true, vi.fn());
    await expect(sign()).rejects.toThrow(/payment key/);
    expect(api.signTx).not.toHaveBeenCalled();
    api.getUsedAddresses.mockResolvedValueOnce(["60" + key(5)]);
    api.signTx.mockImplementationOnce(async cbor => signWitness(4, cbor, 5));
    await expect(sign()).rejects.toThrow(/payment key/);
    expect(api.signTx.mock.calls[0]?.[0]).toBe(quote.tx.cbor);
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["project", "input", "page"])("does not submit when the %s changes inside the wallet prompt", async change => {
    const { session, live, protocol, api, read, send } = fixture(4, selling, terms.voteClose + 1_000);
    const quote = await prepareVentureTx({ action: "buy", buyer: key(4), live }, protocol, plan, session);
    let current = true;
    api.signTx.mockImplementationOnce(async cbor => {
      if (change === "project") read.mockResolvedValue([]);
      if (change === "input") api.getUtxos.mockResolvedValue([]);
      if (change === "page") current = false;
      return signWitness(4, cbor);
    });
    const result = ventureTransactions.submit(quote, () => current, vi.fn());
    if (change === "page") await expect(result).rejects.toThrow(VentureReviewError);
    else await expect(result).rejects.toMatchObject({ code: "UTXO_NOT_FOUND" });
    expect(api.signTx).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    expect(ventureTransactions.read(live.unit)).toBeNull();
  });

  it("saves only the public purchase hash and expiry before sending and never pays twice", async () => {
    const items = tab();
    const { session, live, protocol, api, send, confirm } = fixture(4, selling, terms.voteClose + 1_000);
    const quote = await prepareVentureTx({ action: "buy", buyer: key(4), live }, protocol, plan, session);
    const { txHash, summary } = quote.tx;
    api.signTx.mockImplementationOnce(async cbor => signWitness(4, cbor));
    let atSend: string | undefined;
    send.mockImplementationOnce(async () => {
      atSend = items.get(`rally:preprod:venture:${live.unit}`);
      throw new Error("connection interrupted");
    });
    confirm.mockRejectedValueOnce(new Error("offline"));
    const receipt = await ventureTransactions.submit(quote, () => true, vi.fn());
    expect(receipt).toMatchObject({ phase: "submission-uncertain", txHash });
    expect(JSON.parse(atSend!)).toStrictEqual({ txHash, validUntil: summary.validUntil });
    await expect(ventureTransactions.submit(quote, () => true, vi.fn())).rejects.toThrow(/pending/);
    expect(await ventureTransactions.check(live.unit, plan, receipt)).toMatchObject({ phase: "confirmed", txHash });
    expect(api.signTx).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(items.size).toBe(0);
  });

  it("allocates only the eligible shares and charges the submitting backer just the network fee", async () => {
    const sold = lib.buyFromVenture(selling, terms.voteClose + 1_000).next;
    const { session, live, protocol } = fixture(1, sold, sold.salesClose!);
    const quote = await prepareVentureTx({ action: "settle", live }, protocol, plan, session);
    expect(quote.amounts).toMatchObject({ gross: 0n, incoming: 10n * ada, otherRecipients: true });
    const html = review(quote);
    for (const item of ["Developer reserve returned · 15 tADA", "Backer sales share · 10 tADA",
      "Backer sales share · 30 tADA", "+" + formatAda(10n * ada - quote.tx.summary.fee)]) expect(html).toContain(item);
    expect(html).not.toContain(address(3));
  });

  it("lets an outsider return the reserve after zero sales, but only at the first eligible block", async () => {
    const { session, live, protocol, tip } = fixture(9, selling, selling.salesClose!);
    const settle = () => prepareVentureTx({ action: "settle", live }, protocol, plan, session);
    vi.mocked(providers.fetchChainTip).mockResolvedValueOnce({ ...tip, blockTimeMs: tip.blockTimeMs - 1_000 });
    await expect(settle()).rejects.toThrow(VentureReviewError);
    const quote = await settle();
    expect(quote.tx.summary.recipients).toEqual([{ role: "reserve", address: address(8), lovelace: 15n * ada }]);
    expect(review(quote)).toContain("0 sales · 0 tADA");
    expect(quote.amounts).toMatchObject({ gross: 0n, incoming: 0n, otherRecipients: true });
  });
});
