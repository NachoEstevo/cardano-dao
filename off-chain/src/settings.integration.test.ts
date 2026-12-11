import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  MeshWallet,
  scriptAddress,
  serializeAddressObj,
  YaciProvider,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import type { Rules } from "./campaign.js";
import { proposeTtlMs, resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { defaultRules, launchSettings, ProtocolSettings } from "./settings.js";

// Adapted from cardano-init v0.6.1 (Apache-2.0, src/contract.integration.test.ts); modified for Cardao Build.
// End-to-end integration test against a live Yaci DevKit devnet:
// launch Settings with default campaign Rules, read them back, propose updated
// Rules (including a script feeTo address), read the pending proposal, wait
// until applyAfter, apply it, and read the updated Rules back.
//
// Gated on INDEXER_URL (written to ../.env by devnet `just dev`, or exported
// by `just test-integration`), so unit test runs without a devnet skip cleanly.

for (const path of ["../.env.local", "../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function signAndSubmit(built: BuiltTx): Promise<string> {
  await built.sign();
  await built.submit();
  return built.txHash;
}

async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 60,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

(canRun ? describe : describe.skip)("ProtocolSettings Rules on a Yaci devnet", () => {
  it("launches, reads, proposes, and applies campaign Rules", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);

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

    // Top up collateral + spendable UTxOs from the devnet faucet (unit: ADA).
    await provider.addressTopup(address, "10");
    await provider.addressTopup(address, "10000");
    await provider.addressTopup(address, "10000");
    await poll(
      () => provider.fetchAddressUTxOs(address),
      (utxos) => utxos.length >= 3,
    );

    const network = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: words,
      },
      provider,
    );
    const settingsInput = { provider, wallet, network };

    // 1. Launch Settings with default campaign Rules (base key feeTo).
    const initialRules = defaultRules(address);
    const launch = await launchSettings({
      ...settingsInput,
      rules: initialRules,
      applyDelay: 0,
    });
    await waitForTx(provider, await signAndSubmit(launch.built));

    const settings = new ProtocolSettings({
      ...settingsInput,
      deployment: launch.deployment,
    });
    expect(await settings.read()).toEqual({ rules: initialRules, pending: null });

    // 2. Propose updated Rules using a script payment feeTo address.
    const scriptFeeTo = serializeAddressObj(
      scriptAddress("22".repeat(28), "33".repeat(28), false),
      0,
    );
    const updatedRules: Rules = {
      open: false,
      minQuorum: 2,
      maxContributors: 25,
      fee: 350,
      feeTo: scriptFeeTo,
    };

    const proposal = await settings.propose(updatedRules, proposeTtlMs(provider));
    await waitForTx(provider, await signAndSubmit(proposal.built));

    // Pending proposal is visible while current Rules remain unchanged.
    expect(await settings.read()).toEqual({
      rules: initialRules,
      pending: { rules: updatedRules, applyAfter: proposal.applyAfter },
    });

    // 3. Wait for the proposal window to close, apply it, and read back.
    await waitUntil(provider, proposal.applyAfter);
    const applyTxHash = await signAndSubmit(await settings.apply());
    await waitForTx(provider, applyTxHash);

    expect(applyTxHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await settings.read()).toEqual({ rules: updatedRules, pending: null });
  }, 600_000);
});
