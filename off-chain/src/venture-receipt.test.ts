import {
  core, DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST, type IFetcher, mConStr0, mConStr1, pubKeyAddress, serializeAddressObj, TxBuilder,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";
import { hasBundledBlueprint } from "./blueprint.js";
import { getDeployment } from "./deployments.js";
import { defaultRules, protocolSettingsData, settingsRefFor } from "./settings.js";
import { type Read, StateAlreadySettled, type StateRecord } from "./state-receipt.js";
import { buildPublishScriptTx } from "./transactions.js";
import { ventureDatum } from "./venture.js";
import { parseLiveVenture, resolveVentureProtocol } from "./venture-protocol.js";
import { readActiveVentureHistory, readVentureReceipt } from "./venture-receipt.js";
import { buildOpenVentureTx, buildVentureTx, type VentureAction } from "./venture-transactions.js";

const ada = 1_000_000n;
const now = 1_800_000_000_000;
const decode = (tx: { cbor: string }) => core.Transaction.fromCbor(core.TxCBOR(tx.cbor));
const output = (tx: { cbor: string }) => core.getTransactionOutputs(core.TxCBOR(tx.cbor))[0];
type Body = ReturnType<core.TransactionBody["toCore"]>;

function actor(seed: number) {
  const key = core.Ed25519PrivateKey.fromNormalBytes(new Uint8Array(32).fill(seed));
  const hash = key.toPublic().hash().hex();
  return { key, hash, address: serializeAddressObj(pubKeyAddress(hash, "ff".repeat(28)), 0) };
}

function signed(tx: core.Transaction, ...signers: ReturnType<typeof actor>[]): StateRecord {
  const hash = tx.body().hash();
  const witnesses = tx.witnessSet();
  const keys = signers.map(({ key }) =>
    new core.VkeyWitness(key.toPublic().hex(), key.sign(core.HexBlob(hash)).hex()).toCore());
  witnesses.setVkeys(core.CborSet.fromCore(keys, core.VkeyWitness.fromCore));
  return {
    tx_hash: hash, block_hash: "dd".repeat(32),
    cbor: new core.Transaction(tx.body(), witnesses).toCbor(),
  };
}

// Real Mesh transactions, signed locally with synthetic funding and indexer records.
async function fixture() {
  await core.Crypto.ready();
  const actors = [1, 2, 3, 4, 5, 6, 7, 8].map(actor);
  const [developer, a, b, c, d, buyer, operator, stranger] = actors;
  const settings = settingsRefFor(getDeployment("preprod")!.settings, 0);
  const protocol = resolveVentureProtocol(settings);
  const rules = defaultRules(operator.address);
  const settingsTx = signed(new core.Transaction(core.TransactionBody.fromCore({
    inputs: [{ txId: core.Cardano.TransactionId("aa".repeat(32)), index: 0 }], fee: 200_000n,
    outputs: [{
      address: core.Cardano.PaymentAddress(settings.address),
      value: { coins: 3n * ada, assets: new Map([[core.AssetId(settings.policyId + settings.tokenName), 1n]]) },
      datum: core.toPlutusData(mConStr0([protocolSettingsData(rules), mConStr1([]), mConStr1([])])).toCore(),
    }],
  }), new core.TransactionWitnessSet()), operator);
  const terms = {
    title: "Report tool", brief: "Export CSV", developer: developer.address, goal: 6,
    unitPrice: 25n * ada, minimumYes: 4, quorum: 2, fee: rules.fee, feeTo: rules.feeTo,
    fundingDeadline: now + 300_000, deliveryDeadline: now + 600_000, voteClose: now + 900_000,
    offer: "One report", price: 100n * ada + 1n, perSale: 40n * ada + 1n, saleWindow: 120_000,
  };
  let nonce = 0;
  const context = (payer: typeof a, time: number) => ({
    network: "preprod" as const, protocol, now: time, provider: {} as IFetcher,
    builder: new TxBuilder({
      network: "preprod", params: DEFAULT_PROTOCOL_PARAMETERS,
      costModels: [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST],
    }),
    payer: {
      changeAddress: payer.address,
      utxos: [500n, 10n].map((amount, outputIndex) => ({
        input: { txHash: (++nonce).toString(16).padStart(64, "0"), outputIndex },
        output: { address: payer.address, amount: [{ unit: "lovelace", quantity: String(amount * ada) }] },
      })),
    },
  });
  const publication = signed(decode(await buildPublishScriptTx(context(operator, now))), operator);
  const referenceScriptUtxo = output(publication);
  const opening = await buildOpenVentureTx({
    ...context(developer, now), referenceScriptUtxo, terms, settingsUtxo: output(settingsTx),
  });
  const opened = signed(decode(opening), developer);
  const id = opening.summary.ventureId;
  const records = [settingsTx, opened];
  const live = () => parseLiveVenture(output(records.at(-1)!), protocol)!;
  async function spend(signer: typeof a, time: number, action: VentureAction) {
    const tx = await buildVentureTx({ ...context(signer, time), referenceScriptUtxo, live: live(), ...action });
    return signed(decode(tx), signer);
  }
  async function step(signer: typeof a, time: number, action: VentureAction) {
    const record = await spend(signer, time, action);
    records.push(record);
    return record;
  }
  const branch = async (time: number, action: "resolve" | "settle") =>
    [...records, await spend(stranger, time, { action })];
  const back = (who: typeof a, units: number) =>
    step(who, now + 1_000, { action: "back", refundTo: who.address, units });
  const vote = (who: typeof a, approve: boolean) =>
    step(who, now + 3_000, { action: "vote", voter: who.hash, approve });
  const first = await back(a, 1);
  const shortfall = await branch(terms.fundingDeadline, "resolve");
  await back(b, 1);
  await back(c, 3);
  await back(d, 1);
  const undelivered = await branch(terms.deliveryDeadline, "resolve");
  const deliver = await step(developer, now + 2_000, { action: "deliver", evidence: "Report v1" });
  await vote(a, false);
  await vote(b, false);
  await vote(c, true);
  const rejected = await branch(terms.voteClose, "resolve");
  const change = await vote(a, true);
  const resolve = await step(stranger, terms.voteClose, { action: "resolve" });
  const empty = await branch(live().venture.salesClose!, "settle");
  const sale = await step(buyer, terms.voteClose + 1_000, { action: "buy", buyer: buyer.hash });
  const active = live();
  const close = await step(stranger, active.venture.salesClose!, { action: "settle" });

  function reader(rows: StateRecord[], burn?: StateRecord, mint = opened): Read {
    return async <T>(path: string, body?: Record<string, unknown>) => {
      if (path === "/tx_cbor") {
        const hashes = body!._tx_hashes as string[];
        return [publication, ...rows].filter(r => hashes.includes(r.tx_hash)) as T[];
      }
      if (path !== `/asset_history?_asset_policy=${protocol.policyId}&_asset_name=${id}`) {
        throw new Error("Unexpected receipt query.");
      }
      const minting_txs = [{ tx_hash: mint.tx_hash, quantity: "1" }];
      if (burn) minting_txs.push({ tx_hash: burn.tx_hash, quantity: "-1" });
      return [{ policy_id: protocol.policyId, asset_name: id, minting_txs }] as T[];
    };
  }
  const receipt = (rows: StateRecord[]) => readVentureReceipt(protocol, id, reader(rows, rows.at(-1), rows[1]));
  // Re-sign and relink descendants so an unrelated broken hash never masks a bad payment or datum.
  function amend(target: StateRecord, change: (body: Body) => void, rows = records, extra: typeof actors = []) {
    const hashes = new Map<string, core.Cardano.TransactionId>();
    return receipt(rows.map(row => {
      if (!hashes.size && row !== target) return row;
      const tx = decode(row);
      const body = tx.body().toCore();
      for (const input of [...body.inputs, ...(body.referenceInputs ?? [])]) {
        input.txId = hashes.get(input.txId) ?? input.txId;
      }
      if (row === target) change(body);
      const witness = tx.witnessSet().vkeys()!.values()[0].vkey();
      const signer = actors.find(s => s.key.toPublic().hex() === witness)!;
      const updated = new core.Transaction(core.TransactionBody.fromCore(body), tx.witnessSet());
      const next = signed(updated, signer, ...(row === target ? extra : []));
      hashes.set(row.tx_hash, core.Cardano.TransactionId(next.tx_hash));
      return next;
    }));
  }
  return {
    protocol, id, developer, a, b, c, d, buyer, operator, stranger, reader, records, settingsTx, rules,
    opened, first, deliver, change, resolve, sale, active, close, shortfall, undelivered, rejected, empty,
    receipt, amend,
  };
}

describe.skipIf(!hasBundledBlueprint())("signed Preprod project receipts", () => {
  let round: Awaited<ReturnType<typeof fixture>>;
  beforeAll(async () => { round = await fixture(); }, 30_000);

  it("replays a changed vote, both refunds, the fee, a signed sale and the last share's remainder", async () => {
    const { protocol, id, reader, records, opened, close, a, b, c, d, developer, operator, buyer } = round;
    const result = await readVentureReceipt(protocol, id, reader([...records].reverse(), close));
    const payouts = [
      { role: "reserve", address: developer.address, lovelace: 15n * ada },
      { role: "share", address: a.address, lovelace: 10n * ada },
      { role: "share", address: c.address, lovelace: 30n * ada + 1n },
    ];
    expect(result).toMatchObject({
      id, opened: opened.tx_hash, settled: close.tx_hash, payouts,
      venture: { evidence: "Report v1", sales: 1, ballots: [
        { voter: a.hash, approve: true }, { voter: c.hash, approve: true }, { voter: b.hash, approve: false },
      ] },
      events: [
        { action: "open", developer: developer.hash, balance: 15n * ada },
        { action: "back", backer: a.hash, units: 1, amount: 25n * ada, balance: 40n * ada },
        { action: "back", backer: b.hash, units: 1, amount: 25n * ada, balance: 65n * ada },
        { action: "back", backer: c.hash, units: 3, amount: 75n * ada, balance: 140n * ada },
        { action: "back", backer: d.hash, units: 1, amount: 25n * ada, balance: 165n * ada },
        { action: "deliver", evidence: "Report v1", balance: 165n * ada },
        { action: "vote", voter: a.hash, approve: false },
        { action: "vote", voter: b.hash, approve: false },
        { action: "vote", voter: c.hash, approve: true },
        { action: "vote", voter: a.hash, approve: true },
        { action: "resolve", balance: 15n * ada, decision: { approved: true, yesUnits: 4, yesKeys: 2 }, payouts: [
          { role: "developer", address: developer.address, lovelace: 98n * ada },
          { role: "fee", address: operator.address, lovelace: 2n * ada },
          { role: "refund", address: b.address, lovelace: 25n * ada },
          { role: "refund", address: d.address, lovelace: 25n * ada },
        ] },
        { action: "buy", buyer: buyer.hash, amount: 100n * ada + 1n, balance: 55n * ada + 1n, payouts: [
          { role: "developer", address: developer.address, lovelace: 60n * ada },
        ] },
        { action: "settle", balance: 0n, payouts },
      ],
    });
    expect(result!.events.map(e => [e.txHash, e.fee])).toEqual(
      records.slice(1).map(row => [row.tx_hash, decode(row).body().fee()]),
    );
  });

  it("verifies the sale at its live outpoint, and refuses a changed snapshot or a later burn", async () => {
    const { protocol, id, active, records, reader, buyer, sale, close } = round;
    const read = reader(records);
    await expect(readVentureReceipt(protocol, id, read)).resolves.toBeNull();
    const history = await readActiveVentureHistory(protocol, active, read);
    expect(history.venture).toEqual(active.venture);
    expect(history.events.at(-1)).toMatchObject({ txHash: sale.tx_hash, action: "buy", buyer: buyer.hash });
    await expect(readActiveVentureHistory(protocol, {
      ...active, venture: { ...active.venture, evidence: "A different release" },
    }, read)).rejects.toThrow();
    await expect(readActiveVentureHistory(protocol, active, reader(records, close))).rejects.toThrow(StateAlreadySettled);
  });

  it.each(["shortfall", "undelivered", "rejected"] as const)(
    "burns on %s and verifies the reserve followed by every full deposit", async reason => {
      const { receipt, developer, a, b, c, d } = round;
      const result = await receipt(round[reason]);
      const all = [
        { role: "reserve", address: developer.address, lovelace: 15n * ada },
        { role: "refund", address: a.address, lovelace: 25n * ada },
        { role: "refund", address: b.address, lovelace: 25n * ada },
        { role: "refund", address: c.address, lovelace: 75n * ada },
        { role: "refund", address: d.address, lovelace: 25n * ada },
      ];
      expect(result!.payouts).toEqual(reason === "shortfall" ? all.slice(0, 2) : all);
      expect(result!.events.at(-1)).toMatchObject({
        action: "resolve", decision: { approved: false, yesUnits: reason === "rejected" ? 3 : 0 },
        payouts: result!.payouts, balance: 0n,
      });
    },
  );

  it("returns just the reserve at settlement without sales", async () => {
    const result = await round.receipt(round.empty);
    expect(result!.events.at(-1)).toMatchObject({ action: "settle", balance: 0n });
    expect(result!.payouts).toEqual([{ role: "reserve", address: round.developer.address, lovelace: 15n * ada }]);
  });

  it("requires the exact historical Settings fee even when new projects are enabled", async () => {
    const { amend, settingsTx, rules } = round;
    await expect(amend(settingsTx, body => {
      body.outputs[0].datum = core.toPlutusData(mConStr0([
        protocolSettingsData({ ...rules, fee: rules.fee - 1 }), mConStr1([]), mConStr1([]),
      ])).toCore();
    })).rejects.toThrow(/Settings/);
  });

  it.each(["opened", "first", "deliver", "change", "sale"] as const)(
    "requires the assigned key in the signed %s body even with a valid payer witness", async target => {
      await expect(round.amend(round[target], body => { body.requiredExtraSignatures = []; }))
        .rejects.toThrow(/signature|signer/);
    },
  );

  it("distinguishes a second fee witness from a second required buyer", async () => {
    const { sale, buyer, stranger, records, receipt, amend } = round;
    const rows = records.map(r => r === sale ? signed(decode(r), stranger, buyer) : r);
    const result = await receipt(rows);
    expect(result!.events.at(-2)).toMatchObject({ action: "buy", buyer: buyer.hash });
    await expect(amend(sale, body => {
      body.requiredExtraSignatures = [buyer.hash, stranger.hash];
    }, records, [stranger])).rejects.toThrow(/ambiguous buyer/i);
  });

  it("rejects a sale with a different signer on an unchanged body", async () => {
    const { sale, stranger, records, receipt } = round;
    const rows = records.map(r => r === sale ? signed(decode(r), stranger) : r);
    await expect(receipt(rows)).rejects.toThrow(/signature/);
  });

  it.each(["deliver", "resolve", "sale"] as const)(
    "checks the exact evidence and frozen votes on %s even when the payout is unchanged", async target => {
      const row = round[target];
      const { venture } = parseLiveVenture(output(row), round.protocol)!;
      if (target === "resolve") venture.ballots.pop(); // Losing a no ballot would not change the yes tally.
      else venture.evidence = "Report v2";
      await expect(round.amend(row, body => {
        body.outputs[0].datum = core.toPlutusData(ventureDatum(venture)).toCore();
      })).rejects.toThrow(/signed action/);
    },
  );

  it("preserves the whole sales window from resolution expiry", async () => {
    const { amend, resolve, protocol } = round;
    const { venture } = parseLiveVenture(output(resolve), protocol)!;
    await expect(amend(resolve, body => {
      body.outputs[0].datum = core.toPlutusData(ventureDatum({
        ...venture, salesClose: venture.salesClose! - 1,
      })).toCore();
    })).rejects.toThrow(/signed action/);
  });

  it.each([
    ["resolve", 1], ["resolve", 2], ["resolve", 3], ["resolve", 4], ["sale", 1],
    ["close", 0], ["close", 1], ["close", 2],
  ] as const)("requires the full payout at %s output %i", async (target, index) => {
    await expect(round.amend(round[target], body => { body.outputs[index].value.coins--; }))
      .rejects.toThrow(/payout/);
  });

  it("checks the stake credential of the last backer's refund when resolution burns", async () => {
    const { amend, rejected, d } = round;
    await expect(amend(rejected.at(-1)!, body => {
      body.outputs[4].address = core.Cardano.PaymentAddress(serializeAddressObj(pubKeyAddress(d.hash), 0));
    }, rejected)).rejects.toThrow(/payout/);
  });

  it("rejects a shortened sale pool and an extra mint during a sale", async () => {
    const { amend, sale, opened } = round;
    await expect(amend(sale, body => { body.outputs[0].value.coins--; })).rejects.toThrow(/state/);
    await expect(amend(sale, body => { body.mint = decode(opened).body().toCore().mint; })).rejects.toThrow(/mint/);
  });

  it.each(["rejected", "records"] as const)("checks the burn on the %s path", async name => {
    const rows = round[name];
    await expect(round.amend(rows.at(-1)!, body => { delete body.mint; }, rows)).rejects.toThrow(/burn/);
  });

  it("requires finite validity on votes and rejects early settlement", async () => {
    const { change, close, amend } = round;
    await expect(amend(change, body => { delete body.validityInterval!.invalidBefore; }))
      .rejects.toThrow(/interval/);
    await expect(amend(close, body => {
      const interval = body.validityInterval!;
      interval.invalidBefore = core.Cardano.Slot(Number(interval.invalidBefore) - 1);
    })).rejects.toThrow(/settle after/i);
  });
});
