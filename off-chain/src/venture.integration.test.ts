// Devnet harness adapted from cardano-init v0.6.1 (Apache-2.0, src/contract.integration.test.ts).
import {
  type BuiltTx, deserializeAddress, MeshWallet, output, TxBuilder, type UTxO, YaciProvider,
} from "@meshsdk/core";
import { describe, expect, it, vi } from "vitest";

import { bundledBlueprint } from "./blueprint.js";
import { LOVELACE_PER_ADA as ADA } from "./campaign.js";
import { loadReadOnlyEnv, resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { findReferenceScript } from "./protocol.js";
import { chainTime, launchSettings, settingsRefFor } from "./settings.js";
import { buildPublishScriptTx, submitSignedTx } from "./transactions.js";
import { getVenture, resolveVentureProtocol } from "./venture-protocol.js";
import { buildOpenVentureTx, buildVentureTx, type BuiltVentureTx } from "./venture-transactions.js";

// `just test` runs off-chain once before starting Yaci and again with INDEXER_URL.
// The second pass must fail if a required build omitted the Venture validator.
const env = loadReadOnlyEnv();
const selected = Boolean(process.env.INDEXER_URL?.trim());
const required = Boolean(process.env.CARDANO_INIT_REQUIRE_DEVNET?.trim());
const compiled = bundledBlueprint?.validators.some(v => /(^|\.)venture\.spend$/.test(v.title));

async function actor(provider: YaciProvider) {
  const words = MeshWallet.brew();
  if (!Array.isArray(words)) throw new Error("Expected a fresh devnet mnemonic.");
  const wallet = new MeshWallet({
    networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash.toLowerCase() };
}
type Actor = Awaited<ReturnType<typeof actor>>;

function expectPayout(outputs: UTxO[], index: number, recipient: Actor, lovelace: bigint) {
  const utxo = outputs.find(u => u.input.outputIndex === index);
  expect(utxo?.output).toMatchObject({
    address: recipient.address, amount: [{ unit: "lovelace", quantity: String(lovelace) }],
  });
}

describe.skipIf(!selected || (!compiled && !required))("Venture on a live Yaci devnet", () => {
  it("refunds dissenting and absent backers, pays the fee and lets a bystander settle a sale", async () => {
    if (!compiled) throw new Error("The required devnet run needs the compiled Venture validator.");
    if (!env.ok || env.env.provider.kind !== "yaci") throw new Error("Invalid devnet configuration.");
    const { url, adminUrl } = env.env.provider;
    const provider = new YaciProvider(url, adminUrl ?? "http://localhost:10000");
    const network = await resolveNetwork(env.env, provider);
    const [owner, feeTo, developer, ana, bruno, clara, diego, buyer, bystander] =
      await Promise.all(Array.from({ length: 9 }, () => actor(provider)));

    async function confirm(built: BuiltTx, address: string) {
      await built.sign({ partial: false });
      const hash = await submitSignedTx({ tx: built, submitter: provider });
      await waitForTx(provider, hash, address, 60_000);
    }

    // Only the Settings owner uses the faucet. A single transfer gives every
    // other signer a spendable output plus separate Plutus collateral.
    for (const ada of ["10", "5000", "5000"]) await provider.addressTopup(owner.address, ada);
    await vi.waitFor(async () => {
      expect(await provider.fetchAddressUTxOs(owner.address)).toHaveLength(3);
    }, { interval: 1_000, timeout: 60_000 });
    const launch = await launchSettings({
      provider, network, wallet: owner.wallet,
      rules: { open: true, minQuorum: 2, maxContributors: 7, fee: 200, feeTo: feeTo.address },
    });
    await confirm(launch.built, owner.address);
    const protocol = resolveVentureProtocol(settingsRefFor(launch.deployment, 0));
    const publication = await buildPublishScriptTx({ provider, network, protocol, payer: owner.wallet });
    await confirm(publication.built, protocol.address);
    const referenceScriptUtxo = await findReferenceScript(provider, protocol);
    expect(referenceScriptUtxo?.input).toEqual({ txHash: publication.txHash, outputIndex: 0 });
    const context = { provider, network, protocol, referenceScriptUtxo };
    const signers = [developer, ana, bruno, clara, diego, buyer, bystander];
    const funding = await new TxBuilder({ provider, network }).build(
      signers.flatMap(({ address }) => [10n, 500n].map(ada => output({ address, value: { lovelace: ada * ADA } }))),
      { payer: owner.wallet },
    );
    await confirm(funding, developer.address);

    async function balance(payer: Actor) {
      const utxos = await provider.fetchAddressUTxOs(payer.address);
      return utxos.flatMap(u => u.output.amount)
        .filter(asset => asset.unit === "lovelace")
        .reduce((sum, asset) => sum + BigInt(asset.quantity), 0n);
    }

    async function confirmPayment(tx: BuiltVentureTx, payer: Actor, debit = 0n) {
      const before = await balance(payer);
      await confirm(tx.built, tx.summary.closed ? developer.address : protocol.address);
      expect(await balance(payer)).toBe(before - debit - tx.built.fee);
    }

    async function confirmState(tx: BuiltVentureTx, payer: Actor, debit = 0n) {
      await confirmPayment(tx, payer, debit);
      const live = await getVenture(provider, protocol, tx.summary.ventureId);
      if (!live) throw new Error(`Missing confirmed Venture after ${tx.summary.action}.`);
      expect(live.utxo.input).toEqual({ txHash: tx.txHash, outputIndex: 0 });
      return live;
    }

    const now = await chainTime(provider);
    const terms = {
      title: "Report tool", brief: "Export a CSV", developer: developer.address,
      goal: 6, minimumYes: 4, quorum: 2, unitPrice: 25n * ADA, fee: 200, feeTo: feeTo.address,
      fundingDeadline: now + 60_000, deliveryDeadline: now + 75_000, voteClose: now + 195_000,
      offer: "One report", price: 100n * ADA + 1n, perSale: 40n * ADA + 1n, saleWindow: 120_000,
    };
    const opening = await buildOpenVentureTx({ ...context, terms, payer: developer.wallet });
    let live = await confirmState(opening, developer, 15n * ADA);
    expect(live.lovelace).toBe(15n * ADA);
    expect(live.venture.terms).toEqual(terms);
    for (const [backer, units] of [[ana, 1], [bruno, 1], [clara, 3], [diego, 1]] as const) {
      const contribution = await buildVentureTx({
        ...context, live, payer: backer.wallet, action: "back", refundTo: backer.address, units,
      });
      live = await confirmState(contribution, backer, BigInt(units) * 25n * ADA);
    }
    expect(live.lovelace).toBe(165n * ADA);
    const delivery = await buildVentureTx({
      ...context, live, payer: developer.wallet, action: "deliver", evidence: "Report v1",
    });
    live = await confirmState(delivery, developer);
    expect(live.venture.evidence).toBe("Report v1");

    // Ana changes her mind. Only her final ballot counts. Diego never votes.
    for (const [voter, approve] of [[ana, false], [bruno, false], [clara, true], [ana, true]] as const) {
      const vote = await buildVentureTx({
        ...context, live, payer: voter.wallet, action: "vote", voter: voter.keyHash, approve,
      });
      live = await confirmState(vote, voter);
    }
    expect(live.venture.ballots).toEqual([
      { voter: ana.keyHash, approve: true }, { voter: clara.keyHash, approve: true },
      { voter: bruno.keyHash, approve: false },
    ]);
    await waitUntil(provider, terms.voteClose + 1_000, 60_000);
    const resolution = await buildVentureTx({ ...context, live, payer: bystander.wallet, action: "resolve" });
    const selling = await confirmState(resolution, bystander);
    const salesClose = resolution.summary.validUntil + terms.saleWindow;
    expect(selling.venture).toEqual({ ...live.venture, salesClose });
    expect(selling.lovelace).toBe(15n * ADA);
    const payments = await provider.fetchUTxOs(resolution.txHash);
    expectPayout(payments, 1, developer, 98n * ADA);
    expectPayout(payments, 2, feeTo, 2n * ADA);
    expectPayout(payments, 3, bruno, 25n * ADA);
    expectPayout(payments, 4, diego, 25n * ADA);

    const purchase = await buildVentureTx({
      ...context, live: selling, payer: buyer.wallet, action: "buy", buyer: buyer.keyHash,
    });
    const sold = await confirmState(purchase, buyer, 100n * ADA + 1n);
    expect(sold.venture).toEqual({ ...selling.venture, sales: 1 });
    expect(sold.lovelace).toBe(55n * ADA + 1n);
    expectPayout(await provider.fetchUTxOs(purchase.txHash), 1, developer, 60n * ADA);

    // Sales run for two minutes from the resolution's upper validity slot,
    // which itself is three minutes past the devnet tip.
    await waitUntil(provider, salesClose + 1_000, 60_000);
    const settlement = await buildVentureTx({ ...context, live: sold, payer: bystander.wallet, action: "settle" });
    await confirmPayment(settlement, bystander);
    const payouts = await provider.fetchUTxOs(settlement.txHash);
    expectPayout(payouts, 0, developer, 15n * ADA);
    expectPayout(payouts, 1, ana, 10n * ADA);
    expectPayout(payouts, 2, clara, 30n * ADA + 1n);
    expect(settlement.built.prototype.body.mint).toEqual({ [protocol.policyId]: { [sold.id]: "-1" } });
    expect(payouts.some(u => u.output.amount.some(a => a.unit === sold.unit))).toBe(false);
    expect(await getVenture(provider, protocol, sold.id)).toBeNull();
  }, 630_000);
});
