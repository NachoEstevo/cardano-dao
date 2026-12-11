// Devnet test harness pattern adapted from cardano-init v0.6.1 (Apache-2.0, src/contract.integration.test.ts).
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { config as loadDotenv } from "dotenv";
import {
  deserializeAddress,
  MeshWallet,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { bundledBlueprint } from "./blueprint.js";
import { LOVELACE_PER_ADA } from "./campaign.js";
import { decodeCosignEnvelope } from "./cosign.js";
import { sameAddress } from "./datum.js";
import { loadDeployment, waitUntil } from "./node.js";
import {
  findReferenceScript,
  getCampaign,
  hasCampaignValidator,
  resolveCampaignProtocol,
} from "./protocol.js";
import { chainTime, settingsRefFor } from "./settings.js";

// End-to-end live CLI verification against a Yaci DevKit devnet.
// Spawns the real CLI entrypoint (dist/cli.js when up to date, else tsx
// src/cli.ts) as isolated child processes in a temporary directory so the
// repository working tree is never touched:
//   1. `deploy` launches Settings + publishes reference script (no mnemonic leak).
//   2. 2nd `deploy` is strictly idempotent (zero new transactions submitted).
//   3. `status` runs without MNEMONIC and reports live Rules + reference script.
//   4. `create` creates a live campaign; `campaigns` + `campaign <id>` run
//      without MNEMONIC and report funding, deadlines, and payout/refund tables.
//   5. `contribute` x2 (Ana 25 u, Bruno 75 u) funds the campaign to 100/100.
//   6. `pay --out` (Approver 1) -> `sign --out` (Approver 2 with 0 UTxOs,
//      verified via the strict inspection) -> `submit` (no MNEMONIC) pays exact
//      294 ADA to developer + 6 ADA protocol fee; tampered `is_valid = false`
//      payload is rejected by `sign`.
//   7. Wait past M2 deadline -> `refund` by an unrelated 3rd party returns
//      exact 175 ADA to Ana, 525 ADA to Bruno, and reserve to sponsor.
//   8. `campaign <id>` afterward cleanly exits non-zero reporting closed/not found.
//
// Gated on INDEXER_URL (devnet) AND presence of `campaign` in bundledBlueprint.

for (const path of ["../.env.local", "../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasCampaignValidator(bundledBlueprint);

const ADA = LOVELACE_PER_ADA;
const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST_CLI = join(PACKAGE_ROOT, "dist", "cli.js");
const DIST_BLUEPRINT = join(PACKAGE_ROOT, "dist", "blueprint.generated.js");
const SRC_BLUEPRINT = join(PACKAGE_ROOT, "src", "blueprint.generated.ts");
const SRC_CLI = join(PACKAGE_ROOT, "src", "cli.ts");
const TSX_CLI = join(PACKAGE_ROOT, "node_modules", "tsx", "dist", "cli.mjs");

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type CliActor = {
  mnemonic: string;
  address: string;
  keyHash: string;
};

type CliRunResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

function resolveCliEntrypoint(): string[] {
  if (
    existsSync(DIST_CLI) &&
    existsSync(DIST_BLUEPRINT) &&
    (!existsSync(SRC_BLUEPRINT) ||
      statSync(DIST_BLUEPRINT).mtimeMs >= statSync(SRC_BLUEPRINT).mtimeMs)
  ) {
    return [DIST_CLI];
  }
  return [TSX_CLI, SRC_CLI];
}

async function createCliActor(
  provider: YaciProvider,
  topupsAda: string[],
): Promise<CliActor> {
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
  if (topupsAda.length > 0) {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const utxos = await provider.fetchAddressUTxOs(address);
      if (utxos.length >= topupsAda.length) break;
      await wait(1000);
    }
  }
  return { mnemonic: words.join(" "), address, keyHash };
}

function runCli(
  workDir: string,
  args: readonly string[],
  options: { mnemonic?: string } = {},
): Promise<CliRunResult> {
  const entrypoint = resolveCliEntrypoint();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CARDANO_NETWORK: "preprod",
    INDEXER_URL: indexerUrl,
    YACI_ADMIN_URL: adminUrl,
  };
  delete env.DEMETER_API_KEY;
  if (options.mnemonic !== undefined) {
    env.MNEMONIC = options.mnemonic;
  } else {
    delete env.MNEMONIC;
  }

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...entrypoint, ...args], {
      cwd: workDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf-8");
    child.stderr.setEncoding("utf-8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ exitCode: code ?? -1, stdout, stderr });
    });
  });
}

function assertNoMnemonicLeak(res: CliRunResult, mnemonic: string): void {
  const combined = `${res.stdout}\n${res.stderr}`;
  expect(combined).not.toContain(mnemonic);
  const firstFour = mnemonic.split(/\s+/).slice(0, 4).join(" ");
  expect(combined).not.toContain(firstFour);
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

function flipTxIsValidToFalse(cborHex: string): string {
  const lower = cborHex.toLowerCase();
  if (!lower.endsWith("f5f6")) {
    throw new Error("Expected CBOR transaction ending with is_valid=true and null aux_data");
  }
  return `${lower.slice(0, -4)}f4f6`;
}

(canRun ? describe : describe.skip)("Cardao Build CLI live on Yaci devnet", () => {
  it("runs deploy (idempotent 2x), status, create, campaigns, contribute, cosigned pay/sign/submit, and public refund", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const workDir = mkdtempSync(join(tmpdir(), "cardao-cli-e2e-"));

    try {
      // Deployer starts empty to exercise CLI auto-funding on Yaci devnet.
      // Approver 2 also starts with 0 UTxOs to prove pure cosigning needs no ADA.
      const deployer = await createCliActor(provider, []);
      const sponsor = await createCliActor(provider, ["10", "5000"]);
      const developer = await createCliActor(provider, []);
      const feeRecipient = await createCliActor(provider, []);
      const ana = await createCliActor(provider, ["10", "1000"]);
      const bruno = await createCliActor(provider, ["10", "2000"]);
      const approver1 = await createCliActor(provider, ["10", "500"]);
      const approver2 = await createCliActor(provider, []);
      const approver3 = await createCliActor(provider, []);
      const bystander = await createCliActor(provider, ["10", "500"]);

      // 1. Deploy Settings + publish reference script.
      const deployArgs = [
        "deploy",
        "--fee",
        "200",
        "--min-quorum",
        "2",
        "--max-contributors",
        "50",
        "--fee-to",
        feeRecipient.address,
        "--yes",
      ];
      const deploy1 = await runCli(workDir, deployArgs, {
        mnemonic: deployer.mnemonic,
      });
      expect(deploy1.exitCode, `deploy #1 stderr: ${deploy1.stderr}`).toBe(0);
      assertNoMnemonicLeak(deploy1, deployer.mnemonic);
      expect(deploy1.stdout).toContain(
        "Deploy complete (Settings launched, reference script published).",
      );
      expect(deploy1.stdout).toContain("| `settings_typed` (Protocol Rules) |");
      expect(deploy1.stdout).toContain("| `campaign` (mint + spend) |");

      const settingsFile = join(workDir, "settings.json");
      expect(existsSync(settingsFile)).toBe(true);
      const deployment = loadDeployment(settingsFile)!;
      expect(deployment).not.toBeNull();
      const settingsRef = settingsRefFor(deployment, 0);
      const protocol = resolveCampaignProtocol({
        settings: settingsRef,
        networkId: 0,
      });

      const refAfter1 = await findReferenceScript(provider, protocol);
      expect(refAfter1).not.toBeNull();

      // 2. Second deploy MUST be strictly idempotent (zero new transactions).
      const deploy2 = await runCli(workDir, deployArgs, {
        mnemonic: deployer.mnemonic,
      });
      expect(deploy2.exitCode, `deploy #2 stderr: ${deploy2.stderr}`).toBe(0);
      assertNoMnemonicLeak(deploy2, deployer.mnemonic);
      expect(deploy2.stdout).toContain("Settings already live at");
      expect(deploy2.stdout).toContain("Reference script already published at");
      expect(deploy2.stdout).toContain(
        "Deploy complete (Settings reused, reference script reused).",
      );
      expect(deploy2.stdout).not.toContain("Submitted ");

      const refUtxos = await provider.fetchAddressUTxOs(protocol.address);
      expect(refUtxos).toHaveLength(1);

      // 3. `status` works WITHOUT MNEMONIC and reports live Rules + reference script.
      const statusRes = await runCli(workDir, ["status"]);
      expect(statusRes.exitCode, `status stderr: ${statusRes.stderr}`).toBe(0);
      expect(statusRes.stdout).toContain("Wallet:           not configured (read-only mode");
      expect(statusRes.stdout).toContain(
        `Settings rules:   open=true minQuorum=2 maxContributors=50 fee=2% (200 bps) feeTo=${feeRecipient.address}`,
      );
      expect(statusRes.stdout).toContain(
        `Reference script: published at ${refAfter1!.input.txHash}#${refAfter1!.input.outputIndex}`,
      );

      // 4. `create` a worked-example campaign from a temp terms JSON file.
      const nowMs = await chainTime(provider);
      const fundingDeadline = nowMs + 60_000;
      const m1Deadline = nowMs + 100_000;
      const m2Deadline = nowMs + 115_000;

      const termsPath = join(workDir, "terms.json");
      writeFileSync(
        termsPath,
        JSON.stringify(
          {
            title: "CLI E2E Epoch Reports",
            brief: "End-to-end live CLI verification on Yaci devnet.",
            developer: developer.address,
            sponsor: sponsor.address,
            approvers: [approver1.keyHash, approver2.keyHash, approver3.keyHash],
            quorum: 2,
            goal: 100,
            minimum: 2,
            fundingDeadline,
            milestones: [
              { unitPriceLovelace: (3n * ADA).toString(), deadline: m1Deadline },
              { unitPriceLovelace: (7n * ADA).toString(), deadline: m2Deadline },
            ],
          },
          null,
          2,
        ),
      );

      const createRes = await runCli(workDir, ["create", termsPath, "--yes"], {
        mnemonic: sponsor.mnemonic,
      });
      expect(createRes.exitCode, `create stderr: ${createRes.stderr}`).toBe(0);
      assertNoMnemonicLeak(createRes, sponsor.mnemonic);
      expect(createRes.stdout).toContain("Campaign created!");
      const idMatch = createRes.stdout.match(/ID:\s+([0-9a-f]{64})/i);
      expect(idMatch).not.toBeNull();
      const campaignId = idMatch![1]!.toLowerCase();

      const liveCreated = await getCampaign(provider, protocol, campaignId);
      expect(liveCreated).not.toBeNull();
      const expectedReserve = liveCreated!.campaign.terms.reserve;

      // Read-only `campaigns` and `campaign <id>` WITHOUT MNEMONIC.
      const listRes = await runCli(workDir, ["campaigns"]);
      expect(listRes.exitCode, `campaigns stderr: ${listRes.stderr}`).toBe(0);
      expect(listRes.stdout).toContain(campaignId);
      expect(listRes.stdout).toContain("CLI E2E Epoch Reports");
      expect(listRes.stdout).toContain("0/100 units");

      const showInitial = await runCli(workDir, ["campaign", campaignId]);
      expect(showInitial.exitCode, `campaign stderr: ${showInitial.stderr}`).toBe(0);
      expect(showInitial.stdout).toContain("0/100 sold (100 left, minimum 2 units/contribution)");
      expect(showInitial.stdout).toContain(`Developer receives: 294 ADA -> ${developer.address}`);
      expect(showInitial.stdout).toContain(`Protocol fee:       6 ADA -> ${feeRecipient.address}`);
      expect(showInitial.stdout).toContain("Refund breakdown:");

      // 5. `contribute` Ana 25 units (250 ADA) and Bruno 75 units (750 ADA).
      const contribAna = await runCli(
        workDir,
        ["contribute", campaignId, "25", "--yes"],
        { mnemonic: ana.mnemonic },
      );
      expect(contribAna.exitCode, `contribute Ana stderr: ${contribAna.stderr}`).toBe(0);
      assertNoMnemonicLeak(contribAna, ana.mnemonic);
      expect(contribAna.stdout).toContain("Contribution confirmed!");

      const contribBruno = await runCli(
        workDir,
        ["contribute", campaignId, "75", "--yes"],
        { mnemonic: bruno.mnemonic },
      );
      expect(contribBruno.exitCode, `contribute Bruno stderr: ${contribBruno.stderr}`).toBe(0);
      assertNoMnemonicLeak(contribBruno, bruno.mnemonic);
      expect(contribBruno.stdout).toContain("Contribution confirmed!");

      const showFunded = await runCli(workDir, ["campaign", campaignId]);
      expect(showFunded.exitCode, `campaign funded stderr: ${showFunded.stderr}`).toBe(0);
      expect(showFunded.stdout).toContain("Delivering (milestone 1 of 2)");
      expect(showFunded.stdout).toContain("100/100 sold (0 left");
      expect(showFunded.stdout).toContain(`25 units (250 ADA refundable) -> ${ana.address}`);
      expect(showFunded.stdout).toContain(`75 units (750 ADA refundable) -> ${bruno.address}`);

      // 6. `pay` M1 -> `sign` (Approver 2, 0 UTxOs, strictly verified) -> `submit` (no MNEMONIC).
      const tx1Path = join(workDir, "tx1.json");
      const tx2Path = join(workDir, "tx2.json");

      const payRes = await runCli(
        workDir,
        [
          "pay",
          campaignId,
          "milestone-1-report",
          "--approvers",
          `${approver1.keyHash},${approver2.keyHash}`,
          "--out",
          tx1Path,
          "--yes",
        ],
        { mnemonic: approver1.mnemonic },
      );
      expect(payRes.exitCode, `pay stderr: ${payRes.stderr}`).toBe(0);
      assertNoMnemonicLeak(payRes, approver1.mnemonic);
      expect(existsSync(tx1Path)).toBe(true);
      const env1 = decodeCosignEnvelope(readFileSync(tx1Path, "utf-8"));
      expect(env1.network).toBe("devnet");

      // Tampered `is_valid = false` payload must be rejected before signing.
      const tamperedPath = join(workDir, "tx1-tampered.json");
      writeFileSync(
        tamperedPath,
        JSON.stringify({
          v: 1,
          network: "devnet",
          cbor: flipTxIsValidToFalse(env1.cbor),
        }),
      );
      const tamperedSign = await runCli(
        workDir,
        ["sign", tamperedPath, "--yes"],
        { mnemonic: approver2.mnemonic },
      );
      expect(tamperedSign.exitCode).not.toBe(0);
      expect(tamperedSign.stderr).toContain("is_valid = false");

      // An incomplete copy must not receive another signature or overwrite the exchange file.
      const incomplete = join(workDir, "incomplete.json");
      const refusedOutput = join(workDir, "refused.json");
      writeFileSync(incomplete, JSON.stringify({ ...env1, cbor: env1.cbor.slice(0, -2) }));
      const refused = await runCli(workDir, ["sign", incomplete, "--out", refusedOutput, "--yes"],
        { mnemonic: approver2.mnemonic });
      expect(refused.exitCode).not.toBe(0);
      expect(existsSync(refusedOutput)).toBe(false);
      // The second approver signs the intact transaction without supplying any spending inputs.
      const signRes = await runCli(
        workDir,
        ["sign", tx1Path, "--out", tx2Path, "--yes"],
        { mnemonic: approver2.mnemonic },
      );
      expect(signRes.exitCode, `sign stderr: ${signRes.stderr}`).toBe(0);
      assertNoMnemonicLeak(signRes, approver2.mnemonic);
      expect(signRes.stdout).toContain(
        "Verification:     PASSED (raw CBOR, live UTxO, and spec checks verified)",
      );
      expect(signRes.stdout).toContain(`Developer:       294 ADA -> ${developer.address}`);
      expect(signRes.stdout).toContain(`Protocol fee:    6 ADA -> ${feeRecipient.address}`);
      expect(signRes.stdout).toContain("Quorum:  MET (all required signatures present)");
      expect(existsSync(tx2Path)).toBe(true);

      // Submit WITHOUT MNEMONIC.
      const submitRes = await runCli(workDir, ["submit", tx2Path, "--yes"]);
      expect(submitRes.exitCode, `submit stderr: ${submitRes.stderr}`).toBe(0);
      expect(submitRes.stdout).toContain(
        "Verification:     PASSED (raw CBOR, live UTxO, and spec checks verified)",
      );
      expect(submitRes.stdout).toContain("Quorum:           MET");
      const payTxMatch = submitRes.stdout.match(/Transaction confirmed:\s+([0-9a-f]{64})/i);
      expect(payTxMatch).not.toBeNull();
      const payTxHash = payTxMatch![1]!.toLowerCase();

      // The original, correctly signed first copy no longer describes the live campaign.
      // Refusal must leave an existing exchange file untouched.
      const sentinel = "keep the previous exchange";
      writeFileSync(refusedOutput, sentinel);
      const stale = await runCli(workDir, ["sign", tx1Path, "--out", refusedOutput, "--yes"], { mnemonic: approver2.mnemonic });
      expect(stale.exitCode).not.toBe(0);
      expect(stale.stderr).toContain("live campaign");
      expect(readFileSync(refusedOutput, "utf8")).toBe(sentinel);

      const payOutputs = await provider.fetchUTxOs(payTxHash);
      expect(lovelaceOf(outputAt(payOutputs, 1))).toBe(294n * ADA);
      expect(sameAddress(outputAt(payOutputs, 1).output.address, developer.address)).toBe(true);
      expect(lovelaceOf(outputAt(payOutputs, 2))).toBe(6n * ADA);
      expect(sameAddress(outputAt(payOutputs, 2).output.address, feeRecipient.address)).toBe(true);

      const showAfterM1 = await runCli(workDir, ["campaign", campaignId]);
      expect(showAfterM1.exitCode).toBe(0);
      expect(showAfterM1.stdout).toContain('PAID (evidence: "milestone-1-report")');
      expect(showAfterM1.stdout).toContain(`Output 1 (contrib):  175 ADA -> ${ana.address}`);
      expect(showAfterM1.stdout).toContain(`Output 2 (contrib):  525 ADA -> ${bruno.address}`);

      // 7. Wait past milestone 2 deadline, then run `refund` as an unrelated 3rd party.
      await waitUntil(provider, m2Deadline + 1_000);

      const refundRes = await runCli(
        workDir,
        ["refund", campaignId, "--yes"],
        { mnemonic: bystander.mnemonic },
      );
      expect(refundRes.exitCode, `refund stderr: ${refundRes.stderr}`).toBe(0);
      assertNoMnemonicLeak(refundRes, bystander.mnemonic);
      expect(refundRes.stdout).toContain("Refund confirmed!");
      const refundTxMatch = refundRes.stdout.match(/tx:\s+([0-9a-f]{64})/i);
      expect(refundTxMatch).not.toBeNull();
      const refundTxHash = refundTxMatch![1]!.toLowerCase();

      const refundOutputs = await provider.fetchUTxOs(refundTxHash);
      expect(lovelaceOf(outputAt(refundOutputs, 0))).toBe(expectedReserve);
      expect(sameAddress(outputAt(refundOutputs, 0).output.address, sponsor.address)).toBe(true);
      expect(lovelaceOf(outputAt(refundOutputs, 1))).toBe(175n * ADA);
      expect(sameAddress(outputAt(refundOutputs, 1).output.address, ana.address)).toBe(true);
      expect(lovelaceOf(outputAt(refundOutputs, 2))).toBe(525n * ADA);
      expect(sameAddress(outputAt(refundOutputs, 2).output.address, bruno.address)).toBe(true);

      // 8. `campaign <id>` afterward cleanly reports campaign closed / not found.
      const showClosed = await runCli(workDir, ["campaign", campaignId]);
      expect(showClosed.exitCode).toBe(1);
      expect(showClosed.stderr).toContain(`Campaign ${campaignId} not found`);
      expect(showClosed.stderr).toContain("already closed");
      expect(showClosed.stderr).not.toMatch(/\n\s+at\s+/);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }, 600_000);
});
