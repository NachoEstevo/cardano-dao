// Devnet test harness pattern adapted from cardano-init v0.6.1 (Apache-2.0, src/contract.integration.test.ts).
import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  deserializeAddress,
  guard,
  MeshWallet,
  mint,
  type NetworkInput,
  output,
  slotAt,
  spend,
  TxBuilder,
  type UTxO,
  validity,
  YaciProvider,
} from "@meshsdk/core";
import { describe, expect, it, vi } from "vitest";

import { bundledBlueprint, LANGUAGE_VERSION } from "./blueprint.js";
import {
  campaignDatum,
  LOVELACE_PER_ADA,
  type Rules,
  type Terms,
} from "./campaign.js";
import { getClub, resolveClubProtocol } from "./club-protocol.js";
import { buildClubTx, buildOpenClubTx } from "./club-transactions.js";
import {
  CosignReviewError, inspectLiveCosignTx, inspectLiveLaunchTx, submitReviewedCosign, submitReviewedLaunch,
} from "./cosign-chain.js";
import { sameAddress } from "./datum.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import {
  findReferenceScript,
  getCampaign,
  hasCampaignValidator,
  listCampaigns,
  type LiveCampaign,
  resolveCampaignProtocol,
} from "./protocol.js";
import { chainTime, launchSettings, ProtocolSettings } from "./settings.js";
import {
  buildContributeTx,
  buildCreateCampaignTx,
  buildPayTx,
  buildPublishScriptTx,
  buildRefundTx,
  closeMintRedeemer,
  minimumCampaignReserve,
  missingApprovers,
  payRedeemer,
  refundRedeemer,
  submitSignedTx,
} from "./transactions.js";
import { getTreasury, type LiveTreasury, resolveTreasuryProtocol } from "./treasury-protocol.js";
import { buildOpenTreasuryTx, buildTreasuryTx, type TreasuryAction } from "./treasury-transactions.js";

// End-to-end live Yaci DevKit integration suite for the campaign validator:
// 1. Launch Settings + publish reference script at the campaign address.
// 2. Worked example (Ana 25 / Bruno 75, 3 + 7 ada milestones, 2% fee, 2-of-3):
//    Create -> Contribute x2 -> Attack 1 (1-of-2 Pay rejected by script) ->
//    2-of-3 cosigned Pay M1 (294 / 6 ada) -> wait for M2 expiry -> public Refund
//    (175 / 525 ada + reserve returned, token burned).
// 3. Full completion path (team launch, race contributions, rebuild the loser, open a club
//    between milestones, 980 / 20 ada total split + reserve returned).
// 4. Underfunded refund + Attacks 2 & 3 (Ana 25 / Bruno 74 -> Attack 2 early
//    Refund rejected by script -> wait for funding expiry -> Attack 3 redirected
//    contributor refund rejected by script -> competing public Refunds return
//    250 / 740 ada + reserve).
// 5. The club survives campaign closure. Both members approve a grant, then
//    a bystander settles the round and burns its token.
// 6. In parallel with the campaign deadlines, two independent treasuries
//    reach expiry. One pays an invoice and the other refunds its founder.
//
// Gated on INDEXER_URL (devnet) AND presence of the `campaign` validator in the
// bundled blueprint so unit runs and starter-blueprint builds skip cleanly.

for (const path of ["../.env.local", "../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasCampaignValidator(bundledBlueprint);

const ADA = LOVELACE_PER_ADA;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Actor = {
  wallet: MeshWallet;
  address: string;
  keyHash: string;
};

async function createFundedActor(
  provider: YaciProvider,
  topupsAda: string[],
): Promise<Actor> {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  const keyHash = deserializeAddress(address).pubKeyHash.toLowerCase();

  for (const ada of topupsAda) {
    await provider.addressTopup(address, ada);
  }
  const expectedCount = topupsAda.length;
  if (expectedCount > 0) {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const utxos = await provider.fetchAddressUTxOs(address);
      if (utxos.length >= expectedCount) break;
      await wait(1000);
    }
  }
  return { wallet, address, keyHash };
}

async function signAndConfirm(
  provider: YaciProvider,
  built: BuiltTx,
  watchAddress?: string,
): Promise<string> {
  await built.sign({ partial: false });
  const txHash = await submitSignedTx({ tx: built, submitter: provider });
  await waitForTx(provider, txHash, watchAddress);
  return txHash;
}

async function raceCampaignSpends(
  provider: YaciProvider,
  live: LiveCampaign,
  first: BuiltTx,
  second: BuiltTx,
  watchAddress: string,
): Promise<string> {
  // A shared fee input would also cause a rejection, masking a broken test.
  const shared = first.inputs.filter((a) =>
    second.inputs.some((b) => a.txHash === b.txHash && a.outputIndex === b.outputIndex),
  );
  expect(shared).toMatchObject([live.utxo.input]);
  expect(first.txHash).not.toBe(second.txHash);

  // Finish both signatures before either transaction reaches the node.
  const contenders = [first, second];
  for (const tx of contenders) {
    await tx.sign({ partial: false });
    expect(tx.signedTx).toBeDefined();
  }
  const results = await Promise.allSettled(contenders.map((tx) => provider.submitTx(tx.signedTx!)));
  const rejected = results.filter((result) => result.status === "rejected");
  expect(rejected).toHaveLength(1);
  expect(String(rejected[0].reason)).toMatch(/BadInputsUTxO/i);

  const index = results.findIndex((result) => result.status === "fulfilled");
  const winner = contenders[index].txHash;
  expect(results[index]).toEqual({ status: "fulfilled", value: winner });
  await waitForTx(provider, winner, watchAddress);
  return winner;
}

function lovelaceOf(utxo: UTxO): bigint {
  const item = utxo.output.amount.find((a) => a.unit === "lovelace");
  return item ? BigInt(item.quantity) : 0n;
}

function outputAt(utxos: UTxO[], index: number): UTxO {
  const found = utxos.find((u) => u.input.outputIndex === index);
  if (found === undefined) {
    throw new Error(`Expected transaction output at index ${index}`);
  }
  return found;
}

function sumToAddress(utxos: UTxO[], address: string): bigint {
  return utxos
    .filter((u) => sameAddress(u.output.address, address))
    .reduce((sum, u) => sum + lovelaceOf(u), 0n);
}

function expectPayout(utxos: UTxO[], index: number, address: string, amount: bigint) {
  const { output } = outputAt(utxos, index);
  expect(sameAddress(output.address, address)).toBe(true);
  expect(output.amount).toMatchObject([{ unit: "lovelace", quantity: amount.toString() }]);
}

async function startTreasuries(
  provider: YaciProvider, network: NetworkInput, settings: ProtocolSettings,
  { owner, ana, bruno, customer, reviewer, bystander }: {
    owner: Actor; ana: Actor; bruno: Actor; customer: Actor; reviewer: Actor; bystander: Actor;
  },
) {
  const protocol = resolveTreasuryProtocol(settings.ref);
  const publication = await buildPublishScriptTx({ provider, network, protocol, payer: owner.wallet });
  const txHash = await signAndConfirm(provider, publication.built, protocol.address);
  const referenceScriptUtxo = await findReferenceScript(provider, protocol, { txHash, outputIndex: 0 });
  expect(referenceScriptUtxo?.input.txHash).toBe(txHash);
  const context = { provider, network, protocol, referenceScriptUtxo };

  async function confirmState(built: BuiltTx, id: string) {
    const hash = await signAndConfirm(provider, built, protocol.address);
    const live = await getTreasury(provider, protocol, id);
    if (!live) throw new Error(`Expected live treasury ${id}`);
    expect(live.utxo.input).toEqual({ txHash: hash, outputIndex: 0 });
    return live;
  }

  async function open(name: string) {
    const fundingDeadline = (await chainTime(provider)) + 60_000;
    const tx = await buildOpenTreasuryTx({
      ...context, payer: ana.wallet,
      terms: {
        name, purpose: "Maintain the integration", offer: "Installation",
        members: [{ refundTo: ana.address, units: 25 }, { refundTo: bruno.address, units: 75 }],
        unitPrice: ADA, price: 20n * ADA, maxInvoice: 15n * ADA, spendLimit: 25n * ADA,
        fundingDeadline, voteWindow: 120_000, closesAt: fundingDeadline + 240_000,
      },
    });
    const live = await confirmState(tx.built, tx.summary.treasuryId);
    expect(live.lovelace).toBe(40n * ADA);
    return live;
  }

  async function advance(live: LiveTreasury, actor: Actor, action: Exclude<TreasuryAction, { action: "settle" }>) {
    const tx = await buildTreasuryTx({ ...context, live, payer: actor.wallet, ...action });
    return confirmState(tx.built, live.id);
  }

  async function settle(live: LiveTreasury) {
    const tx = await buildTreasuryTx({ ...context, live, payer: bystander.wallet, action: "settle" });
    const hash = await signAndConfirm(provider, tx.built, ana.address);
    const payouts = await provider.fetchUTxOs(hash);
    expectPayout(payouts, 0, ana.address, 15n * ADA);
    expect(tx.built.prototype.body.mint).toEqual({ [protocol.policyId]: { [live.id]: "-1" } });
    expect(payouts.some(u => u.output.amount.some(a => a.unit === live.unit))).toBe(false);
    expect(await getTreasury(provider, protocol, live.id)).toBeNull();
    return payouts;
  }

  const first = await open("Integration DAO");
  const funded = await advance(first, bruno, { action: "join", member: bruno.keyHash });
  expect(funded.lovelace).toBe(115n * ADA);
  const sold = await advance(funded, customer, { action: "buy" });
  expect(sold.lovelace).toBe(135n * ADA);
  expect(sold.treasury.sales).toBe(1);
  let voted = await advance(sold, ana, {
    action: "propose",
    invoice: {
      proposer: ana.keyHash, recipient: reviewer.address,
      title: "Review", evidence: "Compatibility report", amount: 10n * ADA,
    },
  });
  for (const member of [ana, bruno]) {
    voted = await advance(voted, member, { action: "vote", voter: member.keyHash, approve: true });
  }
  expect(voted.treasury.pending?.ballots).toEqual([
    { voter: bruno.keyHash, approve: true }, { voter: ana.keyHash, approve: true },
  ]);
  const incomplete = await open("Missing second member");

  return async function finishTreasuries() {
    await waitUntil(provider, incomplete.treasury.terms.fundingDeadline + 1_000);
    const refunds = await settle(incomplete);
    expectPayout(refunds, 1, ana.address, 25n * ADA);
    expect(sumToAddress(refunds, bruno.address)).toBe(0n);

    await waitUntil(provider, voted.treasury.pending!.voteClose + 1_000);
    const paid = await advance(voted, bystander, { action: "resolve" });
    expectPayout(await provider.fetchUTxOs(paid.utxo.input.txHash), 1, reviewer.address, 10n * ADA);
    expect(paid.lovelace).toBe(125n * ADA);
    expect(paid.treasury).toMatchObject({ spent: 10n * ADA, pending: null });

    await waitUntil(provider, paid.treasury.terms.closesAt + 1_000);
    const payouts = await settle(paid);
    expectPayout(payouts, 1, ana.address, 27_500_000n);
    expectPayout(payouts, 2, bruno.address, 82_500_000n);
  };
}

/**
 * Assert that a transaction error came from Plutus script execution failure
 * (not a Phase-1 fee, input, validity interval, or missing witness error).
 */
function expectScriptRejection(error: unknown, label: string): void {
  const message =
    error instanceof Error
      ? `${error.name}: ${error.message} ${JSON.stringify((error as { details?: unknown }).details ?? "")}`
      : String(error);
  expect(message, `${label} should fail in script validation, not Phase-1`).not.toMatch(
    /FeeTooSmallUTxO|BadInputsUTxO|OutsideValidityIntervalUTxO|MissingVKeyWitnessesUTXOW|ValueNotConservedUTxO/i,
  );
  expect(message, `${label} should report a script evaluation/validation failure`).toMatch(
    /EVALUATION_FAILED|script|plutus|validation|exunit|failed|reject|error|400|500/i,
  );
}

(canRun ? describe : describe.skip)("Campaign protocol on a live Yaci devnet", () => {
  it("settles competing contributions and refunds, pays milestones, settles a club and two treasuries and rejects all 3 theft attacks on chain", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);

    // Create distinct actors for every protocol role.
    const owner = await createFundedActor(provider, ["10", "5000", "5000"]);
    const sponsor = await createFundedActor(provider, ["10", "5000", "5000"]);
    const developer = await createFundedActor(provider, ["10"]); // Collateral for club opening.
    const customer = await createFundedActor(provider, ["10", "500"]);
    const reviewer = await createFundedActor(provider, []);
    const feeRecipient = await createFundedActor(provider, []);
    const ana = await createFundedActor(provider, ["10", "2000", "2000"]);
    const bruno = await createFundedActor(provider, ["10", "3000", "3000"]);
    const approver1 = await createFundedActor(provider, ["10", "500", "500"]);
    const approver2 = await createFundedActor(provider, ["10", "500"]);
    const approver3 = await createFundedActor(provider, ["10", "500"]);
    const bystander = await createFundedActor(provider, ["10", "500", "500"]);
    const attacker = await createFundedActor(provider, ["10", "500", "500"]);

    const network = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
      },
      provider,
    );

    // 1. Launch Settings (2% fee, min_quorum = 2, max_contributors = 50, open = true).
    const rules: Rules = {
      open: true,
      minQuorum: 2,
      maxContributors: 50,
      fee: 200,
      feeTo: feeRecipient.address,
    };
    const launch = await launchSettings({
      provider,
      wallet: owner.wallet,
      network,
      rules,
      applyDelay: 0,
    });
    await signAndConfirm(provider, launch.built, owner.address);

    const settings = new ProtocolSettings({
      provider,
      wallet: owner.wallet,
      network,
      deployment: launch.deployment,
    });
    expect((await settings.read()).rules).toEqual(rules);

    // Parameterize campaign protocol and publish reference script to campaignAddress.
    const protocol = resolveCampaignProtocol({
      settings: settings.ref,
      networkId: 0,
    });
    const publish = await buildPublishScriptTx({
      provider,
      network,
      protocol,
      payer: owner.wallet,
    });
    const publishHash = await signAndConfirm(provider, publish.built, protocol.address);

    const refScriptUtxo = await findReferenceScript(provider, protocol, {
      txHash: publishHash,
      outputIndex: 0,
    });
    expect(refScriptUtxo).not.toBeNull();
    expect(refScriptUtxo!.input.txHash).toBe(publishHash);

    // Let the treasury term run during the existing campaign and club waits.
    const finishTreasuries = await startTreasuries(provider, network, settings, {
      owner, ana, bruno, customer, reviewer, bystander,
    });

    const baseTerms = (
      title: string,
      fundingDeadline: number,
      m1Deadline: number,
      m2Deadline: number,
    ): Omit<Terms, "reserve" | "fee" | "feeTo"> => ({
      title,
      brief: "Build and test a community solar water pump.",
      developer: developer.address,
      sponsor: sponsor.address,
      approvers: [approver1.keyHash, approver2.keyHash, approver3.keyHash],
      quorum: 2,
      goal: 100,
      minimum: 2,
      fundingDeadline,
      milestones: [
        { unitPrice: 3n * ADA, deadline: m1Deadline },
        { unitPrice: 7n * ADA, deadline: m2Deadline },
      ],
    });

    const fixedExUnits = { mem: 5_000_000, steps: 2_000_000_000 };
    const noEvalBuilder = new TxBuilder({
      network,
      provider,
      evaluator: null,
    });

    // =========================================================================
    // 2. WORKED EXAMPLE: Create -> Ana 25 (250 ada) -> Bruno 75 (750 ada) ->
    //    Attack 1 (1-of-2 Pay) -> 2-of-3 Pay M1 (294 / 6 ada) ->
    //    M2 expires -> Bystander Refund (175 / 525 ada + reserve, burn)
    // =========================================================================
    const now1 = await chainTime(provider);
    const exFunding = now1 + 45_000;
    const exM1 = now1 + 75_000;
    const exM2 = now1 + 90_000;
    const exTerms = baseTerms("Worked Example", exFunding, exM1, exM2);
    const exReserve = minimumCampaignReserve({
      ...exTerms,
      fee: rules.fee,
      feeTo: rules.feeTo,
    });

    const createEx = await buildCreateCampaignTx({
      provider,
      network,
      protocol,
      payer: sponsor.wallet,
      referenceScriptUtxo: refScriptUtxo,
      terms: { ...exTerms, reserve: exReserve },
      txTtlMs: 30_000,
    });
    const exId = createEx.summary.campaignId!;
    await signAndConfirm(provider, createEx.built, protocol.address);

    const listed = await listCampaigns(provider, protocol);
    expect(listed.some((c) => c.id === exId)).toBe(true);

    // Ana buys 25 units (250 ada).
    let liveEx = (await getCampaign(provider, protocol, exId))!;
    expect(liveEx).not.toBeNull();
    const anaEx = await buildContributeTx({
      provider,
      network,
      protocol,
      payer: ana.wallet,
      referenceScriptUtxo: refScriptUtxo,
      live: liveEx,
      units: 25,
    });
    await signAndConfirm(provider, anaEx.built, protocol.address);

    // Bruno buys 75 units (750 ada).
    liveEx = (await getCampaign(provider, protocol, exId))!;
    expect(liveEx.lovelace).toBe(exReserve + 250n * ADA);
    const brunoEx = await buildContributeTx({
      provider,
      network,
      protocol,
      payer: bruno.wallet,
      referenceScriptUtxo: refScriptUtxo,
      live: liveEx,
      units: 75,
    });
    await signAndConfirm(provider, brunoEx.built, protocol.address);

    liveEx = (await getCampaign(provider, protocol, exId))!;
    expect(liveEx.lovelace).toBe(exReserve + 1000n * ADA);

    // --- ATTACK 1: Pay with only 1 of 2 required approvers ---
    // Bypass client pre-checks: list ONLY approver1 as required_signer, sign
    // completely with approver1 (so all Phase-1 checks pass), and submit to
    // the live devnet node so the Plutus V3 validator itself rejects it.
    {
      const attack1Campaign = {
        ...liveEx.campaign,
        evidence: ["attack-1-only-one-approver"],
      };
      const attack1EndSlot = slotAt(network, exM1, "down");
      const attack1Built = await noEvalBuilder.build(
        [
          spend.plutus({
            utxo: liveEx.utxo,
            script: { reference: refScriptUtxo!, version: LANGUAGE_VERSION },
            redeemer: {
              data: payRedeemer("attack-1-only-one-approver"),
              exUnits: fixedExUnits,
            },
          }),
          output({
            address: protocol.address,
            value: { lovelace: exReserve + 700n * ADA, [liveEx.unit]: 1n },
            datum: { type: "inline", data: campaignDatum(attack1Campaign) },
          }),
          output({ address: developer.address, value: { lovelace: 294n * ADA } }),
          output({ address: feeRecipient.address, value: { lovelace: 6n * ADA } }),
          guard.pubKey({ keyHash: approver1.keyHash }),
          validity({ invalidHereafter: attack1EndSlot }),
        ],
        { payer: approver1.wallet },
      );
      await attack1Built.sign({ partial: false });
      let attack1Err: unknown;
      try {
        await provider.submitTx(attack1Built.signedTx!);
      } catch (error) {
        attack1Err = error;
      }
      expect(attack1Err, "Attack 1 (1-of-2 Pay) MUST be rejected on chain").toBeDefined();
      expectScriptRejection(attack1Err, "Attack 1 (1-of-2 Pay)");
    }

    // Legitimate 2-of-3 cosigned Pay milestone 1 (approver1 builds & signs, approver2 cosigns).
    const payEx1 = await buildPayTx({
      provider,
      network,
      protocol,
      payer: approver1.wallet,
      referenceScriptUtxo: refScriptUtxo,
      live: liveEx,
      evidence: "milestone-1-report",
      approvers: [approver1.keyHash, approver2.keyHash],
    });
    await payEx1.built.sign({ signers: [approver1.wallet], partial: true });
    expect(payEx1.built.signedTx).toBeUndefined();
    expect(
      (await missingApprovers({ tx: payEx1.built.partialTx, approvers: exTerms.approvers })).missing,
    ).toEqual([approver2.keyHash]);

    const walletFacts = async (actor: Actor) => ({
      paymentKeys: [actor.keyHash], inputs: (await provider.fetchAddressUTxOs(actor.address)).map(u => u.input),
    });
    const inspect = async (cbor: string, approver: Actor) => inspectLiveCosignTx(cbor, {
      network, provider, protocol, wallet: await walletFacts(approver),
    });
    const review = (await inspect(payEx1.built.partialTx, approver2)).review;
    const signed = await review.signWith((cbor, key) => approver2.wallet.signTxWitnesses(cbor, [key]));
    expect(signed.missing).toEqual([]);
    expect(review.txHash).toBe(payEx1.txHash);
    const approved = (await inspect(signed.cbor, approver2)).review;
    const payEx1Hash = await submitReviewedCosign(approved, provider);
    await waitForTx(provider, payEx1Hash, protocol.address);

    // Verify exact on-chain payouts for Milestone 1: 294 ada dev, 6 ada protocol fee.
    const payEx1Outputs = await provider.fetchUTxOs(payEx1Hash);
    expect(sumToAddress(payEx1Outputs, developer.address)).toBe(294n * ADA);
    expect(sumToAddress(payEx1Outputs, feeRecipient.address)).toBe(6n * ADA);

    liveEx = (await getCampaign(provider, protocol, exId))!;
    expect(liveEx.lovelace).toBe(exReserve + 700n * ADA);
    expect(liveEx.campaign.evidence).toEqual(["milestone-1-report"]);

    // Wait for Milestone 2 deadline to expire, then unrelated bystander submits Refund.
    await waitUntil(provider, exM2 + 1_000);
    const refundEx = await buildRefundTx({
      provider,
      network,
      protocol,
      payer: bystander.wallet,
      referenceScriptUtxo: refScriptUtxo,
      live: liveEx,
    });
    const refundExHash = await signAndConfirm(provider, refundEx.built, sponsor.address);

    // Verify exact on-chain payouts: reserve to sponsor, 175 ada to Ana, 525 ada to Bruno.
    const refundExOutputs = await provider.fetchUTxOs(refundExHash);
    expect(lovelaceOf(outputAt(refundExOutputs, 0))).toBe(exReserve);
    expect(sameAddress(outputAt(refundExOutputs, 0).output.address, sponsor.address)).toBe(true);
    expect(lovelaceOf(outputAt(refundExOutputs, 1))).toBe(175n * ADA);
    expect(sameAddress(outputAt(refundExOutputs, 1).output.address, ana.address)).toBe(true);
    expect(lovelaceOf(outputAt(refundExOutputs, 2))).toBe(525n * ADA);
    expect(sameAddress(outputAt(refundExOutputs, 2).output.address, bruno.address)).toBe(true);
    expect(await getCampaign(provider, protocol, exId)).toBeNull();

    // =========================================================================
    // 3. FULL COMPLETION PATH: Team launch -> Ana 25 vs Bruno 75 -> rebuild loser ->
    //    Pay M1 (294/6) -> Pay M2 (686/14 + reserve returned, total 980/20)
    // =========================================================================
    const now2 = await chainTime(provider);
    const fullTerms = baseTerms(
      "Full Completion",
      now2 + 60_000,
      now2 + 120_000,
      now2 + 180_000,
    );
    const createFull = await buildCreateCampaignTx({
      provider,
      network,
      protocol,
      payer: sponsor.wallet,
      referenceScriptUtxo: refScriptUtxo,
      terms: fullTerms,
      launchSigners: "team",
      txTtlMs: 45_000,
    });
    const fullId = createFull.summary.campaignId!;
    const fullReserve = createFull.summary.nextCampaign!.terms.reserve;
    const balance = async (actor: Actor) =>
      sumToAddress(await provider.fetchAddressUTxOs(actor.address), actor.address);
    const sponsorBefore = await balance(sponsor);
    const { inputs, collateral } = createFull.built;
    if (!collateral?.inputs.length) throw new Error("Expected collateral for the campaign mint.");
    for (const input of [...inputs, ...collateral.inputs]) {
      expect(deserializeAddress(input.address).pubKeyHash).toBe(sponsor.keyHash);
    }
    if (collateral.return) expect(collateral.return.address).toBe(sponsor.address);
    const pledged = collateral.inputs.reduce((sum, input) => sum + input.value.lovelace, 0n);
    expect(collateral.return?.value.lovelace ?? 0n).toBe(pledged - collateral.total);

    // All three reviewers must sign the mint even though two can approve a payment.
    await createFull.built.sign({ signers: [sponsor.wallet], partial: true });
    let mintCbor = createFull.built.partialTx;
    const team = [developer, approver1, approver2, approver3];
    for (const actor of team) {
      const { review } = await inspectLiveLaunchTx(mintCbor, {
        network, provider, protocol, wallet: await walletFacts(actor),
      });
      expect(review.txHash).toBe(createFull.txHash);
      expect(review.signer).toBe(actor.keyHash);
      if (actor === approver3) {
        expect(review.missing).toEqual([approver3.keyHash]);
        const submitTx = vi.fn(async () => createFull.txHash);
        await expect(submitReviewedLaunch(review, { submitTx })).rejects.toBeInstanceOf(CosignReviewError);
        expect(submitTx).not.toHaveBeenCalled();
      }
      mintCbor = (await review.signWith((cbor, key) => actor.wallet.signTxWitnesses(cbor, [key]))).cbor;
    }
    const { review: ready } = await inspectLiveLaunchTx(mintCbor, { network, provider, protocol, wallet: null });
    expect(ready.missing).toEqual([]);
    expect(new Set(ready.signed)).toEqual(new Set([sponsor, ...team].map(actor => actor.keyHash)));
    const mintHash = await submitReviewedLaunch(ready, provider);
    expect(mintHash).toBe(createFull.txHash);
    await waitForTx(provider, mintHash, protocol.address);
    expect(await balance(sponsor)).toBe(sponsorBefore - fullReserve - createFull.built.fee);
    const initial = (await getCampaign(provider, protocol, fullId))!;
    expect(initial.utxo.input).toEqual({ txHash: mintHash, outputIndex: 0 });
    expect(initial.campaign).toEqual(createFull.summary.nextCampaign);

    const contribute = async (live: LiveCampaign, actor: Actor, units: number) =>
      (await buildContributeTx({
        provider, network, protocol, referenceScriptUtxo: refScriptUtxo,
        live, payer: actor.wallet, units,
      })).built;
    const prepare = async (actor: Actor, units: number) => ({
      actor, units, before: await balance(actor), tx: await contribute(initial, actor, units),
    });
    const anaOrder = await prepare(ana, 25);
    const brunoOrder = await prepare(bruno, 75);
    const accepted = await raceCampaignSpends(
      provider, initial, anaOrder.tx, brunoOrder.tx, protocol.address,
    );
    const [winner, loser] = accepted === anaOrder.tx.txHash
      ? [anaOrder, brunoOrder] : [brunoOrder, anaOrder];
    const updated = (await getCampaign(provider, protocol, fullId))!;
    const firstPosition = { refundTo: winner.actor.address, units: winner.units };
    const deposit = BigInt(winner.units) * 10n * ADA;
    expect(updated.utxo.input.txHash).toBe(accepted);
    expect(updated.campaign.terms).toEqual(initial.campaign.terms);
    expect(updated.campaign.positions).toEqual([firstPosition]);
    expect(updated.lovelace).toBe(fullReserve + deposit);
    expect(await balance(winner.actor)).toBe(winner.before - deposit - winner.tx.fee);
    expect(await balance(loser.actor)).toBe(loser.before);

    // Only the winner's position exists and the other order still fits.
    const rebuilt = await contribute(updated, loser.actor, loser.units);
    expect(rebuilt.txHash).not.toBe(loser.tx.txHash);
    await signAndConfirm(provider, rebuilt, protocol.address);
    let liveFull = (await getCampaign(provider, protocol, fullId))!;
    expect(liveFull.utxo.input.txHash).toBe(rebuilt.txHash);
    expect(liveFull.campaign.terms).toEqual(initial.campaign.terms);
    expect(liveFull.campaign.positions).toEqual([
      firstPosition, { refundTo: loser.actor.address, units: loser.units },
    ]);
    expect(liveFull.lovelace).toBe(fullReserve + 1_000n * ADA);
    expect(await balance(loser.actor)).toBe(loser.before - BigInt(loser.units) * 10n * ADA - rebuilt.fee);

    // Pay Milestone 1 with approvers [1, 3].
    const fullPay1 = await buildPayTx({
      provider,
      network,
      protocol,
      payer: approver1.wallet,
      referenceScriptUtxo: refScriptUtxo,
      live: liveFull,
      evidence: "full-m1-proof",
      approvers: [approver1.keyHash, approver3.keyHash],
    });
    await fullPay1.built.sign({ signers: [approver1.wallet], partial: true });
    const milestone1 = (await inspect(fullPay1.built.partialTx, approver3)).review;
    expect(milestone1.missing).toEqual([approver3.keyHash]);
    const signedM1 = await milestone1.signWith((cbor, key) => approver3.wallet.signTxWitnesses(cbor, [key]));
    const fullPay1Hash = await submitReviewedCosign((await inspect(signedM1.cbor, approver3)).review, provider);
    await waitForTx(provider, fullPay1Hash, protocol.address);

    // The developer snapshots the paid campaign without spending its output.
    liveFull = (await getCampaign(provider, protocol, fullId))!;
    const clubProtocol = resolveClubProtocol(protocol);
    const clubContext = { provider, network, protocol: clubProtocol, referenceScriptUtxo: null };
    const salesClose = (await chainTime(provider)) + 45_000;
    const voteClose = salesClose + 120_000;
    const open = await buildOpenClubTx({
      ...clubContext, payer: developer.wallet, source: liveFull,
      terms: {
        offer: "Hosted installation", price: 100n * ADA, perSale: 40n * ADA,
        proposal: "Publish a compatibility report", beneficiary: reviewer.address,
        grant: 10n * ADA, salesClose, voteClose,
      },
    });
    const { clubId } = open.summary;
    const readClub = async () => {
      const live = await getClub(provider, clubProtocol, clubId);
      if (!live) throw new Error(`Expected live club ${clubId}`);
      return live;
    };
    await signAndConfirm(provider, open.built, clubProtocol.address);
    const opened = await readClub();
    expect(opened.lovelace).toBe(10n * ADA);
    expect(opened.club).toMatchObject({
      terms: { campaignId: fullId, developer: developer.address, members: liveFull.campaign.positions },
      sales: 0, ballots: [],
    });

    const beforeSale = await balance(customer);
    const purchase = await buildClubTx({
      ...clubContext, payer: customer.wallet, live: opened, action: "buy",
    });
    const purchaseHash = await signAndConfirm(provider, purchase.built, clubProtocol.address);
    expectPayout(await provider.fetchUTxOs(purchaseHash), 1, developer.address, 60n * ADA);
    expect(await balance(customer)).toBe(beforeSale - 100n * ADA - purchase.built.fee);
    const sold = await readClub();
    expect(sold.lovelace).toBe(50n * ADA);
    expect(sold.club.sales).toBe(1);

    // Pay Milestone 2 (closes campaign) with approvers [2, 3].
    const fullPay2 = await buildPayTx({
      provider,
      network,
      protocol,
      payer: approver2.wallet,
      referenceScriptUtxo: refScriptUtxo,
      live: liveFull,
      evidence: "full-m2-proof",
      approvers: [approver2.keyHash, approver3.keyHash],
    });
    await fullPay2.built.sign({ signers: [approver2.wallet], partial: true });
    const milestone2 = (await inspect(fullPay2.built.partialTx, approver3)).review;
    const signedM2 = await milestone2.signWith((cbor, key) => approver3.wallet.signTxWitnesses(cbor, [key]));
    const fullPay2Hash = await submitReviewedCosign((await inspect(signedM2.cbor, approver3)).review, provider);
    await waitForTx(provider, fullPay2Hash, sponsor.address);

    const fp1Outs = await provider.fetchUTxOs(fullPay1Hash);
    const fp2Outs = await provider.fetchUTxOs(fullPay2Hash);
    const totalDev =
      sumToAddress(fp1Outs, developer.address) +
      sumToAddress(fp2Outs, developer.address);
    const totalFee =
      sumToAddress(fp1Outs, feeRecipient.address) +
      sumToAddress(fp2Outs, feeRecipient.address);
    expect(totalDev).toBe(980n * ADA);
    expect(totalFee).toBe(20n * ADA);
    expect(lovelaceOf(outputAt(fp2Outs, 0))).toBe(fullReserve);
    expect(sameAddress(outputAt(fp2Outs, 0).output.address, sponsor.address)).toBe(true);
    expect(fullPay2.built.prototype.body.mint).toEqual({ [protocol.policyId]: { [fullId]: "-1" } });
    expect(await getCampaign(provider, protocol, fullId)).toBeNull();

    // =========================================================================
    // 4. UNDERFUNDED REFUND PATH + ATTACK 2 (early refund) + ATTACK 3 (redirect)
    // =========================================================================
    const now3 = await chainTime(provider);
    const ufFunding = now3 + 45_000;
    const ufTerms = baseTerms("Underfunded", ufFunding, ufFunding + 30_000, ufFunding + 60_000);
    const createUf = await buildCreateCampaignTx({
      provider,
      network,
      protocol,
      payer: sponsor.wallet,
      referenceScriptUtxo: refScriptUtxo,
      terms: ufTerms,
      txTtlMs: 30_000,
    });
    const ufId = createUf.summary.campaignId!;
    const ufReserve = createUf.summary.nextCampaign!.terms.reserve;
    await signAndConfirm(provider, createUf.built, protocol.address);

    // Ana buys 25 units (250 ada) and Bruno buys 74 units (740 ada) -> 99/100 sold.
    let liveUf = (await getCampaign(provider, protocol, ufId))!;
    await signAndConfirm(
      provider,
      (
        await buildContributeTx({
          provider,
          network,
          protocol,
          payer: ana.wallet,
          referenceScriptUtxo: refScriptUtxo,
          live: liveUf,
          units: 25,
        })
      ).built,
      protocol.address,
    );

    liveUf = (await getCampaign(provider, protocol, ufId))!;
    await signAndConfirm(
      provider,
      (
        await buildContributeTx({
          provider,
          network,
          protocol,
          payer: bruno.wallet,
          referenceScriptUtxo: refScriptUtxo,
          live: liveUf,
          units: 74,
        })
      ).built,
      protocol.address,
    );
    liveUf = (await getCampaign(provider, protocol, ufId))!;
    expect(liveUf.lovelace).toBe(ufReserve + 990n * ADA);

    // --- ATTACK 2: Refund before funding deadline without approver signatures ---
    {
      const attackNow = await chainTime(provider);
      expect(attackNow).toBeLessThan(ufFunding - 2_000);
      const startSlot = slotAt(network, attackNow, "down");
      const endSlot = slotAt(network, ufFunding - 1_000, "down");
      const attack2Built = await noEvalBuilder.build(
        [
          spend.plutus({
            utxo: liveUf.utxo,
            script: { reference: refScriptUtxo!, version: LANGUAGE_VERSION },
            redeemer: { data: refundRedeemer(), exUnits: fixedExUnits },
          }),
          mint.plutus({
            policyId: protocol.policyId,
            assets: { [liveUf.id]: -1n },
            script: { reference: refScriptUtxo!, version: LANGUAGE_VERSION },
            redeemer: { data: closeMintRedeemer(), exUnits: fixedExUnits },
          }),
          output({ address: sponsor.address, value: { lovelace: ufReserve } }),
          output({ address: ana.address, value: { lovelace: 250n * ADA } }),
          output({ address: bruno.address, value: { lovelace: 740n * ADA } }),
          validity({ invalidBefore: startSlot, invalidHereafter: endSlot }),
        ],
        { payer: attacker.wallet },
      );
      await attack2Built.sign({ partial: false });
      let attack2Err: unknown;
      try {
        await provider.submitTx(attack2Built.signedTx!);
      } catch (error) {
        attack2Err = error;
      }
      expect(
        attack2Err,
        "Attack 2 (early Refund without approvers) MUST be rejected on chain",
      ).toBeDefined();
      expectScriptRejection(attack2Err, "Attack 2 (early Refund without approvers)");
    }

    // Wait for funding deadline to expire so a due refund IS now valid.
    await waitUntil(provider, ufFunding + 1_000);

    // --- ATTACK 3: Redirect Ana's 250 ada refund output to attacker's address ---
    {
      const attackNow = await chainTime(provider);
      const startSlot = slotAt(network, ufFunding, "up");
      const endSlot = slotAt(network, attackNow + 120_000, "down");
      const attack3Built = await noEvalBuilder.build(
        [
          spend.plutus({
            utxo: liveUf.utxo,
            script: { reference: refScriptUtxo!, version: LANGUAGE_VERSION },
            redeemer: { data: refundRedeemer(), exUnits: fixedExUnits },
          }),
          mint.plutus({
            policyId: protocol.policyId,
            assets: { [liveUf.id]: -1n },
            script: { reference: refScriptUtxo!, version: LANGUAGE_VERSION },
            redeemer: { data: closeMintRedeemer(), exUnits: fixedExUnits },
          }),
          output({ address: sponsor.address, value: { lovelace: ufReserve } }),
          // Stolen Output 1: redirects Ana's 250 ada refund to attacker!
          output({ address: attacker.address, value: { lovelace: 250n * ADA } }),
          output({ address: bruno.address, value: { lovelace: 740n * ADA } }),
          validity({ invalidBefore: startSlot, invalidHereafter: endSlot }),
        ],
        { payer: attacker.wallet },
      );
      await attack3Built.sign({ partial: false });
      let attack3Err: unknown;
      try {
        await provider.submitTx(attack3Built.signedTx!);
      } catch (error) {
        attack3Err = error;
      }
      expect(
        attack3Err,
        "Attack 3 (redirected contributor refund) MUST be rejected on chain",
      ).toBeDefined();
      expectScriptRejection(attack3Err, "Attack 3 (redirected contributor refund)");
    }

    // Two independent fee payers can trigger the same due refund, only once.
    liveUf = (await getCampaign(provider, protocol, ufId))!;
    expect(liveUf).not.toBeNull();
    const dueRefund = (payer: MeshWallet) => buildRefundTx({
      provider, network, protocol, payer, referenceScriptUtxo: refScriptUtxo, live: liveUf,
    });
    const refundUfHash = await raceCampaignSpends(
      provider, liveUf,
      (await dueRefund(bystander.wallet)).built,
      (await dueRefund(attacker.wallet)).built,
      sponsor.address,
    );

    const refundUfOutputs = await provider.fetchUTxOs(refundUfHash);
    expect(lovelaceOf(outputAt(refundUfOutputs, 0))).toBe(ufReserve);
    expect(sameAddress(outputAt(refundUfOutputs, 0).output.address, sponsor.address)).toBe(true);
    expect(lovelaceOf(outputAt(refundUfOutputs, 1))).toBe(250n * ADA);
    expect(sameAddress(outputAt(refundUfOutputs, 1).output.address, ana.address)).toBe(true);
    expect(lovelaceOf(outputAt(refundUfOutputs, 2))).toBe(740n * ADA);
    expect(sameAddress(outputAt(refundUfOutputs, 2).output.address, bruno.address)).toBe(true);
    expect(await getCampaign(provider, protocol, ufId)).toBeNull();

    // 5. Voting overlaps the underfunded campaign's deadline. The original
    // campaign token is already burned and neither vote needs that output.
    await waitUntil(provider, salesClose + 1_000);
    let round = await readClub();
    expect(round.utxo.input).toEqual(sold.utxo.input);
    for (const member of [ana, bruno]) {
      const vote = await buildClubTx({
        ...clubContext, payer: member.wallet, live: round,
        action: "vote", voter: member.keyHash, approve: true,
      });
      await signAndConfirm(provider, vote.built, clubProtocol.address);
      round = await readClub();
    }
    expect(round.club.ballots).toEqual([
      { voter: bruno.keyHash, approve: true },
      { voter: ana.keyHash, approve: true },
    ]);
    expect(round.lovelace).toBe(50n * ADA);

    await waitUntil(provider, voteClose + 1_000);
    const settlement = await buildClubTx({
      ...clubContext, payer: bystander.wallet, live: round, action: "settle",
    });
    const settledHash = await signAndConfirm(provider, settlement.built, reviewer.address);
    const payouts = await provider.fetchUTxOs(settledHash);
    expectPayout(payouts, 0, developer.address, 10n * ADA);
    expectPayout(payouts, 1, reviewer.address, 10n * ADA);
    // Arrival order varies with the race. Ana owns 25 units and Bruno owns 75.
    for (const [index, position] of liveFull.campaign.positions.entries()) {
      const share = position.refundTo === ana.address ? 7_500_000n : 22_500_000n;
      expectPayout(payouts, index + 2, position.refundTo, share);
    }
    expect(settlement.built.prototype.body.mint).toEqual({ [clubProtocol.policyId]: { [clubId]: "-1" } });
    expect(payouts.some(u => u.output.amount.some(a => a.unit === round.unit))).toBe(false);
    expect(await getClub(provider, clubProtocol, clubId)).toBeNull();

    await finishTreasuries();
  }, 720_000);
});
