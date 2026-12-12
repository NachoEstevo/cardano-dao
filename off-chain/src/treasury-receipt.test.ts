import {
  core, DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST, type IFetcher, mConStr0, mConStr1, pubKeyAddress, serializeAddressObj,
  TxBuilder,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";
import { hasBundledBlueprint } from "./blueprint.js";
import { getDeployment } from "./deployments.js";
import { defaultRules, protocolSettingsData, settingsRefFor } from "./settings.js";
import { type Read, type StateRecord } from "./state-receipt.js";
import { treasuryDatum } from "./treasury.js";
import { parseLiveTreasury, resolveTreasuryProtocol } from "./treasury-protocol.js";
import { StateAlreadySettled } from "./state-receipt.js";
import { readActiveTreasuryHistory, readTreasuryReceipt } from "./treasury-receipt.js";
import {
  buildOpenTreasuryTx, buildTreasuryTx, type BuiltTreasuryTx, type TreasuryAction,
} from "./treasury-transactions.js";

const ada = 1_000_000n;
const now = 1_800_000_000_000;
const decode = (tx: { cbor: string }) => core.Transaction.fromCbor(core.TxCBOR(tx.cbor));
const output = (tx: { cbor: string }) => core.getTransactionOutputs(core.TxCBOR(tx.cbor))[0];
type Body = ReturnType<core.TransactionBody["toCore"]>;

function actor(seed: number) {
  const key = core.Ed25519PrivateKey.fromNormalBytes(new Uint8Array(32).fill(seed));
  const hash = key.toPublic().hash().hex();
  return { key, hash, address: serializeAddressObj(pubKeyAddress(hash), 0) };
}

function signed(tx: core.Transaction, signer: ReturnType<typeof actor>): StateRecord {
  const hash = tx.body().hash();
  const witnesses = tx.witnessSet();
  const key = signer.key;
  const signature = new core.VkeyWitness(key.toPublic().hex(), key.sign(core.HexBlob(hash)).hex());
  witnesses.setVkeys(core.CborSet.fromCore([signature.toCore()], core.VkeyWitness.fromCore));
  return {
    tx_hash: hash, block_hash: "dd".repeat(32),
    cbor: new core.Transaction(tx.body(), witnesses).toCbor(),
  };
}

// Real Mesh transactions with synthetic funding, keys and indexer records.
async function fixture() {
  await core.Crypto.ready();
  const [a, b, buyer, reviewer] = [1, 2, 3, 4].map(actor);
  const settings = settingsRefFor(getDeployment("preprod")!.settings, 0);
  const protocol = resolveTreasuryProtocol(settings);
  const settingsTx = signed(new core.Transaction(core.TransactionBody.fromCore({
    inputs: [{ txId: core.Cardano.TransactionId("aa".repeat(32)), index: 0 }], fee: 200_000n,
    outputs: [{
      address: core.Cardano.PaymentAddress(settings.address),
      value: { coins: 3n * ada, assets: new Map([[core.AssetId(settings.policyId + settings.tokenName), 1n]]) },
      datum: core.toPlutusData(mConStr0([
        protocolSettingsData(defaultRules(reviewer.address)), mConStr1([]), mConStr1([]),
      ])).toCore(),
    }],
  }), new core.TransactionWitnessSet()), reviewer);
  const terms = {
    name: "Integration DAO", purpose: "Maintain the integration", offer: "Installation",
    members: [{ refundTo: a.address, units: 25 }, { refundTo: b.address, units: 75 }],
    unitPrice: ada, price: 20n * ada, maxInvoice: 15n * ada, spendLimit: 25n * ada,
    fundingDeadline: now + 300_000, voteWindow: 120_000, closesAt: now + 3_600_000,
  };
  let nonce = 0;
  const context = (payer: typeof a, time: number) => ({
    network: "preprod" as const, protocol, now: time, provider: {} as IFetcher,
    referenceScriptUtxo: null,
    builder: new TxBuilder({
      network: "preprod", params: DEFAULT_PROTOCOL_PARAMETERS,
      costModels: [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST],
    }),
    payer: {
      changeAddress: payer.address,
      utxos: [500n, 10n].map((balance, outputIndex) => ({
        input: { txHash: (++nonce).toString(16).padStart(64, "0"), outputIndex },
        output: { address: payer.address, amount: [{ unit: "lovelace", quantity: String(balance * ada) }] },
      })),
    },
  });
  const live = (tx: BuiltTreasuryTx) => parseLiveTreasury(output(tx), protocol)!;
  const opening = await buildOpenTreasuryTx({ ...context(a, now), terms, settingsUtxo: output(settingsTx) });
  const opened = signed(decode(opening), a);
  const id = opening.summary.treasuryId;
  const refund = signed(decode(await buildTreasuryTx({
    ...context(buyer, terms.fundingDeadline), live: live(opening), action: "settle",
  })), buyer);
  const records = [settingsTx, opened];
  let previous = opening;
  async function step(signer: typeof a, time: number, action: TreasuryAction) {
    previous = await buildTreasuryTx({ ...context(signer, time), live: live(previous), ...action });
    const record = signed(decode(previous), signer);
    records.push(record);
    return record;
  }
  const review = {
    proposer: a.hash, recipient: reviewer.address, title: "Review", evidence: "Report 1", amount: 10n * ada,
  };
  const join = await step(b, now + 1_000, { action: "join", member: b.hash });
  const propose = await step(a, now + 2_000, { action: "propose", invoice: review });
  const sale = await step(buyer, now + 3_000, { action: "buy" });
  await step(a, now + 4_000, { action: "vote", voter: a.hash, approve: false });
  await step(b, now + 5_000, { action: "vote", voter: b.hash, approve: true });
  const change = await step(a, now + 6_000, { action: "vote", voter: a.hash, approve: true });
  const active = live(previous);
  const pay = await step(buyer, now + 300_000, { action: "resolve" });
  const other = { ...review, proposer: b.hash, amount: 15n * ada, evidence: "Report 2" };
  await step(b, now + 301_000, { action: "propose", invoice: other });
  await step(b, now + 302_000, { action: "vote", voter: b.hash, approve: true });
  const reject = await step(buyer, terms.closesAt, { action: "resolve" });
  const close = await step(buyer, terms.closesAt, { action: "settle" });
  function reader(records: StateRecord[], close?: StateRecord, first = opened): Read {
    return async <T>(path: string, body?: Record<string, unknown>) => {
      if (path === "/tx_cbor") {
        const hashes = body!._tx_hashes as string[];
        return records.filter(r => hashes.includes(r.tx_hash)) as T[];
      }
      if (path !== `/asset_history?_asset_policy=${protocol.policyId}&_asset_name=${id}`) {
        throw new Error("Unexpected receipt query.");
      }
      const minting_txs = [{ tx_hash: first.tx_hash, quantity: "1" }];
      if (close) minting_txs.push({ tx_hash: close.tx_hash, quantity: "-1" });
      return [{ policy_id: protocol.policyId, asset_name: id, minting_txs }] as T[];
    };
  }
  // Sign, hash and relink every descendant. Otherwise a broken chain would
  // mask failures in the rule being tested, such as an incorrect payment.
  function amend(target: StateRecord, change: (body: Body) => void) {
    const hashes = new Map<string, core.Cardano.TransactionId>();
    const rows = records.map(row => {
      if (!hashes.size && row !== target) return row;
      const tx = decode(row);
      const body = tx.body().toCore();
      for (const input of [...body.inputs, ...(body.referenceInputs ?? [])]) {
        input.txId = hashes.get(input.txId) ?? input.txId;
      }
      if (row === target) change(body);
      const witnesses = tx.witnessSet();
      const key = witnesses.vkeys()!.values()[0].vkey();
      const signer = [a, b, buyer, reviewer].find(s => s.key.toPublic().hex() === key)!;
      const next = signed(new core.Transaction(core.TransactionBody.fromCore(body), witnesses), signer);
      hashes.set(row.tx_hash, core.Cardano.TransactionId(next.tx_hash));
      return next;
    });
    return readTreasuryReceipt(protocol, id, reader(rows, rows.at(-1), rows[1]));
  }
  return {
    protocol, id, a, b, buyer, reviewer, reader, amend, settingsTx, opened, refund, records,
    join, propose, sale, change, active, pay, reject, close, review, other,
  };
}

describe.skipIf(!hasBundledBlueprint())("signed Preprod treasury receipt", () => {
  let round: Awaited<ReturnType<typeof fixture>>;
  beforeAll(async () => { round = await fixture(); }, 30_000);

  it("separates the returned reserve from the only deposit when funding fails", async () => {
    const { protocol, id, reader, a, settingsTx, opened, refund } = round;
    const receipt = await readTreasuryReceipt(protocol, id, reader([settingsTx, opened, refund], refund));
    expect(receipt).toMatchObject({
      id, opened: opened.tx_hash, settled: refund.tx_hash, treasury: { joined: [a.hash] },
      events: [
        { action: "open", member: a.hash, amount: 25n * ada, balance: 40n * ada },
        { action: "settle", amount: 40n * ada, balance: 0n },
      ],
      payouts: [
        { role: "reserve", address: a.address, lovelace: 15n * ada },
        { role: "member", address: a.address, lovelace: 25n * ada },
      ],
    });
  });

  it("replays a sale during voting, a changed ballot, one payment and one refusal", async () => {
    const { protocol, id, reader, records, close, opened, a, b, review, other, pay, reject } = round;
    const receipt = await readTreasuryReceipt(protocol, id, reader([...records].reverse(), close));
    expect(receipt).toMatchObject({
      id, opened: opened.tx_hash, settled: close.tx_hash,
      treasury: { sales: 1, spent: 10n * ada, pending: null, joined: [b.hash, a.hash], proposers: [b.hash, a.hash] },
      events: [
        { action: "open", member: a.hash, amount: 25n * ada, balance: 40n * ada },
        { action: "join", member: b.hash, amount: 75n * ada, balance: 115n * ada },
        { action: "propose", invoice: { ...review, ballots: [] } },
        { action: "buy", amount: 20n * ada, balance: 135n * ada },
        { action: "vote", voter: a.hash, approve: false },
        { action: "vote", voter: b.hash, approve: true },
        { action: "vote", voter: a.hash, approve: true },
        {
          action: "resolve", txHash: pay.tx_hash, amount: 10n * ada, balance: 125n * ada,
          invoice: { ...review, ballots: [{ voter: a.hash, approve: true }, { voter: b.hash, approve: true }] },
          decision: { approved: true, yesKeys: 2, yesUnits: 100, totalUnits: 100 },
        },
        { action: "propose", invoice: other },
        { action: "vote", voter: b.hash, approve: true },
        {
          action: "resolve", txHash: reject.tx_hash, amount: 0n, balance: 125n * ada,
          invoice: { ...other, ballots: [{ voter: b.hash, approve: true }] },
          decision: { approved: false, yesKeys: 1, yesUnits: 75, totalUnits: 100 },
        },
        { action: "settle", amount: 125n * ada, balance: 0n },
      ],
      payouts: [
        { role: "reserve", address: a.address, lovelace: 15n * ada },
        { role: "member", address: a.address, lovelace: 27_500_000n },
        { role: "member", address: b.address, lovelace: 82_500_000n },
      ],
    });
    expect(receipt!.events.map(e => [e.txHash, e.fee])).toEqual(
      records.slice(1).map(row => [row.tx_hash, decode(row).body().fee()]),
    );
  });

  it("stops a live history at the selected output and refuses a different snapshot or later burn", async () => {
    const { protocol, id, reader, records, active, close, change } = round;
    const live = reader(records);
    await expect(readTreasuryReceipt(protocol, id, live)).resolves.toBeNull();
    const history = await readActiveTreasuryHistory(protocol, active, live);
    expect(history.treasury).toEqual(active.treasury);
    expect(history.events.at(-1)).toMatchObject({ txHash: change.tx_hash, action: "vote", balance: 135n * ada });
    await expect(readActiveTreasuryHistory(protocol, {
      ...active, treasury: { ...active.treasury, sales: 2 },
    }, live)).rejects.toThrow();
    await expect(readActiveTreasuryHistory(protocol, active, reader(records, close))).rejects.toThrow(StateAlreadySettled);
  });

  it("refuses a missing or ambiguous purchase on the path to settlement", async () => {
    const { protocol, id, reader, records, sale, close } = round;
    for (const rows of [records.filter(r => r !== sale), [...records, sale]]) {
      await expect(readTreasuryReceipt(protocol, id, reader(rows, close))).rejects.toThrow(/missing or ambiguous/i);
    }
  });

  it("requires the exact historical Settings output with open enabled", async () => {
    await expect(round.amend(round.opened, body => { body.referenceInputs![0].index++; })).rejects.toThrow(/Settings/);
    await expect(round.amend(round.settingsTx, body => {
      const rules = defaultRules(round.reviewer.address);
      body.outputs[0].datum = core.toPlutusData(mConStr0([
        protocolSettingsData({ ...rules, open: false }),
        mConStr0([protocolSettingsData(rules)]), mConStr0([now]),
      ])).toCore();
    })).rejects.toThrow(/Settings did not allow/);
  });

  it.each(["opened", "join", "propose", "change"] as const)(
    "requires a member authorization in the signed %s body even when the payer signs", async step => {
      await expect(round.amend(round[step], body => { body.requiredExtraSignatures = []; }))
        .rejects.toThrow(/signer|signature/);
    },
  );

  it("rejects a substituted ballot witness on an unmodified body", async () => {
    const { protocol, id, records, change, close, reader, b } = round;
    const rows = records.map(row => row === change ? signed(decode(row), b) : row);
    await expect(readTreasuryReceipt(protocol, id, reader(rows, close))).rejects.toThrow(/signature/);
  });

  it("rejects a missing script data commitment", async () => {
    await expect(round.amend(round.sale, body => { delete body.scriptIntegrityHash; })).rejects.toThrow(/commitment/);
  });

  it("rejects an impossible order of otherwise valid transaction intervals", async () => {
    const invalidBefore = decode(round.pay).body().toCore().validityInterval!.invalidBefore!;
    const invalidHereafter = core.Cardano.Slot(Number(invalidBefore) + 1);
    await expect(round.amend(round.sale, body => {
      body.validityInterval = { invalidBefore, invalidHereafter };
    })).rejects.toThrow(/interval/);
  });

  it("refuses a shortened join deposit and a second mint on purchase", async () => {
    await expect(round.amend(round.join, body => { body.outputs[0].value.coins--; })).rejects.toThrow(/state/);
    await expect(round.amend(round.sale, body => { body.mint = decode(round.opened).body().toCore().mint; }))
      .rejects.toThrow(/mint/);
  });

  it("compares the proposal evidence and every replacement ballot with the preceding state", async () => {
    for (const row of [round.propose, round.change]) {
      const t = parseLiveTreasury(output(row), round.protocol)!.treasury;
      if (row === round.propose) t.pending!.evidence = "A different report";
      else t.pending!.ballots.pop();
      await expect(round.amend(row, body => { body.outputs[0].datum = core.toPlutusData(treasuryDatum(t)).toCore(); }))
        .rejects.toThrow(/signed action/);
    }
  });

  it("checks both the voting deadline and the earliest resolution time", async () => {
    await expect(round.amend(round.change, body => {
      body.validityInterval!.invalidHereafter = decode(round.pay).body().toCore().validityInterval!.invalidHereafter;
    })).rejects.toThrow(/vote before/i);
    await expect(round.amend(round.pay, body => {
      body.validityInterval!.invalidBefore = decode(round.change).body().toCore().validityInterval!.invalidBefore;
    })).rejects.toThrow(/vote has closed/i);
  });

  it("requires the exact ADA-only invoice payment at output one", async () => {
    await expect(round.amend(round.pay, body => { body.outputs[1].value.coins--; })).rejects.toThrow(/payout/);
    await expect(round.amend(round.pay, body => { body.outputs[1].datum = 1n; })).rejects.toThrow(/payout/);
  });

  it("refuses settlement before expiry, with an incorrect burn, or with altered payout order", async () => {
    await expect(round.amend(round.close, body => {
      body.validityInterval!.invalidBefore = decode(round.pay).body().toCore().validityInterval!.invalidBefore;
    })).rejects.toThrow(/settle after/i);
    await expect(round.amend(round.close, body => { body.mint = undefined; })).rejects.toThrow(/burn/);
    await expect(round.amend(round.close, body => {
      [body.outputs[1], body.outputs[2]] = [body.outputs[2], body.outputs[1]];
    })).rejects.toThrow(/payout/);
  });
});
