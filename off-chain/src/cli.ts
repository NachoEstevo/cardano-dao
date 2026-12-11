import { bundledBlueprint } from "./blueprint.js";
import type { Rules } from "./campaign.js";
import {
  createSettingsFromEnv,
  createWalletFromEnv,
  DEPLOYMENT_FILE,
  loadDeployment,
  loadEnv,
  type OffChainEnv,
  proposeTtlMs,
  resolveNetwork,
  saveDeployment,
  topupOnDevnet,
  waitForTx,
  waitUntil,
} from "./node.js";
import { defaultRules, launchSettings, rulesEqual } from "./settings.js";

// Runnable entry point for `just dev` / `npm start` and the Settings commands.
// Degrades gracefully when the blueprint or environment variables are absent.
//
//   npm start                                    # status: blueprint + env + settings
//   npm start -- settings-init [delayMs]         # launch Settings with default Rules
//   npm start -- settings-propose [flags...]     # propose updated Rules
//   npm start -- settings-apply                  # wait if needed and apply pending Rules
//   npm start -- settings-set [flags...]         # propose, wait, and apply updated Rules

function formatRules(rules: Rules): string {
  return (
    `open=${rules.open} minQuorum=${rules.minQuorum} ` +
    `maxContributors=${rules.maxContributors} fee=${rules.fee}bps feeTo=${rules.feeTo}`
  );
}

function parseRuleFlags(args: string[], base: Rules): Rules {
  const next: Rules = { ...base };
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (value === undefined) {
      throw new Error(`Missing value for ${flag}`);
    }
    switch (flag) {
      case "--open":
        if (value !== "true" && value !== "false") {
          throw new Error("--open must be true or false");
        }
        next.open = value === "true";
        break;
      case "--min-quorum":
        next.minQuorum = Number(value);
        break;
      case "--max-contributors":
        next.maxContributors = Number(value);
        break;
      case "--fee":
        next.fee = Number(value);
        break;
      case "--fee-to":
        next.feeTo = value;
        break;
      default:
        throw new Error(
          `Unknown option "${flag}". Use --open, --min-quorum, --max-contributors, --fee, --fee-to.`,
        );
    }
  }
  return next;
}

async function printStatus(): Promise<void> {
  if (bundledBlueprint === null) {
    console.log("No blueprint bundled.");
    console.log(
      "Build the on-chain component first:  just -f ../on-chain/Justfile build",
    );
  } else {
    console.log("Bundled on-chain blueprint:");
    for (const v of bundledBlueprint.validators) {
      console.log(`  ${v.title}: ${v.compiledCode.length} hex chars`);
    }
  }
  console.log("");

  const env = loadEnv();
  if (!env.ok) {
    console.log("To submit transactions, set the following (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
    return;
  }

  const deployment = loadDeployment();
  if (deployment === null) {
    console.log("Environment ready. No Settings instance yet; launch one with:");
    console.log("  npm start -- settings-init");
    return;
  }
  const { settings } = await createSettingsFromEnv({ env: env.env, deployment });
  try {
    const state = await settings.read();
    console.log(`Settings: ${formatRules(state.rules)}`);
    if (state.pending) {
      const at = new Date(state.pending.applyAfter).toISOString();
      console.log(`  pending: ${formatRules(state.pending.rules)} (apply after ${at})`);
    }
  } catch (err) {
    console.log(err instanceof Error ? err.message : String(err));
  }
}

function requireEnv(): OffChainEnv {
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(
      `Missing required configuration: ${env.missing.join(", ")}. ` +
        "See .env.example.",
    );
  }
  return env.env;
}

async function connect() {
  const env = requireEnv();
  const deployment = loadDeployment();
  if (deployment === null) {
    throw new Error(
      `No Settings instance (${DEPLOYMENT_FILE} missing). Launch one first: ` +
        "npm start -- settings-init",
    );
  }
  return createSettingsFromEnv({ env, deployment });
}

async function settingsInit(applyDelay: number): Promise<void> {
  const env = requireEnv();
  const { wallet, provider } = await createWalletFromEnv(env);

  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) {
    console.log(`Funded ${address.slice(0, 20)}... from the devnet faucet.`);
  }

  const initialRules = defaultRules(address);
  const { built, deployment, rules } = await launchSettings({
    provider,
    wallet,
    network: await resolveNetwork(env, provider),
    rules: initialRules,
    applyDelay,
  });
  await built.sign();
  await built.submit();
  const { txHash } = built;
  await waitForTx(provider, txHash, address);
  saveDeployment(deployment);

  console.log(`Settings launched: ${formatRules(rules)}`);
  console.log(`  tx: ${txHash}`);
  console.log(`  saved to ${DEPLOYMENT_FILE}.`);
}

async function settingsPropose(args: string[]): Promise<number | null> {
  const { settings, provider, wallet } = await connect();
  const address = await wallet.getChangeAddress();
  const state = await settings.read();
  const nextRules = parseRuleFlags(args, state.rules);

  if (rulesEqual(state.rules, nextRules) && state.pending === null) {
    console.log(`Settings already match (${formatRules(nextRules)}); nothing to do.`);
    return null;
  }
  if (state.pending && rulesEqual(state.pending.rules, nextRules)) {
    console.log(
      `Proposal already pending (${formatRules(nextRules)}); apply after ${new Date(state.pending.applyAfter).toISOString()}.`,
    );
    return state.pending.applyAfter;
  }

  const proposal = await settings.propose(nextRules, proposeTtlMs(provider));
  await proposal.built.sign();
  await proposal.built.submit();
  const proposeTx = proposal.built.txHash;
  console.log(`Proposed: ${formatRules(nextRules)}`);
  console.log(`  tx: ${proposeTx}`);
  console.log(`  apply after: ${new Date(proposal.applyAfter).toISOString()}`);
  await waitForTx(provider, proposeTx, address);
  return proposal.applyAfter;
}

async function settingsApply(): Promise<void> {
  const { settings, provider, wallet } = await connect();
  const address = await wallet.getChangeAddress();
  const state = await settings.read();
  if (state.pending === null) {
    console.log("No pending Settings proposal to apply.");
    return;
  }

  const { applyAfter, rules } = state.pending;
  console.log(`Waiting until ${new Date(applyAfter).toISOString()} to apply...`);
  await waitUntil(provider, applyAfter);

  const applyTx = await settings.apply();
  await applyTx.sign();
  await applyTx.submit();
  await waitForTx(provider, applyTx.txHash, address);
  console.log(`Applied: ${formatRules(rules)}`);
  console.log(`  tx: ${applyTx.txHash}`);
}

async function settingsSet(args: string[]): Promise<void> {
  const applyAfter = await settingsPropose(args);
  if (applyAfter !== null) await settingsApply();
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  switch (command) {
    case undefined:
    case "status":
      await printStatus();
      break;
    case "settings-init": {
      const delay = Number(args[0] ?? "0");
      if (!Number.isSafeInteger(delay) || delay < 0) {
        throw new Error("usage: settings-init [applyDelayMs]");
      }
      await settingsInit(delay);
      break;
    }
    case "settings-propose":
      await settingsPropose(args);
      break;
    case "settings-apply":
      await settingsApply();
      break;
    case "settings-set":
      await settingsSet(args);
      break;
    default:
      throw new Error(
        `Unknown command "${command}". ` +
          "Use: status | settings-init | settings-propose | settings-apply | settings-set",
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
