import {
  DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST, mConStr0, mConStr1, serializeData, TxBuilder,
} from "@meshsdk/core";
import * as lib from "cardao-build-off-chain";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TreasuryReview } from "../components/treasury/TreasuryTransaction";
import * as loaders from "../lib/offchain";
import { formatAda, formatUtcDateTime } from "./format";
import { address, key, signWitness, wallet } from "./memberWallet.fixture";
import { treasuryTransactions } from "./pendingTreasury";
import * as chain from "./protocol";
import * as providers from "./provider";
import {
  prepareTreasuryTx, signTreasuryTx, treasuryError, treasuryWalletProblem, TreasuryReviewError, type TreasuryQuote,
} from "./treasuryActions";

const plan = {
  kind: "koios-proxy", network: "preprod", transport: "koios", endpoint: "/chain", label: "", detail: "",
} as const;
const ada = 1_000_000n;
const now = Math.floor(Date.now() / 1000) * 1000;
const terms: lib.TreasuryTerms = {
  name: "Tooling", purpose: "Maintain our integration", offer: "Installation",
  members: [{ refundTo: address(1), units: 25 }, { refundTo: address(2), units: 75 }],
  unitPrice: ada, price: 20n * ada, maxInvoice: 15n * ada, spendLimit: 25n * ada,
  fundingDeadline: now + 300_000, voteWindow: 120_000, closesAt: now + 3_600_000,
};

const funded = lib.joinTreasury(lib.openTreasury(terms, now, now + 1), key(2), now + 1);
const invoice = { proposer: key(1), recipient: address(4), title: "Audit", evidence: "Report", amount: 10n * ada };
const proposed = lib.proposeInvoice(funded, invoice, now, now + 1_000);
const review = (quote: TreasuryQuote) => renderToStaticMarkup(createElement(TreasuryReview, { quote }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("blocks unsupported providers, Preview, Mainnet and cosigners before preparing a treasury payment", () => {
  const { session } = wallet(3);
  expect(treasuryWalletProblem(plan, session)).toBeNull();
  expect(treasuryWalletProblem({ ...plan, network: "preview" }, session)).toBeTruthy();
  expect(treasuryWalletProblem({ ...plan, kind: "devnet", transport: "yaci" }, session)).toBeTruthy();
  for (const drift of [{ networkId: 1 }, { networkMagic: 2 }, { isPureCosigner: true }, { paymentKeyHash: null }]) {
    expect(treasuryWalletProblem(plan, { ...session, ...drift })).toBeTruthy();
  }
});

it("shows local validation errors and keeps extension and provider details private", () => {
  expect(treasuryError(new TreasuryReviewError("Check the amount.")).message).toBe("Check the amount.");
  for (const error of [new Error("collateral return secret"), { code: -4, info: "secret" }, new Error("secret")]) {
    expect(JSON.stringify(treasuryError(error))).not.toContain("secret");
  }
});

// Real deployment, datum reader and Mesh builder. Supply the chain and wallet inputs offline.
function fixture(actor: number, treasury = lib.openTreasury(terms, now, now + 1), block = now) {
  const { session, api, payer } = wallet(actor);
  const settings = lib.settingsRefFor(lib.getDeployment("preprod")!.settings, 0);
  const protocol = lib.resolveTreasuryProtocol(settings);
  const settingsUtxo = {
    input: { txHash: "ee".repeat(32), outputIndex: 0 },
    output: {
      address: settings.address, amount: [
        { unit: "lovelace", quantity: "3000000" },
        { unit: settings.policyId + settings.tokenName, quantity: "1" },
      ],
      plutusData: serializeData(mConStr0([
        lib.protocolSettingsData({ open: true, minQuorum: 2, maxContributors: 1, fee: 200, feeTo: address(15) }),
        mConStr1([]), mConStr1([]),
      ])),
    },
  };
  const utxo = {
    input: { txHash: "aa".repeat(32), outputIndex: 0 },
    output: { address: protocol.address, plutusData: serializeData(lib.treasuryDatum(treasury)), amount: [
      { unit: protocol.policyId + "bb".repeat(32), quantity: "1" },
      { unit: "lovelace", quantity: String(lib.treasuryBalance(treasury)) },
    ] },
  };
  const live = lib.parseLiveTreasury(utxo, protocol)!;
  const read = vi.fn().mockImplementation(async target => [target === settings.address ? settingsUtxo : utxo]);
  vi.spyOn(providers, "fetchChainTip").mockResolvedValue({
    blockHash: "44".repeat(32), height: 3, slot: 4, epoch: 5, checkedAtMs: block, blockTimeMs: block,
  });
  const offline = {
    payer, referenceScriptUtxo: null,
    builder: new TxBuilder({
      network: "preprod", params: DEFAULT_PROTOCOL_PARAMETERS,
      costModels: [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST],
    }),
  };
  const send = vi.fn();
  const confirm = vi.fn();
  const provider = { fetchAddressUTxOs: read, submitTx: send } as unknown as providers.MeshChainProvider;
  vi.spyOn(providers, "createMeshProvider").mockResolvedValue(provider);
  vi.spyOn(loaders, "loadOffChainLibrary").mockResolvedValue({ ...lib, default: lib, confirmCampaignTransaction: confirm });
  vi.spyOn(chain, "loadCampaignChain").mockResolvedValue({
    network: "preprod", provider,
    offchain: {
      ...lib, default: lib, confirmCampaignTransaction: confirm,
      buildTreasuryTx: args => lib.buildTreasuryTx({ ...args, ...offline }),
      buildOpenTreasuryTx: args => lib.buildOpenTreasuryTx({ ...args, ...offline }),
    },
  });
  return { api, session, live, protocol, read, settingsUtxo, send, confirm, provider };
}

describe.skipIf(!lib.hasBundledBlueprint())("reviewing an executable treasury transaction", () => {
  it("requires the founder's key and prices the deposit and reserve separately", async () => {
    const { protocol, session, api, settingsUtxo, read } = fixture(1);
    const request = { action: "open", terms } as const;
    await expect(prepareTreasuryTx(request, protocol, plan, wallet(3).session)).rejects.toThrow(/key/);
    const quote = await prepareTreasuryTx(request, protocol, plan, session);
    expect(quote.payment).toBe(25n * ada);
    expect(quote.reserve).toBe(15n * ada);
    expect(quote.tx.summary.recipients).toEqual([{ address: protocol.address, role: "treasury", lovelace: 40n * ada }]);
    const html = review(quote);
    for (const item of ["25 tADA", "15 tADA", "40 tADA", address(1), address(2), formatAda(40n * ada + quote.tx.summary.fee)]) {
      expect(html).toContain(item);
    }
    read.mockResolvedValue([{ ...settingsUtxo, input: { ...settingsUtxo.input, outputIndex: 1 } }]);
    await expect(signTreasuryTx(quote, () => true, vi.fn())).rejects.toMatchObject({ code: "UTXO_NOT_FOUND" });
    expect(api.signTx).not.toHaveBeenCalled();
  });

  it("allows an HD member to deposit but rejects a change output outside the session", async () => {
    const { live, protocol, session } = fixture(3);
    const join = { action: "join", member: key(2), live } as const;
    await expect(prepareTreasuryTx(join, protocol, plan, session)).rejects.toThrow(/key/);
    const hd = { ...session, paymentKeyHashes: [key(2)] };
    const quote = await prepareTreasuryTx(join, protocol, plan, hd);
    expect(quote.payment).toBe(75n * ada);
    expect(quote.reserve).toBe(0n);
    expect(quote.tx.built.signers.keyHashes).toContain(key(2));
    expect(quote.amounts.change[0]?.address).toBe(session.address);
    await expect(prepareTreasuryTx(join, protocol, plan, { ...hd, address: address(4) })).rejects.toThrow(/change address/);
  });

  it("does not ask for a signature after an account, testnet, deadline or output change", async () => {
    const { live, protocol, session, api, read, send } = fixture(3, funded);
    const quote = await prepareTreasuryTx({ action: "buy", live }, protocol, plan, session);
    const sign = () => signTreasuryTx(quote, () => true, vi.fn());
    api.getNetworkMagic.mockResolvedValueOnce(2);
    await expect(sign()).rejects.toThrow(/NETWORK_MISMATCH/);
    api.getChangeAddress.mockResolvedValueOnce("60" + key(4));
    await expect(sign()).rejects.toMatchObject({ code: -4 });
    vi.spyOn(Date, "now").mockReturnValueOnce(quote.tx.summary.validUntil);
    await expect(sign()).rejects.toThrow(/EXPIRED/);
    read.mockResolvedValue([]);
    await expect(sign()).rejects.toMatchObject({ code: "UTXO_NOT_FOUND" });
    expect(api.signTx).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("rechecks a required HD key before and after signing even with an unchanged change address", async () => {
    const { api, protocol, session, live, send } = fixture(3);
    const quote = await prepareTreasuryTx({ action: "join", live, member: key(2) }, protocol, plan,
      { ...session, paymentKeyHashes: [key(2)] });
    const sign = () => signTreasuryTx(quote, () => true, vi.fn());
    await expect(sign()).rejects.toThrow(/payment key/);
    expect(api.signTx).not.toHaveBeenCalled();
    api.getUsedAddresses.mockResolvedValueOnce(["60" + key(2).toUpperCase()]);
    api.signTx.mockImplementationOnce(async cbor => signWitness(3, cbor, 2));
    await expect(sign()).rejects.toThrow(/payment key/);
    expect(api.signTx).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });

  it("rechecks the wallet inputs including the opening seed at both signing boundaries", async () => {
    const { api, protocol, session, send } = fixture(1);
    const quote = await prepareTreasuryTx({ action: "open", terms }, protocol, plan, session);
    const sign = () => signTreasuryTx(quote, () => true, vi.fn());
    const remaining = (await api.getUtxos()).slice(1);
    api.getUtxos.mockResolvedValueOnce(remaining);
    await expect(sign()).rejects.toMatchObject({ code: "UTXO_NOT_FOUND" });
    expect(api.signTx).not.toHaveBeenCalled();
    api.signTx.mockImplementationOnce(async cbor => {
      api.getUtxos.mockResolvedValue(remaining);
      return signWitness(1, cbor);
    });
    await expect(sign()).rejects.toMatchObject({ code: "UTXO_NOT_FOUND" });
    expect(api.signTx).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });

  it("shows the slot-rounded invoice vote deadline and blocks another member's proposal or ballot", async () => {
    const { live, protocol, session } = fixture(1, funded);
    const request = { action: "propose", invoice, live } as const;
    await expect(prepareTreasuryTx(request, protocol, plan, wallet(2).session)).rejects.toThrow(/key/);
    const quote = await prepareTreasuryTx(request, protocol, plan, session);
    expect(quote.payment).toBe(0n);
    const html = review(quote);
    expect(html).toContain(formatUtcDateTime(quote.tx.summary.validUntil + terms.voteWindow));
    expect(html).toContain(invoice.recipient);
    expect(html).toContain("10 tADA");
    const voted = lib.voteOnInvoice(proposed, key(1), true, now + 1);
    const ballot = fixture(1, voted);
    const vote = { action: "vote", voter: key(1), approve: false, live: ballot.live } as const;
    await expect(prepareTreasuryTx(vote, ballot.protocol, plan, wallet(2).session)).rejects.toThrow(/key/);
    await expect(prepareTreasuryTx({ ...vote, approve: true }, ballot.protocol, plan, ballot.session))
      .rejects.toThrow(/already recorded/);
    const change = await prepareTreasuryTx(vote, ballot.protocol, plan, ballot.session);
    expect(review(change)).toContain("Vote NO");
    await expect(signTreasuryTx(change, () => true, vi.fn())).rejects.toMatchObject({ code: "SIGN_DECLINED" });
    expect(ballot.send).not.toHaveBeenCalled();
  });

  it.each([false, true])("charges only the fee to an outside resolver, approved = %s", async approved => {
    const vote = lib.voteOnInvoice(proposed, key(2), true, now + 1);
    const voted = lib.voteOnInvoice(vote, key(1), approved, now + 1);
    const { live, protocol, session } = fixture(3, voted, voted.pending!.voteClose);
    const quote = await prepareTreasuryTx({ action: "resolve", live }, protocol, plan, session);
    expect(quote.payment).toBe(0n);
    expect(review(quote)).toContain(approved ? "Invoice paid · 10 tADA" : "Invoice declined");
    expect(quote.tx.summary.recipients[0]?.lovelace).toBe((approved ? 105n : 115n) * ada);
  });

  it("returns the founder reserve separately, with a public settlement independent of Settings", async () => {
    const sold = lib.buyFromTreasury(funded, now + 1);
    const { live, protocol, session, read } = fixture(3, sold, terms.closesAt);
    const quote = await prepareTreasuryTx({ action: "settle", live }, protocol, plan, session);
    expect(quote.payment).toBe(0n);
    const html = review(quote);
    expect(html).toContain("Founder reserve returned · 15 tADA");
    expect(html).toContain("Member payout · 30 tADA");
    expect(html).toContain("Member payout · 90 tADA");
    expect(html).toContain(formatAda(-quote.tx.summary.fee));
    expect(html).toContain("other addresses");
    expect(read.mock.calls.map(call => call[0])).toEqual([protocol.address]);
  });

  it("nets the founder's deposit and reserve against the fee without counting change", async () => {
    const { live, protocol, session } = fixture(1, undefined, terms.fundingDeadline);
    const quote = await prepareTreasuryTx({ action: "settle", live }, protocol, plan, session);
    const html = review(quote);
    expect(html).toContain("Wallet change");
    expect(html).toContain("Payouts to your wallet");
    expect(html).toContain("40 tADA");
    expect(html).toContain("Net wallet change");
    expect(html).toContain("+" + formatAda(40n * ada - quote.tx.summary.fee));
    expect(html).not.toContain("You pay now");
  });

  it("counts an approved invoice paid to a secondary wallet key, excluding the continuing balance", async () => {
    const yes = lib.voteOnInvoice(proposed, key(2), true, now + 1);
    const voted = lib.voteOnInvoice(yes, key(1), true, now + 1);
    const { live, protocol, session } = fixture(3, voted, voted.pending!.voteClose);
    const quote = await prepareTreasuryTx({ action: "resolve", live }, protocol, plan, {
      ...session, paymentKeyHashes: [key(4).toUpperCase()],
    });
    expect(review(quote)).toContain("+" + formatAda(10n * ada - quote.tx.summary.fee));
  });

  it("waits for the chain deadline and refuses to build from a stale block", async () => {
    const { live, protocol, session } = fixture(3, funded, terms.closesAt - 1_000);
    const settle = () => prepareTreasuryTx({ action: "settle", live }, protocol, plan, session);
    await expect(settle()).rejects.toThrow(/after expiry/);
    vi.mocked(providers.fetchChainTip).mockResolvedValueOnce({
      blockHash: "44".repeat(32), height: 3, slot: 4, epoch: 5, checkedAtMs: now,
      blockTimeMs: terms.closesAt, isStale: true,
    });
    await expect(settle()).rejects.toThrow(/recent Preprod block/);
  });

  it("rejects a concurrent state change while the CIP-30 prompt is open", async () => {
    const { live, protocol, session, api, read, send } = fixture(3, funded);
    const quote = await prepareTreasuryTx({ action: "buy", live }, protocol, plan, session);
    api.signTx.mockImplementationOnce(async cbor => {
      read.mockResolvedValue([]);
      return signWitness(3, cbor);
    });
    await expect(treasuryTransactions.submit(quote, () => true, vi.fn())).rejects.toMatchObject({ code: "UTXO_NOT_FOUND" });
    expect(api.signTx.mock.calls[0]?.[0]).toBe(quote.tx.cbor);
    expect(send).not.toHaveBeenCalled();
    expect(treasuryTransactions.read(live.unit)).toBeNull();
  });

  it("checks an interrupted purchase by its saved hash without a second signature or payment", async () => {
    const items = new Map<string, string>();
    vi.stubGlobal("window", { sessionStorage: {
      getItem: (name: string) => items.get(name) ?? null,
      setItem: (name: string, value: string) => items.set(name, value),
      removeItem: (name: string) => items.delete(name),
    } });
    const { live, protocol, session, api, send, confirm, provider } = fixture(3, funded);
    const quote = await prepareTreasuryTx({ action: "buy", live }, protocol, plan, session);
    const { txHash, summary } = quote.tx;
    expect(quote.payment).toBe(20n * ada);
    const html = review(quote);
    expect(html).toContain("Price paid to the treasury");
    expect(html).toContain("Wallet change");
    expect(html).toContain(session.address);
    expect(html).toContain(formatAda(20n * ada + summary.fee));
    expect(html).toContain("no membership or automatic refund");
    api.signTx.mockImplementationOnce(async cbor => signWitness(3, cbor));
    let atSend: string | undefined;
    send.mockImplementation(async () => {
      atSend = items.get(`rally:preprod:treasury:${live.unit}`);
      throw new Error("unreachable");
    });
    confirm.mockRejectedValueOnce(new Error("offline"));
    const receipt = await treasuryTransactions.submit(quote, () => true, vi.fn());
    expect(receipt).toMatchObject({ txHash, phase: "submission-uncertain" });
    expect(JSON.parse(atSend!)).toStrictEqual({ txHash, validUntil: summary.validUntil });
    await expect(treasuryTransactions.submit(quote, () => true, vi.fn())).rejects.toThrow(/pending/);
    expect(await treasuryTransactions.check(live.unit, { ...plan, network: "preview" }, receipt)).toEqual(receipt);
    confirm.mockResolvedValue(undefined);
    expect(await treasuryTransactions.check(live.unit, plan, receipt)).toMatchObject({ txHash, phase: "confirmed" });
    expect(confirm).toHaveBeenLastCalledWith(txHash, provider);
    expect(api.signTx).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(items.size).toBe(0);
  });

  it("tracks the opened ID until confirmation even if the original wallet is no longer connected", async () => {
    const { api, protocol, session, send, confirm } = fixture(1);
    const quote = await prepareTreasuryTx({ action: "open", terms }, protocol, plan, session);
    const { txHash, summary } = quote.tx;
    const states: string[] = [];
    vi.stubGlobal("window", { get sessionStorage() { throw new Error("storage unavailable"); } });
    api.signTx.mockImplementationOnce(async cbor => signWitness(1, cbor));
    send.mockResolvedValue(txHash);
    confirm.mockRejectedValueOnce(new Error("offline"));
    const receipt = await treasuryTransactions.submit(quote, () => true, state => states.push(state.phase));
    expect(receipt).toMatchObject({ txHash, phase: "submitted" });
    expect(states).toEqual(["awaiting-signature", "signed", "submitting", "confirming"]);
    expect(treasuryTransactions.read("open")).toMatchObject({ openedId: summary.treasuryId, txHash, saved: false });
    const confirmed = await treasuryTransactions.check("open", plan, receipt);
    expect(confirmed.phase).toBe("confirmed");
    expect(treasuryTransactions.read("open")).toBeNull();
    expect(api.signTx).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledExactlyOnceWith(quote.tx.built.signedTx);
  });
});
