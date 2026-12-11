// Devnet test harness pattern adapted from cardano-init v0.6.1 (Apache-2.0, src/contract.integration.test.ts).
import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  deserializeAddress,
  guard,
  type IFetcher,
  mConStr0,
  MeshWallet,
  mint,
  networkConfig,
  type NetworkInput,
  output,
  referenceInput,
  type Signer,
  slotAt,
  spend,
  TxBuilder,
  type TxPart,
  type UTxO,
  validity,
  YaciProvider,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { bundledBlueprint, LANGUAGE_VERSION } from "./blueprint.js";
import {
  applyPayment,
  type Campaign,
  campaignBalance,
  campaignDatum,
  type Rules,
  type Terms,
} from "./campaign.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import {
  type CampaignProtocol,
  campaignTokenName,
  findReferenceScript,
  getCampaign,
  hasCampaignValidator,
  type LiveCampaign,
  resolveCampaignProtocol,
} from "./protocol.js";
import {
  chainTime,
  defaultRules,
  findSettingsUtxo,
  launchSettings,
  ProtocolSettings,
} from "./settings.js";
import {
  buildContributeTx,
  buildCreateCampaignTx,
  buildPayTx,
  buildPublishScriptTx,
  buildRefundTx,
  closeMintRedeemer,
  createMintRedeemer,
  payRedeemer,
  refundRedeemer,
  roundValidityInward,
} from "./transactions.js";

// Live adversarial security suite against a real Yaci DevKit Cardano node
// running the compiled Plutus V3 `campaign` validator.
//
// Gated on BOTH `INDEXER_URL` (live devnet) AND `campaign.spend` being present
// in the bundled blueprint (Golden Rule 2), skipping cleanly otherwise.
//
// Every negative test bypasses safe off-chain builders, constructs a balanced,
// fee-covered, collateralized, fully signed transaction with `evaluator: null`
// and generous explicit `exUnits`, submits it directly to the live Cardano
// node via `provider.submitTx`, asserts a real Phase-2 Plutus script rejection
// (never a Phase-1 UTxO/fee/slot/witness error), and verifies the campaign
// UTxO remains completely intact on-chain afterward.

for (const path of ["../.env.local", "../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasCampaignValidator(bundledBlueprint);

const ADA = 1_000_000n;
const ATTACK_BUDGET = { mem: 1_500_000, steps: 600_000_000 };

// Phase-1 ledger errors indicate a broken test transaction rather than a Plutus
// validator rejection; any negative test failing with one of these is invalid.
const PHASE1_ERROR_RE =
  /BadInputsUTxO|FeeTooSmallUTxO|OutsideValidityIntervalUTxO|MissingVKeyWitnessesUTXOW|ValueNotConservedUTxO|OutputTooSmallUTxO|OutputBootAddrAttrsTooBig|NoCollateralInputs|InsufficientCollateral|InputSetEmptyUTxO|InvalidWitnessesUTXOW/i;

// Phase-2 Plutus script rejection patterns emitted by Cardano Conway ledger / Yaci DevKit.
const SCRIPT_REJECTION_RE =
  /ValidationTagMismatch|ScriptWitnessNotValidatingUTXOW|FailedUnexpectedly|PlutusFailure|ConwayUtxosPredFailure/i;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Actor = {
  name: string;
  wallet: MeshWallet;
  address: string;
  keyHash: string;
};

async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  label: string,
  tries = 90,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error(`Timed out waiting for devnet state: ${label}`);
}

async function createFundedActor(
  provider: YaciProvider,
  name: string,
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
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error(`Actor ${name} address missing payment key hash`);

  for (const ada of topupsAda) {
    await provider.addressTopup(address, ada);
  }
  await poll(
    () => provider.fetchAddressUTxOs(address),
    (utxos) => utxos.length >= topupsAda.length,
    `topup ${name} (${topupsAda.length} UTxOs)`,
  );
  return { name, wallet, address, keyHash: pubKeyHash.toLowerCase() };
}

function formatError(err: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  const walk = (v: unknown) => {
    if (v === null || v === undefined || seen.has(v)) return;
    seen.add(v);
    if (typeof v === "string") {
      parts.push(v);
      return;
    }
    if (v instanceof Error) {
      parts.push(v.message);
      if ("cause" in v) walk((v as { cause?: unknown }).cause);
      if ("response" in v) walk((v as { response?: unknown }).response);
      if ("data" in v) walk((v as { data?: unknown }).data);
      return;
    }
    if (typeof v === "object") {
      const obj = v as Record<string, unknown>;
      if (obj.data !== undefined) walk(obj.data);
      if (obj.message !== undefined) walk(obj.message);
      try {
        parts.push(JSON.stringify(v));
      } catch {
        parts.push(String(v));
      }
      return;
    }
    parts.push(String(v));
  };
  walk(err);
  return parts.join(" | ");
}

async function signAndConfirm(
  provider: YaciProvider,
  built: BuiltTx,
  signers: Signer[],
  watchAddresses: string[] = [],
): Promise<string> {
  await built.sign({ signers });
  if (built.missing.length > 0 || built.signedTx === undefined) {
    throw new Error(
      `Honest tx missing signatures: ${built.missing.map((m) => m.keyHash).join(", ")}`,
    );
  }
  await built.submit();
  await waitForTx(provider, built.txHash);
  for (const addr of watchAddresses) {
    await waitForTx(provider, built.txHash, addr);
  }
  return built.txHash;
}

async function freshPayer(provider: YaciProvider, actor: Actor) {
  const utxos = await provider.fetchAddressUTxOs(actor.address);
  return { changeAddress: actor.address, utxos };
}

// YaciProvider and BlockfrostProvider (@meshsdk/provider 1.9.2) copy
// reference_script_hash verbatim, yielding scriptHash: null on normal UTxOs.
function normalizeUtxo(u: UTxO): UTxO {
  return {
    ...u,
    output: {
      ...u.output,
      scriptHash: u.output.scriptHash ?? undefined,
      scriptRef: u.output.scriptRef ?? undefined,
    },
  };
}

function campaignFetcher(provider: YaciProvider): IFetcher {
  return {
    fetchAddressUTxOs: async (address: string, asset?: string) =>
      (await provider.fetchAddressUTxOs(address, asset)).map(normalizeUtxo),
  } as unknown as IFetcher;
}

async function expectCampaignIntact(
  provider: YaciProvider,
  protocol: CampaignProtocol,
  before: LiveCampaign,
): Promise<LiveCampaign> {
  const after = await getCampaign(campaignFetcher(provider), protocol, before.id);
  expect(after).not.toBeNull();
  expect(after!.utxo.input).toEqual(before.utxo.input);
  expect(after!.lovelace).toBe(before.lovelace);
  expect(after!.campaign.positions).toEqual(before.campaign.positions);
  expect(after!.campaign.evidence).toEqual(before.campaign.evidence);
  return after!;
}

/**
 * Build a raw adversarial transaction bypassing off-chain safety checks and
 * bypassing local UPLC evaluation (`evaluator: null`), sign it completely with
 * `signers`, submit it directly to the live Yaci DevKit Cardano node, and
 * verify that the node rejects it specifically in Phase-2 Plutus validation.
 */
async function submitAttackExpectScriptReject(args: {
  label: string;
  provider: YaciProvider;
  network: NetworkInput;
  payer: Actor;
  signers: Actor[];
  parts: TxPart[];
}): Promise<string> {
  const rawBuilder = new TxBuilder({
    network: args.network,
    provider: args.provider,
    evaluator: null,
  });
  const payerSnapshot = await freshPayer(args.provider, args.payer);
  const built = await rawBuilder.build(args.parts, { payer: payerSnapshot });
  await built.sign({ signers: args.signers.map((s) => s.wallet) });
  expect(built.missing).toEqual([]);
  expect(built.signedTx).toBeDefined();

  let rejection: unknown;
  try {
    const txHash = await args.provider.submitTx(built.signedTx!);
    throw new Error(
      `SECURITY BREACH: attack "${args.label}" was accepted on-chain (txHash=${txHash})`,
    );
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("SECURITY BREACH:")) {
      throw err;
    }
    rejection = err;
  }

  const msg = formatError(rejection);
  expect(msg, `Attack "${args.label}" failed in Phase-1 instead of Plutus script: ${msg}`).not.toMatch(
    PHASE1_ERROR_RE,
  );
  expect(msg, `Attack "${args.label}" error did not match Plutus script rejection: ${msg}`).toMatch(
    SCRIPT_REJECTION_RE,
  );
  return msg;
}

(canRun ? describe : describe.skip)(
  "Live Cardano devnet adversarial attacks against compiled campaign.ak",
  () => {
    let provider: YaciProvider;
    let network: NetworkInput;
    let settings: ProtocolSettings;
    let protocol: CampaignProtocol;
    let refScriptUtxo: UTxO;

    let sponsor: Actor;
    let developer: Actor;
    let approver1: Actor;
    let approver2: Actor;
    let ana: Actor;
    let bruno: Actor;
    let attacker: Actor;

    // Campaign 1: Worked-example 1,000 ADA budget (Ana 25 + Bruno 75), 2-of-2 approvers, 2% fee.
    let camp1Id: string;
    let camp1Live: LiveCampaign;

    // Campaign M: Partially funded campaign created before Settings mutation (Attack 8).
    let campMId: string;

    async function refreshCampaign(id: string): Promise<LiveCampaign> {
      return poll(
        () => getCampaign(campaignFetcher(provider), protocol, id),
        (c) => c !== null,
        `campaign ${id} live on-chain`,
      ).then((c) => c!);
    }

    async function createAndFundCampaign(args: {
      title: string;
      goal: number;
      minimum: number;
      milestones: { unitPrice: bigint; deadlineOffsetMs: number }[];
      fundingOffsetMs: number;
      contributions: { actor: Actor; units: number }[];
      txTtlMs?: number;
    }): Promise<LiveCampaign> {
      const now = await chainTime(provider);
      const created = await buildCreateCampaignTx({
        provider,
        network,
        protocol,
        payer: await freshPayer(provider, sponsor),
        referenceScriptUtxo: refScriptUtxo,
        now,
        txTtlMs: args.txTtlMs ?? 60_000,
        terms: {
          title: args.title,
          brief: `Adversarial test campaign: ${args.title}`,
          developer: developer.address,
          sponsor: sponsor.address,
          approvers: [approver1.keyHash, approver2.keyHash],
          quorum: 2,
          goal: args.goal,
          minimum: args.minimum,
          fundingDeadline: now + args.fundingOffsetMs,
          milestones: args.milestones.map((m) => ({
            unitPrice: m.unitPrice,
            deadline: now + m.deadlineOffsetMs,
          })),
        },
      });
      await signAndConfirm(provider, created.built, [sponsor.wallet], [
        sponsor.address,
        protocol.address,
      ]);
      const id = created.summary.campaignId!;
      let live = await refreshCampaign(id);

      for (const contrib of args.contributions) {
        const contribNow = await chainTime(provider);
        const builtContrib = await buildContributeTx({
          provider,
          network,
          protocol,
          payer: await freshPayer(provider, contrib.actor),
          referenceScriptUtxo: refScriptUtxo,
          now: contribNow,
          live,
          refundTo: contrib.actor.address,
          units: contrib.units,
        });
        await signAndConfirm(provider, builtContrib.built, [contrib.actor.wallet], [
          contrib.actor.address,
          protocol.address,
        ]);
        live = await poll(
          () => getCampaign(campaignFetcher(provider), protocol, id),
          (c) => c !== null && c.utxo.input.txHash === builtContrib.txHash,
          `contribute ${contrib.actor.name} on ${args.title}`,
        ).then((c) => c!);
      }
      return live;
    }

    beforeAll(async () => {
      provider = new YaciProvider(indexerUrl, adminUrl);

      // Provision distinct wallets with multiple UTxOs (collateral + fees + capital).
      sponsor = await createFundedActor(provider, "sponsor", [
        "10",
        "1000",
        "1000",
        "1000",
      ]);
      developer = await createFundedActor(provider, "developer", ["10", "50"]);
      approver1 = await createFundedActor(provider, "approver1", ["10", "100", "100"]);
      approver2 = await createFundedActor(provider, "approver2", ["10", "100", "100"]);
      ana = await createFundedActor(provider, "ana", ["10", "1000", "1000"]);
      bruno = await createFundedActor(provider, "bruno", ["10", "1500", "1500"]);
      attacker = await createFundedActor(provider, "attacker", ["10", "200", "200"]);

      network = await resolveNetwork(
        {
          network: "preview",
          networkId: 0,
          provider: { kind: "yaci", url: indexerUrl, adminUrl },
          mnemonic: [],
        },
        provider,
      );

      // 1. Launch Settings with default rules (open=true, fee=200 bps = 2%, feeTo=sponsor).
      const initialRules = defaultRules(sponsor.address);
      const launch = await launchSettings({
        provider,
        wallet: sponsor.wallet,
        network,
        rules: initialRules,
        applyDelay: 0,
      });
      await signAndConfirm(provider, launch.built, [sponsor.wallet], [sponsor.address]);

      settings = new ProtocolSettings({
        provider,
        wallet: sponsor.wallet,
        network,
        deployment: launch.deployment,
      });
      expect((await settings.read()).rules).toEqual(initialRules);

      // 2. Parameterize campaign validator and publish its tokenless reference script.
      protocol = resolveCampaignProtocol({ settings: settings.ref, networkId: 0 });
      const publish = await buildPublishScriptTx({
        provider,
        network,
        protocol,
        payer: await freshPayer(provider, sponsor),
      });
      await signAndConfirm(provider, publish.built, [sponsor.wallet], [
        sponsor.address,
        protocol.address,
      ]);

      refScriptUtxo = await poll(
        () => findReferenceScript(provider, protocol),
        (u) => u !== null,
        "published campaign reference script",
      ).then((u) => u!);

      // 3. Create and fund Campaign 1 (1,000 ADA worked example: 25 Ana + 75 Bruno).
      camp1Live = await createAndFundCampaign({
        title: "Worked Example 1000 ADA",
        goal: 100,
        minimum: 5,
        fundingOffsetMs: 180_000,
        milestones: [
          { unitPrice: 3n * ADA, deadlineOffsetMs: 420_000 },
          { unitPrice: 7n * ADA, deadlineOffsetMs: 600_000 },
        ],
        contributions: [
          { actor: ana, units: 25 },
          { actor: bruno, units: 75 },
        ],
      });
      camp1Id = camp1Live.id;
      expect(camp1Live.lovelace).toBe(camp1Live.campaign.terms.reserve + 1000n * ADA);

      // 4. Create partially funded Campaign M under open=true, fee=200 for Attack 8.
      const campM = await createAndFundCampaign({
        title: "Settings Immunity Campaign",
        goal: 10,
        minimum: 5,
        fundingOffsetMs: 420_000,
        milestones: [{ unitPrice: 2n * ADA, deadlineOffsetMs: 600_000 }],
        contributions: [{ actor: ana, units: 5 }],
      });
      campMId = campM.id;
    }, 300_000);

    it("Attack 1: rejects sponsor rug-pull and 1-of-2 quorum bypass on Pay", async () => {
      const live = await refreshCampaign(camp1Id);
      const { terms } = live.campaign;
      const now = await chainTime(provider);
      const { invalidHereafter } = roundValidityInward(
        { until: Math.min(terms.milestones[0]!.deadline, now + 120_000) },
        network,
      );
      const evidence = "rug-pull-attempt";
      const transition = applyPayment(live.campaign, evidence);
      const remaining = live.lovelace - transition.split.total;

      // 1a. Sponsor + 1 of 2 approvers attempt to pay Milestone 1 without approver2.
      await submitAttackExpectScriptReject({
        label: "1a: Pay milestone 1 with only 1-of-2 approvers + sponsor",
        provider,
        network,
        payer: sponsor,
        signers: [sponsor, approver1],
        parts: [
          spend.plutus({
            utxo: live.utxo,
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: payRedeemer(evidence), exUnits: ATTACK_BUDGET },
          }),
          output({
            address: protocol.address,
            value: { lovelace: remaining, [live.unit]: 1n },
            datum: { type: "inline", data: campaignDatum(transition.campaign) },
          }),
          output({
            address: terms.developer,
            value: { lovelace: transition.split.developer },
          }),
          output({
            address: terms.feeTo,
            value: { lovelace: transition.split.fee },
          }),
          guard.pubKey({ keyHash: sponsor.keyHash }),
          guard.pubKey({ keyHash: approver1.keyHash }),
          validity({ invalidHereafter: invalidHereafter! }),
        ],
      });

      // 1b. Sponsor + 1 of 2 approvers attempt to burn token and drain full 1,000 ADA budget.
      await submitAttackExpectScriptReject({
        label: "1b: Sponsor + 1 approver drain entire 1000 ADA campaign budget",
        provider,
        network,
        payer: sponsor,
        signers: [sponsor, approver1],
        parts: [
          spend.plutus({
            utxo: live.utxo,
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: payRedeemer("drain-all"), exUnits: ATTACK_BUDGET },
          }),
          mint.plutus({
            policyId: protocol.policyId,
            assets: { [live.id]: -1n },
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: closeMintRedeemer(), exUnits: ATTACK_BUDGET },
          }),
          output({
            address: sponsor.address,
            value: { lovelace: live.lovelace },
          }),
          guard.pubKey({ keyHash: sponsor.keyHash }),
          guard.pubKey({ keyHash: approver1.keyHash }),
          validity({ invalidHereafter: invalidHereafter! }),
        ],
      });

      await expectCampaignIntact(provider, protocol, live);
    }, 120_000);

    it("Attack 2: rejects double-satisfaction spending two live campaigns with one shared payout", async () => {
      // Create two identical funded 2-milestone campaigns (no mint/burn so Rule 8 is isolated).
      const campA = await createAndFundCampaign({
        title: "DoubleSat Campaign A",
        goal: 10,
        minimum: 5,
        fundingOffsetMs: 180_000,
        milestones: [
          { unitPrice: 2n * ADA, deadlineOffsetMs: 420_000 },
          { unitPrice: 2n * ADA, deadlineOffsetMs: 600_000 },
        ],
        contributions: [{ actor: ana, units: 10 }],
      });
      const campB = await createAndFundCampaign({
        title: "DoubleSat Campaign B",
        goal: 10,
        minimum: 5,
        fundingOffsetMs: 180_000,
        milestones: [
          { unitPrice: 2n * ADA, deadlineOffsetMs: 420_000 },
          { unitPrice: 2n * ADA, deadlineOffsetMs: 600_000 },
        ],
        contributions: [{ actor: bruno, units: 10 }],
      });

      const evidence = "shared-delivery";
      const transA = applyPayment(campA.campaign, evidence);
      const transB = applyPayment(campB.campaign, evidence);
      expect(transA.split.fee).toBe(0n); // 2% of 20 ADA = 0.4 ADA < 2 ADA -> fee 0
      const now = await chainTime(provider);
      const earliestDeadline = Math.min(
        campA.campaign.terms.milestones[0]!.deadline,
        campB.campaign.terms.milestones[0]!.deadline,
      );
      const { invalidHereafter } = roundValidityInward(
        { until: Math.min(earliestDeadline, now + 120_000) },
        network,
      );

      // Spend BOTH Campaign A and Campaign B in one tx sharing ONE 20 ADA developer payout,
      // attempting to pocket the second campaign's 20 ADA as payer change.
      await submitAttackExpectScriptReject({
        label: "2: Double-satisfaction spending 2 campaigns sharing 1 developer payout",
        provider,
        network,
        payer: attacker,
        signers: [attacker, approver1, approver2],
        parts: [
          spend.plutus({
            utxo: campA.utxo,
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: payRedeemer(evidence), exUnits: ATTACK_BUDGET },
          }),
          spend.plutus({
            utxo: campB.utxo,
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: payRedeemer(evidence), exUnits: ATTACK_BUDGET },
          }),
          // Output 0: continuing Campaign A
          output({
            address: protocol.address,
            value: { lovelace: campA.lovelace - transA.split.total, [campA.unit]: 1n },
            datum: { type: "inline", data: campaignDatum(transA.campaign) },
          }),
          // Output 1: ONE shared developer payout (20 ADA instead of 40 ADA)
          output({
            address: developer.address,
            value: { lovelace: transA.split.developer },
          }),
          // Output 2: continuing Campaign B (attacker tries to keep Campaign B's 20 ADA in change)
          output({
            address: protocol.address,
            value: { lovelace: campB.lovelace - transB.split.total, [campB.unit]: 1n },
            datum: { type: "inline", data: campaignDatum(transB.campaign) },
          }),
          guard.pubKey({ keyHash: approver1.keyHash }),
          guard.pubKey({ keyHash: approver2.keyHash }),
          validity({ invalidHereafter: invalidHereafter! }),
        ],
      });

      await expectCampaignIntact(provider, protocol, campA);
      await expectCampaignIntact(provider, protocol, campB);
    }, 180_000);

    it("Attack 3: rejects protocol fee evasion and 1-lovelace fee skim on Pay", async () => {
      const live = await refreshCampaign(camp1Id);
      const { terms } = live.campaign;
      const now = await chainTime(provider);
      const { invalidHereafter } = roundValidityInward(
        { until: Math.min(terms.milestones[0]!.deadline, now + 120_000) },
        network,
      );
      const evidence = "fee-evasion-attempt";
      const transition = applyPayment(live.campaign, evidence);
      const remaining = live.lovelace - transition.split.total;
      expect(transition.split.total).toBe(300n * ADA);
      expect(transition.split.fee).toBe(6n * ADA);
      expect(transition.split.developer).toBe(294n * ADA);

      // 3a. 2-of-2 approvers give developer full 300 ADA and omit the 6 ADA protocol fee output.
      await submitAttackExpectScriptReject({
        label: "3a: Pay milestone 1 omitting 6 ADA protocol fee output",
        provider,
        network,
        payer: approver1,
        signers: [approver1, approver2],
        parts: [
          spend.plutus({
            utxo: live.utxo,
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: payRedeemer(evidence), exUnits: ATTACK_BUDGET },
          }),
          output({
            address: protocol.address,
            value: { lovelace: remaining, [live.unit]: 1n },
            datum: { type: "inline", data: campaignDatum(transition.campaign) },
          }),
          output({
            address: terms.developer,
            value: { lovelace: 300n * ADA },
          }),
          guard.pubKey({ keyHash: approver1.keyHash }),
          guard.pubKey({ keyHash: approver2.keyHash }),
          validity({ invalidHereafter: invalidHereafter! }),
        ],
      });

      // 3b. 2-of-2 approvers underpay fee_to by exactly 1 lovelace (5,999,999 instead of 6,000,000).
      await submitAttackExpectScriptReject({
        label: "3b: Pay milestone 1 underpaying protocol fee_to by 1 lovelace",
        provider,
        network,
        payer: approver1,
        signers: [approver1, approver2],
        parts: [
          spend.plutus({
            utxo: live.utxo,
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: payRedeemer(evidence), exUnits: ATTACK_BUDGET },
          }),
          output({
            address: protocol.address,
            value: { lovelace: remaining, [live.unit]: 1n },
            datum: { type: "inline", data: campaignDatum(transition.campaign) },
          }),
          output({
            address: terms.developer,
            value: { lovelace: transition.split.developer },
          }),
          output({
            address: terms.feeTo,
            value: { lovelace: transition.split.fee - 1n },
          }),
          guard.pubKey({ keyHash: approver1.keyHash }),
          guard.pubKey({ keyHash: approver2.keyHash }),
          validity({ invalidHereafter: invalidHereafter! }),
        ],
      });

      await expectCampaignIntact(provider, protocol, live);
    }, 120_000);

    it("Attack 4: rejects payout datum smuggling on developer output", async () => {
      const live = await refreshCampaign(camp1Id);
      const { terms } = live.campaign;
      const now = await chainTime(provider);
      const { invalidHereafter } = roundValidityInward(
        { until: Math.min(terms.milestones[0]!.deadline, now + 120_000) },
        network,
      );
      const evidence = "smuggled-datum";
      const transition = applyPayment(live.campaign, evidence);
      const remaining = live.lovelace - transition.split.total;

      // Exact right amounts & 2-of-2 approvers, but Output 1 carries an inline datum.
      await submitAttackExpectScriptReject({
        label: "4: Pay milestone 1 smuggling an inline datum onto developer payout",
        provider,
        network,
        payer: approver1,
        signers: [approver1, approver2],
        parts: [
          spend.plutus({
            utxo: live.utxo,
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: payRedeemer(evidence), exUnits: ATTACK_BUDGET },
          }),
          output({
            address: protocol.address,
            value: { lovelace: remaining, [live.unit]: 1n },
            datum: { type: "inline", data: campaignDatum(transition.campaign) },
          }),
          output({
            address: terms.developer,
            value: { lovelace: transition.split.developer },
            datum: { type: "inline", data: mConStr0([]) },
          }),
          output({
            address: terms.feeTo,
            value: { lovelace: transition.split.fee },
          }),
          guard.pubKey({ keyHash: approver1.keyHash }),
          guard.pubKey({ keyHash: approver2.keyHash }),
          validity({ invalidHereafter: invalidHereafter! }),
        ],
      });

      await expectCampaignIntact(provider, protocol, live);
    }, 120_000);

    it("Attack 5: rejects duplicate evidence replay on Milestone 2 after paying Milestone 1", async () => {
      const liveBefore = await refreshCampaign(camp1Id);

      // Step 1: Honestly pay Milestone 1 with "h1-report" via buildPayTx + cosign.
      const pay1 = await buildPayTx({
        provider,
        network,
        protocol,
        payer: await freshPayer(provider, approver1),
        referenceScriptUtxo: refScriptUtxo,
        live: liveBefore,
        evidence: "h1-report",
        approvers: [approver1.keyHash, approver2.keyHash],
      });
      await pay1.built.sign({ signers: [approver1.wallet, approver2.wallet] });
      expect(pay1.built.missing).toHaveLength(0);
      await pay1.built.submit();
      await waitForTx(provider, pay1.txHash, protocol.address);
      await waitForTx(provider, pay1.txHash, approver1.address);

      const liveAfterM1 = await poll(
        () => getCampaign(campaignFetcher(provider), protocol, camp1Id),
        (c) => c !== null && c.campaign.evidence.length === 1,
        "campaign 1 after milestone 1 pay",
      ).then((c) => c!);
      expect(liveAfterM1.campaign.evidence).toEqual(["h1-report"]);
      expect(liveAfterM1.lovelace).toBe(liveAfterM1.campaign.terms.reserve + 700n * ADA);

      // Step 2: Attempt to pay Milestone 2 replaying the exact same "h1-report" evidence.
      const { terms } = liveAfterM1.campaign;
      const now = await chainTime(provider);
      const { invalidHereafter } = roundValidityInward(
        { until: Math.min(terms.milestones[1]!.deadline, now + 120_000) },
        network,
      );
      const m2Total = 700n * ADA;
      const m2Fee = (m2Total * 200n) / 10_000n; // 14 ADA
      const m2Dev = m2Total - m2Fee; // 686 ADA

      await submitAttackExpectScriptReject({
        label: "5: Pay milestone 2 replaying duplicate evidence h1-report",
        provider,
        network,
        payer: approver1,
        signers: [approver1, approver2],
        parts: [
          spend.plutus({
            utxo: liveAfterM1.utxo,
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: payRedeemer("h1-report"), exUnits: ATTACK_BUDGET },
          }),
          mint.plutus({
            policyId: protocol.policyId,
            assets: { [liveAfterM1.id]: -1n },
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: closeMintRedeemer(), exUnits: ATTACK_BUDGET },
          }),
          // Output 0: sponsor reserve
          output({ address: terms.sponsor, value: { lovelace: terms.reserve } }),
          // Output 1: developer net payout
          output({ address: terms.developer, value: { lovelace: m2Dev } }),
          // Output 2: protocol fee
          output({ address: terms.feeTo, value: { lovelace: m2Fee } }),
          guard.pubKey({ keyHash: approver1.keyHash }),
          guard.pubKey({ keyHash: approver2.keyHash }),
          validity({ invalidHereafter: invalidHereafter! }),
        ],
      });

      await expectCampaignIntact(provider, protocol, liveAfterM1);
    }, 180_000);

    it("Attack 6: rejects premature, redirected, swapped, and reserve-stealing Refunds, then honest 3rd party succeeds", async () => {
      // Short funding deadline so premature attack runs before it and due attacks right after.
      const campR = await createAndFundCampaign({
        title: "Refund Attack Campaign",
        goal: 10,
        minimum: 2,
        fundingOffsetMs: 40_000,
        txTtlMs: 12_000,
        milestones: [{ unitPrice: 2n * ADA, deadlineOffsetMs: 300_000 }],
        contributions: [
          { actor: ana, units: 4 },
          { actor: bruno, units: 4 },
        ],
      });
      const { terms } = campR.campaign;
      const fundingDeadline = terms.fundingDeadline;
      const refundRate = 2n * ADA;
      const anaRefund = 4n * refundRate; // 8 ADA
      const brunoRefund = 4n * refundRate; // 8 ADA

      // 6a. Premature Refund before fundingDeadline without approvers.
      const nowBefore = await chainTime(provider);
      expect(nowBefore).toBeLessThan(fundingDeadline - 2_000);
      const earlyRange = roundValidityInward(
        { from: nowBefore - 1_000, until: fundingDeadline - 1_000 },
        network,
      );

      await submitAttackExpectScriptReject({
        label: "6a: Premature Refund before fundingDeadline without approvers",
        provider,
        network,
        payer: attacker,
        signers: [attacker],
        parts: [
          spend.plutus({
            utxo: campR.utxo,
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: refundRedeemer(), exUnits: ATTACK_BUDGET },
          }),
          mint.plutus({
            policyId: protocol.policyId,
            assets: { [campR.id]: -1n },
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: closeMintRedeemer(), exUnits: ATTACK_BUDGET },
          }),
          output({ address: terms.sponsor, value: { lovelace: terms.reserve } }),
          output({ address: ana.address, value: { lovelace: anaRefund } }),
          output({ address: bruno.address, value: { lovelace: brunoRefund } }),
          validity({
            invalidBefore: earlyRange.invalidBefore!,
            invalidHereafter: earlyRange.invalidHereafter!,
          }),
        ],
      });
      await expectCampaignIntact(provider, protocol, campR);

      // Wait until fundingDeadline has passed on-chain so refund is genuinely due.
      await waitUntil(provider, fundingDeadline + 2_000);
      const nowAfter = await chainTime(provider);
      const dueRange = roundValidityInward(
        { from: fundingDeadline, until: nowAfter + 120_000 },
        network,
      );

      // 6b. Redirect Bruno's refund payout to attacker's address.
      await submitAttackExpectScriptReject({
        label: "6b: Due Refund redirecting Bruno's payout to attacker",
        provider,
        network,
        payer: attacker,
        signers: [attacker],
        parts: [
          spend.plutus({
            utxo: campR.utxo,
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: refundRedeemer(), exUnits: ATTACK_BUDGET },
          }),
          mint.plutus({
            policyId: protocol.policyId,
            assets: { [campR.id]: -1n },
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: closeMintRedeemer(), exUnits: ATTACK_BUDGET },
          }),
          output({ address: terms.sponsor, value: { lovelace: terms.reserve } }),
          output({ address: ana.address, value: { lovelace: anaRefund } }),
          output({ address: attacker.address, value: { lovelace: brunoRefund } }),
          validity({
            invalidBefore: dueRange.invalidBefore!,
            invalidHereafter: dueRange.invalidHereafter!,
          }),
        ],
      });

      // 6c. Swap Ana and Bruno refund output positions (violates Rule 21 ordering).
      await submitAttackExpectScriptReject({
        label: "6c: Due Refund swapping Ana and Bruno output order",
        provider,
        network,
        payer: attacker,
        signers: [attacker],
        parts: [
          spend.plutus({
            utxo: campR.utxo,
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: refundRedeemer(), exUnits: ATTACK_BUDGET },
          }),
          mint.plutus({
            policyId: protocol.policyId,
            assets: { [campR.id]: -1n },
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: closeMintRedeemer(), exUnits: ATTACK_BUDGET },
          }),
          output({ address: terms.sponsor, value: { lovelace: terms.reserve } }),
          output({ address: bruno.address, value: { lovelace: brunoRefund } }),
          output({ address: ana.address, value: { lovelace: anaRefund } }),
          validity({
            invalidBefore: dueRange.invalidBefore!,
            invalidHereafter: dueRange.invalidHereafter!,
          }),
        ],
      });

      // 6d. Steal sponsor's reserve at Output 0.
      await submitAttackExpectScriptReject({
        label: "6d: Due Refund stealing sponsor reserve at Output 0",
        provider,
        network,
        payer: attacker,
        signers: [attacker],
        parts: [
          spend.plutus({
            utxo: campR.utxo,
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: refundRedeemer(), exUnits: ATTACK_BUDGET },
          }),
          mint.plutus({
            policyId: protocol.policyId,
            assets: { [campR.id]: -1n },
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: closeMintRedeemer(), exUnits: ATTACK_BUDGET },
          }),
          output({ address: attacker.address, value: { lovelace: terms.reserve } }),
          output({ address: ana.address, value: { lovelace: anaRefund } }),
          output({ address: bruno.address, value: { lovelace: brunoRefund } }),
          validity({
            invalidBefore: dueRange.invalidBefore!,
            invalidHereafter: dueRange.invalidHereafter!,
          }),
        ],
      });

      await expectCampaignIntact(provider, protocol, campR);

      // Recovery: honest unrelated 3rd party executes valid public due Refund -> SUCCEEDS!
      const honestRefund = await buildRefundTx({
        provider,
        network,
        protocol,
        payer: await freshPayer(provider, attacker),
        referenceScriptUtxo: refScriptUtxo,
        live: campR,
      });
      await signAndConfirm(provider, honestRefund.built, [attacker.wallet], [
        attacker.address,
        ana.address,
        bruno.address,
        sponsor.address,
      ]);

      await poll(
        () => getCampaign(campaignFetcher(provider), protocol, campR.id),
        (c) => c === null,
        "campaign R closed after honest refund",
      );
      expect(await getCampaign(campaignFetcher(provider), protocol, campR.id)).toBeNull();
    }, 240_000);

    it("Attack 7: rejects theft of the tokenless reference script UTxO at campaignAddress", async () => {
      // 7a. Try to spend the actual published reference-script UTxO (no token, no datum).
      // Must pass inline script bytes because Cardano forbids spending & referencing the same UTxO.
      const refLovelace = BigInt(
        refScriptUtxo.output.amount.find((a) => a.unit === "lovelace")!.quantity,
      );
      await submitAttackExpectScriptReject({
        label: "7a: Steal published tokenless reference script UTxO",
        provider,
        network,
        payer: attacker,
        signers: [attacker],
        parts: [
          spend.plutus({
            utxo: refScriptUtxo,
            datum: "none",
            script: { code: protocol.scriptCbor, version: LANGUAGE_VERSION },
            redeemer: { data: refundRedeemer(), exUnits: ATTACK_BUDGET },
          }),
          output({
            address: attacker.address,
            value: { lovelace: refLovelace },
          }),
        ],
      });

      // 7b. Send a tokenless UTxO WITH a valid inline Campaign datum to campaignAddress
      // and verify Rule 7 still rejects spending it because it holds no campaign token.
      const now = await chainTime(provider);
      const fakeCamp: Campaign = {
        terms: {
          title: "Fake Tokenless Box",
          brief: "No campaign token inside.",
          developer: developer.address,
          sponsor: attacker.address,
          reserve: 5n * ADA,
          approvers: [attacker.keyHash],
          quorum: 1,
          goal: 10,
          minimum: 1,
          fundingDeadline: now - 10_000,
          milestones: [{ unitPrice: 2n * ADA, deadline: now + 60_000 }],
          fee: 200,
          feeTo: sponsor.address,
        },
        positions: [],
        evidence: [],
      };
      const seedBuilder = new TxBuilder({ network, provider });
      const lockFake = await seedBuilder.build(
        [
          output({
            address: protocol.address,
            value: { lovelace: 5n * ADA },
            datum: { type: "inline", data: campaignDatum(fakeCamp) },
          }),
        ],
        { payer: await freshPayer(provider, attacker) },
      );
      await signAndConfirm(provider, lockFake, [attacker.wallet], [
        attacker.address,
        protocol.address,
      ]);

      const fakeUtxo = await poll(
        async () =>
          (await provider.fetchAddressUTxOs(protocol.address)).find(
            (u) => u.input.txHash === lockFake.txHash,
          ),
        (u) => u !== undefined,
        "fake tokenless datum UTxO at campaign address",
      ).then((u) => u!);

      const validRange = roundValidityInward(
        { from: fakeCamp.terms.fundingDeadline, until: now + 120_000 },
        network,
      );
      await submitAttackExpectScriptReject({
        label: "7b: Spend tokenless UTxO carrying valid Campaign datum (Rule 7)",
        provider,
        network,
        payer: attacker,
        signers: [attacker],
        parts: [
          spend.plutus({
            utxo: fakeUtxo,
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: refundRedeemer(), exUnits: ATTACK_BUDGET },
          }),
          output({
            address: attacker.address,
            value: { lovelace: 5n * ADA },
          }),
          guard.pubKey({ keyHash: attacker.keyHash }),
          validity({
            invalidBefore: validRange.invalidBefore!,
            invalidHereafter: validRange.invalidHereafter!,
          }),
        ],
      });

      // Reference script UTxO remains untouched and discoverable.
      const stillRef = await findReferenceScript(provider, protocol);
      expect(stillRef?.input).toEqual(refScriptUtxo.input);
    }, 180_000);

    it("Attack 8: enforces Settings-mutation immunity (Invariant 4) and blocks new Create under closed Settings", async () => {
      // 1. Propose and apply Settings mutation: open = false, fee = 500 (5%), minQuorum = 3.
      const closedHighFeeRules: Rules = {
        open: false,
        minQuorum: 3,
        maxContributors: 5,
        fee: 500,
        feeTo: sponsor.address,
      };
      const proposal = await settings.propose(closedHighFeeRules, 15_000);
      await signAndConfirm(provider, proposal.built, [sponsor.wallet], [sponsor.address]);

      await waitUntil(provider, proposal.applyAfter + 1_000);
      const applyTx = await settings.apply();
      await signAndConfirm(provider, applyTx, [sponsor.wallet], [sponsor.address]);
      expect(await settings.read()).toEqual({ rules: closedHighFeeRules, pending: null });

      // 2. Raw Create under closed Settings (open = false) -> REJECTED BY SCRIPT!
      const closedSettingsUtxo = await findSettingsUtxo(provider, settings.ref);
      expect(closedSettingsUtxo).toBeDefined();

      const now = await chainTime(provider);
      const sponsorSnapshot = await freshPayer(provider, sponsor);
      const seedUtxo = sponsorSnapshot.utxos.find(
        (u) => u.output.amount.length === 1 && BigInt(u.output.amount[0]!.quantity) > 20n * ADA,
      )!;
      const newTokenName = campaignTokenName(seedUtxo.input);
      const newUnit = protocol.policyId + newTokenName;

      const blockedTerms: Terms = {
        title: "Blocked Under Closed Settings",
        brief: "Should be rejected by campaign.mint because rules.open is false.",
        developer: developer.address,
        sponsor: sponsor.address,
        reserve: 5n * ADA,
        approvers: [approver1.keyHash, approver2.keyHash, attacker.keyHash],
        quorum: 3,
        goal: 10,
        minimum: 2,
        fundingDeadline: now + 120_000,
        milestones: [{ unitPrice: 2n * ADA, deadline: now + 240_000 }],
        fee: 500,
        feeTo: sponsor.address,
      };
      const blockedCampaign: Campaign = {
        terms: blockedTerms,
        positions: [],
        evidence: [],
      };
      const cfg = networkConfig(network);
      const startSlot = slotAt(cfg, now, "down");
      const endSlot = slotAt(cfg, now + 60_000, "down");

      await submitAttackExpectScriptReject({
        label: "8: Create campaign while Settings.open === false",
        provider,
        network,
        payer: sponsor,
        signers: [sponsor],
        parts: [
          spend.pubKey({ utxo: seedUtxo }),
          referenceInput({ utxo: closedSettingsUtxo! }),
          mint.plutus({
            policyId: protocol.policyId,
            assets: { [newTokenName]: 1n },
            script: { reference: refScriptUtxo, version: LANGUAGE_VERSION },
            redeemer: { data: createMintRedeemer(seedUtxo.input), exUnits: ATTACK_BUDGET },
          }),
          output({
            address: protocol.address,
            value: { lovelace: blockedTerms.reserve, [newUnit]: 1n },
            datum: { type: "inline", data: campaignDatum(blockedCampaign) },
          }),
          guard.pubKey({ keyHash: sponsor.keyHash }),
          validity({ invalidBefore: startSlot, invalidHereafter: endSlot }),
        ],
      });
      expect(await getCampaign(campaignFetcher(provider), protocol, newTokenName)).toBeNull();

      // 3. Existing Campaign M STILL completes Contribute without touching Settings.
      const campMBefore = await refreshCampaign(campMId);
      const contribM = await buildContributeTx({
        provider,
        network,
        protocol,
        payer: await freshPayer(provider, bruno),
        referenceScriptUtxo: refScriptUtxo,
        live: campMBefore,
        refundTo: bruno.address,
        units: 5,
      });
      await signAndConfirm(provider, contribM.built, [bruno.wallet], [
        bruno.address,
        protocol.address,
      ]);
      const campMAfterContrib = await poll(
        () => getCampaign(campaignFetcher(provider), protocol, campMId),
        (c) => c !== null && c.utxo.input.txHash === contribM.txHash,
        "campaign M funded after settings closed",
      ).then((c) => c!);
      expect(campMAfterContrib.lovelace).toBe(campaignBalance(campMAfterContrib.campaign));

      // 4. Existing Campaign 1 STILL completes Milestone 2 Pay at the ORIGINAL 2% fee
      //    (14 ADA fee, 686 ADA developer — NOT the new 5% fee!) without touching Settings.
      const camp1BeforeM2 = await refreshCampaign(camp1Id);
      expect(camp1BeforeM2.campaign.terms.fee).toBe(200);
      const payM2 = await buildPayTx({
        provider,
        network,
        protocol,
        payer: await freshPayer(provider, approver1),
        referenceScriptUtxo: refScriptUtxo,
        live: camp1BeforeM2,
        evidence: "h2-final-report",
        approvers: [approver1.keyHash, approver2.keyHash],
      });
      expect(payM2.summary.recipients).toEqual([
        { role: "sponsor", address: sponsor.address, lovelace: camp1BeforeM2.campaign.terms.reserve },
        { role: "developer", address: developer.address, lovelace: 686n * ADA },
        { role: "protocolFee", address: sponsor.address, lovelace: 14n * ADA },
      ]);
      await signAndConfirm(provider, payM2.built, [approver1.wallet, approver2.wallet], [
        approver1.address,
        developer.address,
        sponsor.address,
      ]);
      await poll(
        () => getCampaign(campaignFetcher(provider), protocol, camp1Id),
        (c) => c === null,
        "campaign 1 closed after milestone 2 pay at original 2% fee",
      );

      // 5. Existing Campaign M STILL completes Refund without touching Settings.
      const refundM = await buildRefundTx({
        provider,
        network,
        protocol,
        payer: await freshPayer(provider, approver1),
        referenceScriptUtxo: refScriptUtxo,
        live: campMAfterContrib,
        approvers: [approver1.keyHash, approver2.keyHash],
      });
      await signAndConfirm(provider, refundM.built, [approver1.wallet, approver2.wallet], [
        approver1.address,
        ana.address,
        bruno.address,
        sponsor.address,
      ]);
      await poll(
        () => getCampaign(campaignFetcher(provider), protocol, campMId),
        (c) => c === null,
        "campaign M closed via refund after settings closed",
      );
    }, 240_000);
  },
);
