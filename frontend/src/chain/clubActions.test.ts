import {
  DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST, pubKeyAddress, serializeAddressObj, serializeData, TxBuilder,
} from "@meshsdk/core";
import * as lib from "cardao-build-off-chain";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectedWalletSession } from "../wallet/cip30";
import {
  checkClubTx, clubOpeningAccess, clubVotingAccess, clubWalletProblem, prepareClubTx,
  readClubOffer, signClubTx,
} from "./clubActions";
import * as chain from "./protocol";
import * as providers from "./provider";

const plan = {
  kind: "koios-proxy", network: "preprod", transport: "koios", endpoint: "/chain", label: "", detail: "",
} as const;
const key = (n: number) => n.toString(16).padStart(56, "0");
const address = (n: number) => serializeAddressObj(pubKeyAddress(key(n)), 0);
const ada = 1_000_000n;
const now = Math.floor(Date.now() / 1000) * 1000;
const offer = {
  offer: "Hosted installation", proposal: "Publish a compatibility report", beneficiary: address(4),
  price: 100n * ada, perSale: 40n * ada, grant: 10n * ada, salesClose: now + 120_000, voteClose: now + 300_000,
};
const members = [{ refundTo: address(1), units: 25 }, { refundTo: address(2), units: 75 }];
const campaign: lib.Campaign = {
  terms: {
    title: "Reporting", brief: "Build reporting tools", developer: address(3), sponsor: address(6),
    approvers: [key(1), key(2)], quorum: 2, goal: 100, minimum: 25, fundingDeadline: now - 120_000,
    reserve: 10n * ada, fee: 200, feeTo: address(7),
    milestones: [
      { unitPrice: 3n * ada, deadline: now - 60_000 },
      { unitPrice: 7n * ada, deadline: now + 60_000 },
    ],
  },
  positions: members, evidence: ["delivered"],
};

function wallet(actor: number) {
  const change = "60" + key(actor);
  const api = {
    getChangeAddress: vi.fn().mockResolvedValue(change), getNetworkId: async () => 0,
    getNetworkMagic: async () => 1, signTx: vi.fn().mockRejectedValue({ code: 2, info: "User declined" }),
    getUtxos: async () => [],
  };
  const session = {
    networkId: 0, networkMagic: 1, expectedNetwork: "preprod", paymentKeyHash: key(actor),
    paymentKeyHashes: [key(actor)], address: address(actor), rawChangeAddressHex: change, api,
  } as unknown as ConnectedWalletSession;
  return { session, api };
}

afterEach(() => vi.restoreAllMocks());

it("parses the developer's UTC terms and exact lovelace, rejecting ambiguous amounts and hidden controls", () => {
  const form = new FormData();
  const values = {
    offer: offer.offer, proposal: offer.proposal, beneficiary: offer.beneficiary, price: "100.000001",
    perSale: "40", grant: "10", salesClose: "2027-03-12T14:00", voteClose: "2027-03-15T14:00",
  };
  for (const [field, value] of Object.entries(values)) form.set(field, value);
  expect(readClubOffer(form)).toMatchObject({
    price: 100_000_001n, perSale: 40_000_000n, grant: 10_000_000n, salesClose: Date.UTC(2027, 2, 12, 14),
  });
  form.set("price", "1,50");
  expect(() => readClubOffer(form)).toThrow(/decimal/);
  form.set("price", "100");
  form.set("proposal", "Pay \u202Ethis reviewer");
  expect(() => readClubOffer(form)).toThrow(/control/);
});

it("rejects unsupported providers and wrong wallet networks before chain access", () => {
  const { session } = wallet(5);
  expect(clubWalletProblem(plan, session)).toBeNull();
  expect(clubWalletProblem({ ...plan, network: "mainnet" }, session)).toBeTruthy();
  expect(clubWalletProblem({ ...plan, kind: "devnet", transport: "yaci" }, session)).toBeTruthy();
  for (const drift of [{ networkId: 1 }, { networkMagic: 2 }, { isPureCosigner: true }]) {
    expect(clubWalletProblem(plan, { ...session, ...drift })).toBeTruthy();
  }
});

it("requires a paid and an outstanding milestone, distinct members and a developer payment key", async () => {
  const source = { campaign } as lib.LiveCampaign;
  const { session } = wallet(5);
  expect((await clubOpeningAccess(source, session))?.developer).toBe(false);
  expect((await clubOpeningAccess(source, { ...session, paymentKeyHashes: [key(3)] }))?.developer).toBe(true);
  for (const invalid of [
    { evidence: [] }, { evidence: ["first", "last"] },
    { positions: [members[0]!, { refundTo: address(1), units: 75 }] },
    { positions: [{ refundTo: address(2), units: 100 }] },
  ]) {
    expect(await clubOpeningAccess({ ...source, campaign: { ...source.campaign, ...invalid } }, session)).toBeNull();
  }
});

/** The normal club reader and builder with offline UTxOs and protocol parameters. */
function fixture(actor: number, block: number, ballots: lib.Ballot[] = []) {
  const { session, api } = wallet(actor);
  const deployment = lib.getDeployment("preprod")!;
  const protocol = lib.resolveClubProtocol(lib.resolveCampaignProtocol({
    networkId: 0, settings: lib.settingsRefFor(deployment.settings, 0),
  }));
  const club = {
    terms: { ...offer, developer: address(3), members, campaignId: "cc".repeat(32) }, sales: 1, ballots,
  };
  const utxo = {
    input: { txHash: "aa".repeat(32), outputIndex: 0 },
    output: { address: protocol.address, plutusData: serializeData(lib.clubDatum(club)), amount: [
      { unit: protocol.policyId + "bb".repeat(32), quantity: "1" },
      { unit: "lovelace", quantity: "50000000" },
    ] },
  };
  const live = lib.parseLiveClub(utxo, protocol)!;
  const read = vi.fn().mockResolvedValue([utxo]);
  const confirm = vi.fn().mockResolvedValue(undefined);
  vi.spyOn(providers, "fetchChainTip").mockResolvedValue({
    blockHash: "44".repeat(32), height: 3, slot: 4, epoch: 5, checkedAtMs: block, blockTimeMs: block,
  });
  const offline = {
    referenceScriptUtxo: null,
    builder: new TxBuilder({
      network: "preprod", params: DEFAULT_PROTOCOL_PARAMETERS,
      costModels: [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST],
    }),
    payer: { changeAddress: address(actor), utxos: [500n, 10n].map((value, outputIndex) => ({
      input: { txHash: "dd".repeat(32), outputIndex },
      output: { address: address(actor), amount: [{ unit: "lovelace", quantity: String(value * ada) }] },
    })) },
  };
  vi.spyOn(chain, "loadCampaignChain").mockResolvedValue({
    network: "preprod", provider: { fetchAddressUTxOs: read } as unknown as providers.MeshChainProvider,
    offchain: {
      ...lib, default: lib, confirmCampaignTransaction: confirm,
      buildClubTx: args => lib.buildClubTx({ ...args, ...offline }),
      buildOpenClubTx: args => lib.buildOpenClubTx({ ...args, ...offline }),
    },
  });
  return { api, session, live, protocol, read, confirm };
}

describe.skipIf(!lib.hasBundledBlueprint())("reviewing an executable club transaction", () => {
  it("opens from the exact paid campaign and refuses to sign after it closes", async () => {
    const { api, protocol, session, read } = fixture(3, now);
    const source = lib.parseLiveCampaign({
      input: { txHash: "ab".repeat(32), outputIndex: 0 },
      output: {
        address: protocol.campaign.address, plutusData: lib.encodeCampaignDatum(campaign),
        amount: [
          { unit: protocol.campaign.policyId + "cc".repeat(32), quantity: "1" },
          { unit: "lovelace", quantity: String(lib.campaignBalance(campaign)) },
        ],
      },
    }, protocol.campaign)!;
    read.mockResolvedValue([source.utxo]);
    const action = { action: "open", source, terms: offer } as const;
    await expect(prepareClubTx(action, protocol, plan, wallet(2).session)).rejects.toThrow(/developer/);
    const quote = await prepareClubTx(action, protocol, plan, session);
    expect(quote.tx.summary.nextClub?.terms).toEqual({ ...offer, campaignId: source.id, developer: address(3), members });
    expect(quote.tx.summary.recipients).toEqual([{ role: "club", address: protocol.address, lovelace: 10n * ada }]);
    read.mockResolvedValue([]);
    await expect(signClubTx(quote, () => true, vi.fn())).rejects.toMatchObject({ code: "UTXO_NOT_FOUND" });
    expect(api.signTx).not.toHaveBeenCalled();
  });

  it("quotes the buyer's seller payout and refuses to sign a concurrently replaced club output", async () => {
    const { api, live, protocol, session, read } = fixture(5, now);
    const quote = await prepareClubTx({ action: "buy", live }, protocol, plan, session);
    expect(quote.tx.summary.recipients).toEqual([
      { role: "club", address: protocol.address, lovelace: 90n * ada },
      { role: "developer", address: address(3), lovelace: 60n * ada },
    ]);
    expect(quote.tx.summary.fee).toBeGreaterThan(0n);
    read.mockResolvedValue([{ ...live.utxo, input: { ...live.utxo.input, outputIndex: 1 } }]);
    await expect(signClubTx(quote, () => true, vi.fn())).rejects.toMatchObject({ code: "UTXO_NOT_FOUND" });
    expect(api.signTx).not.toHaveBeenCalled();
  });

  it("lets a member change a confirmed ballot, and blocks an account switch before the wallet prompt", async () => {
    const { api, live, protocol, session } = fixture(2, offer.salesClose, [{ voter: key(2), approve: true }]);
    expect((await clubVotingAccess(live, session)).voters).toMatchObject([{ key: key(2), ballot: true }]);
    const action = { action: "vote", live, voter: key(2), approve: false } as const;
    await expect(prepareClubTx(action, protocol, plan, wallet(5).session)).rejects.toThrow(/member/);
    await expect(prepareClubTx({ ...action, approve: true }, protocol, plan, session)).rejects.toThrow(/new vote/);
    const quote = await prepareClubTx(action, protocol, plan, session);
    expect(quote.tx.summary.nextClub?.ballots).toEqual([{ voter: key(2), approve: false }]);
    api.getChangeAddress.mockResolvedValue("60" + key(6));
    await expect(signClubTx(quote, () => true, vi.fn())).rejects.toMatchObject({ code: -4 });
    expect(api.signTx).not.toHaveBeenCalled();
  });

  it("asks the wallet to sign only the reviewed body and rejects reviews past their deadline", async () => {
    const { api, live, protocol, session } = fixture(5, now);
    const quote = await prepareClubTx({ action: "buy", live }, protocol, plan, session);
    expect(api.signTx).not.toHaveBeenCalled();
    await expect(signClubTx(quote, () => true, vi.fn())).rejects.toMatchObject({ code: "SIGN_DECLINED" });
    expect(api.signTx.mock.calls[0]?.[0]).toBe(quote.tx.cbor);
    vi.spyOn(Date, "now").mockReturnValue(quote.tx.summary.validUntil);
    await expect(signClubTx(quote, () => true, vi.fn())).rejects.toThrow("EXPIRED");
    expect(api.signTx).toHaveBeenCalledTimes(1);
  });

  it("allows public settlement after the chain deadline and checks an uncertain hash without resubmitting", async () => {
    const { api, live, protocol, session, confirm } = fixture(5, offer.voteClose, [
      { voter: key(1), approve: true }, { voter: key(2), approve: true },
    ]);
    const quote = await prepareClubTx({ action: "settle", live }, protocol, plan, session);
    expect(quote.tx.summary.recipients.map(p => [p.address, p.lovelace])).toEqual([
      [address(3), 10n * ada], [address(4), 10n * ada], [address(1), 7_500_000n], [address(2), 22_500_000n],
    ]);
    const { txHash } = quote.tx;
    expect(await checkClubTx(quote, { phase: "submission-uncertain", txHash })).toMatchObject({ phase: "confirmed", txHash });
    expect(confirm).toHaveBeenCalledWith(txHash, quote.chain.provider);
    expect(api.signTx).not.toHaveBeenCalled();
  });
});
