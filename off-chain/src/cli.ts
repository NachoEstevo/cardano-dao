import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";

import {
  type BuiltTx,
  deserializeAddress,
  networkConfig,
  type NetworkInput,
  toMeshUtxo,
  TxBuilder,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.js";
import {
  campaignPrice,
  remainingRate,
  type Rules,
} from "./campaign.js";
import {
  formatAda,
  formatCampaignDetail,
  formatCampaignList,
  formatCliError,
  formatCosignInspection,
  formatPartialTxInspection,
  formatProviderLabel,
  formatRules,
  formatTxSummary,
  formatUsage,
  inspectPartialTx,
  parseCliArgs,
  parseTermsFileContent,
  parseTxPayload,
  runDeploy,
  serializeTxPayload,
} from "./cli-format.js";
import {
  type CosignInspection,
  inspectCosignTx,
  mergeCosignWitness,
} from "./cosign.js";
import { verifyDeploymentScriptHash } from "./deployments.js";
import {
  createProvider,
  createSettingsFromEnv,
  createWalletFromEnv,
  DEPLOYMENT_FILE,
  loadDeployment,
  loadEnv,
  loadReadOnlyEnv,
  type OffChainEnv,
  proposeTtlMs,
  type ReadOnlyEnv,
  resolveNetwork,
  resolveSettingsDeployment,
  saveDeployment,
  topupOnDevnet,
  waitForTx,
  waitUntil,
} from "./node.js";
import {
  type CampaignProtocol,
  findReferenceScript,
  getCampaign,
  hasCampaignValidator,
  listCampaigns,
  resolveCampaignProtocol,
} from "./protocol.js";
import {
  chainTime,
  decodeSettings,
  defaultRules,
  type DeploymentNetwork,
  findSettingsUtxo,
  isScriptFeeRecipient,
  launchSettings,
  rulesEqual,
  settingsRefFor,
} from "./settings.js";
import {
  addCosignature,
  buildContributeTx,
  buildCreateCampaignTx,
  buildPayTx,
  buildPublishScriptTx,
  buildRefundTx,
  missingApprovers,
  submitSignedTx,
} from "./transactions.js";

// Runnable entry point for Cardao Build CLI. Read-only commands (`status`,
// `campaigns`/`list`, `campaign`/`show`) do not require `MNEMONIC`. Every
// transaction command prints a plain-English summary before confirmation.

const HASH32_RE = /^[0-9a-f]{64}$/i;

function payloadNetworkName(env: ReadOnlyEnv): string {
  return env.provider.kind === "yaci" ? "devnet" : env.network;
}

function paymentKeyHashOf(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) {
    throw new Error("Wallet change address has no payment key hash.");
  }
  return pubKeyHash.toLowerCase();
}

function requireReadOnlyEnv(): ReadOnlyEnv {
  const env = loadReadOnlyEnv();
  if (!env.ok) {
    throw new Error(
      `Missing required configuration: ${env.missing.join(", ")}. See .env.example.`,
    );
  }
  return env.env;
}

function requireEnv(): OffChainEnv {
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(
      `Missing required configuration: ${env.missing.join(", ")}. See .env.example.`,
    );
  }
  return env.env;
}

function requireCampaignProtocol(env: ReadOnlyEnv): {
  protocol: CampaignProtocol;
  referenceHint?: { txHash: string; outputIndex: number };
} {
  if (!hasCampaignValidator()) {
    throw new Error(
      "Campaign validator is not in the bundled blueprint. Build on-chain first (`just build`).",
    );
  }
  const resolved = resolveSettingsDeployment(env);
  if (resolved === null) {
    throw new Error(
      `No Settings deployment found for ${payloadNetworkName(env)} (${DEPLOYMENT_FILE} missing and no entry in deployments.ts). Run: npm run --silent start -- deploy`,
    );
  }
  const settingsRef = settingsRefFor(resolved.deployment, env.networkId);
  const protocol = resolveCampaignProtocol({
    settings: settingsRef,
    networkId: env.networkId,
  });
  return {
    protocol,
    referenceHint: resolved.registry?.referenceScript,
  };
}

function tryResolveCampaignProtocol(env: ReadOnlyEnv): CampaignProtocol | null {
  if (!hasCampaignValidator()) return null;
  const resolved = resolveSettingsDeployment(env);
  if (resolved === null) return null;
  const settingsRef = settingsRefFor(resolved.deployment, env.networkId);
  return resolveCampaignProtocol({
    settings: settingsRef,
    networkId: env.networkId,
  });
}

async function ensureDevnetFunded(
  provider: ReturnType<typeof createProvider>,
  walletAddress: string,
): Promise<void> {
  if (!(provider instanceof YaciProvider)) return;
  const existing = await provider.fetchAddressUTxOs(walletAddress);
  if (existing.length > 0) return;

  // Query the provider directly (not wallet.getUtxos) so MeshWallet's 10 s
  // UTxO cache is never primed with an empty list before faucet indexing.
  // Top up two UTxOs so Plutus V3 transactions have both a spendable seed/fee
  // UTxO and an independent collateral UTxO.
  await topupOnDevnet(provider, walletAddress, "10");
  await topupOnDevnet(provider, walletAddress, "10000");

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const utxos = await provider.fetchAddressUTxOs(walletAddress);
    if (utxos.length >= 2) {
      console.log(`Funded ${walletAddress.slice(0, 20)}... from the devnet faucet.`);
      return;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("Timed out waiting for devnet faucet UTxOs to confirm.");
}

type CampaignCosignCheck =
  | {
      mode: "cosign";
      report: CosignInspection;
      protocol: CampaignProtocol;
      live: Awaited<ReturnType<typeof listCampaigns>>[number];
      knownUtxos: UTxO[];
      now: number;
    }
  | {
      mode: "partial";
      report: Awaited<ReturnType<typeof inspectPartialTx>>;
      knownUtxos: UTxO[];
    };

async function verifyCosignPayload(args: {
  env: ReadOnlyEnv;
  provider: ReturnType<typeof createProvider>;
  network: NetworkInput;
  cbor: string;
  loaded: BuiltTx;
  payloadNetwork?: string;
  approverKeyHash?: string;
}): Promise<CampaignCosignCheck> {
  const knownUtxos: UTxO[] = [
    ...args.loaded.inputs.map((u) => toMeshUtxo(u)),
    ...(args.loaded.collateral?.inputs ?? []).map((u) => toMeshUtxo(u)),
  ];
  const protocol = tryResolveCampaignProtocol(args.env);
  if (protocol === null) {
    const report = await inspectPartialTx({
      cbor: args.cbor,
      built: args.loaded,
      network: args.payloadNetwork,
      myKeyHash: args.approverKeyHash,
    });
    return { mode: "partial", report, knownUtxos };
  }

  const [now, campaigns] = await Promise.all([
    chainTime(args.provider),
    listCampaigns(args.provider, protocol),
  ]);
  const spentKeys = new Set(
    args.loaded.inputs.map((u) => `${u.txHash.toLowerCase()}#${u.outputIndex}`),
  );
  const live = campaigns.find((c) =>
    spentKeys.has(`${c.utxo.input.txHash.toLowerCase()}#${c.utxo.input.outputIndex}`),
  );
  if (live === undefined) {
    throw new Error(
      `Transaction does not spend any live campaign UTxO on ${payloadNetworkName(args.env)} ` +
        "(the campaign may have already been updated or closed).",
    );
  }

  const nonCampaignUtxos = knownUtxos.filter(
    (u) =>
      u.input.txHash.toLowerCase() !== live.utxo.input.txHash.toLowerCase() ||
      u.input.outputIndex !== live.utxo.input.outputIndex,
  );
  const report = await inspectCosignTx({
    cbor: args.cbor,
    campaignAddress: protocol.address,
    policyId: protocol.policyId,
    tokenName: live.id,
    liveCampaignUtxo: live.utxo,
    network: networkConfig(args.network),
    now,
    knownUtxos: nonCampaignUtxos,
    approverKeyHash: args.approverKeyHash,
  });
  return { mode: "cosign", report, protocol, live, knownUtxos: nonCampaignUtxos, now };
}

async function confirmOrAbort(yes: boolean, question: string): Promise<boolean> {
  if (yes) return true;
  if (!process.stdin.isTTY) {
    throw new Error(
      "Confirmation required: pass --yes to proceed when stdin is not interactive.",
    );
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`${question} [y/N] `);
    const normalized = answer.trim().toLowerCase();
    if (normalized === "y" || normalized === "yes") return true;
    console.log("Cancelled.");
    return false;
  } finally {
    rl.close();
  }
}

function selectApproversForAction(
  requested: readonly string[] | undefined,
  campaignApprovers: readonly string[],
  quorum: number,
  walletKeyHash: string,
): string[] {
  if (requested !== undefined) return [...requested];
  if (quorum === 1 && campaignApprovers.includes(walletKeyHash)) {
    return [walletKeyHash];
  }
  throw new Error(
    `Select ${quorum} approver(s) with --approvers <h1,h2,...>. Campaign approvers: ${campaignApprovers.join(", ")}`,
  );
}

// --------------------------- Read-only commands ------------------------------

async function printStatus(): Promise<void> {
  if (bundledBlueprint === null) {
    console.log("Blueprint:        not built (run `just build` to compile on-chain validators)");
  } else {
    const names = bundledBlueprint.validators.map((v) => v.title).join(", ");
    console.log(`Blueprint:        loaded (${names})`);
  }

  const ro = loadReadOnlyEnv();
  if (!ro.ok) {
    console.log("");
    console.log("Chain configuration incomplete (see .env.example):");
    for (const key of ro.missing) console.log(`  - ${key}`);
    return;
  }

  const env = ro.env;
  console.log(`Network:          ${payloadNetworkName(env)} (networkId=${env.networkId})`);
  console.log(`Provider:         ${formatProviderLabel(env.provider, env.network)}`);
  console.log(
    process.env.MNEMONIC?.trim()
      ? "Wallet:           configured (ready to sign transactions)"
      : "Wallet:           not configured (read-only mode; set MNEMONIC in off-chain/.env.local to sign)",
  );

  const resolved = resolveSettingsDeployment(env);
  if (resolved === null) {
    console.log("Settings:         not deployed yet (run `npm run --silent start -- deploy`)");
    return;
  }

  const settingsRef = settingsRefFor(resolved.deployment, env.networkId);
  console.log(
    `Settings source:  ${resolved.source === "registry" ? "off-chain/src/deployments.ts" : DEPLOYMENT_FILE}`,
  );
  console.log(`Settings address: ${settingsRef.address}`);
  console.log(`Settings policy:  ${settingsRef.policyId}`);

  let protocol: CampaignProtocol | null = null;
  if (hasCampaignValidator()) {
    protocol = resolveCampaignProtocol({
      settings: settingsRef,
      networkId: env.networkId,
    });
    console.log(`Campaign hash:    ${protocol.scriptHash}`);
    console.log(`Campaign address: ${protocol.address}`);
    if (resolved.registry !== null) {
      const check = verifyDeploymentScriptHash(resolved.registry, protocol.scriptHash);
      console.log(
        check.ok
          ? "Script hash:      OK (matches deployments.ts)"
          : `WARNING:          ${check.message}`,
      );
    }
  } else {
    console.log("Campaign script:  campaign.spend not present in bundled blueprint");
  }

  const provider = createProvider(env.provider);
  const tipMs = await chainTime(provider);
  console.log(`Chain tip:        ${new Date(tipMs).toISOString()}`);

  const settingsUtxo = await findSettingsUtxo(provider, settingsRef);
  if (settingsUtxo === undefined || settingsUtxo.output.plutusData === undefined) {
    console.log(`Settings UTxO:    NOT FOUND on chain at ${settingsRef.address}`);
  } else {
    const { state } = decodeSettings(settingsUtxo.output.plutusData, env.networkId);
    console.log(`Settings rules:   ${formatRules(state.rules)}`);
    if (state.pending !== null) {
      console.log(
        `Pending rules:    ${formatRules(state.pending.rules)} (apply after ${new Date(state.pending.applyAfter).toISOString()})`,
      );
    } else {
      console.log("Pending rules:    none");
    }
  }

  if (protocol !== null) {
    const refUtxo = await findReferenceScript(
      provider,
      protocol,
      resolved.registry?.referenceScript,
    );
    console.log(
      refUtxo !== null
        ? `Reference script: published at ${refUtxo.input.txHash}#${refUtxo.input.outputIndex}`
        : "Reference script: not published yet (run `npm run --silent start -- deploy`)",
    );
  }
}

async function cmdListCampaigns(): Promise<void> {
  const env = requireReadOnlyEnv();
  const { protocol } = requireCampaignProtocol(env);
  const provider = createProvider(env.provider);
  const [nowMs, campaigns] = await Promise.all([
    chainTime(provider),
    listCampaigns(provider, protocol),
  ]);
  console.log(formatCampaignList(campaigns, nowMs));
}

async function cmdShowCampaign(id: string): Promise<void> {
  if (!HASH32_RE.test(id)) {
    throw new Error(
      `Invalid campaign ID "${id}": expected a 64-character hex token name.`,
    );
  }
  const env = requireReadOnlyEnv();
  const { protocol } = requireCampaignProtocol(env);
  const provider = createProvider(env.provider);
  const [nowMs, live] = await Promise.all([
    chainTime(provider),
    getCampaign(provider, protocol, id),
  ]);
  if (live === null) {
    throw new Error(
      `Campaign ${id.toLowerCase()} not found (it does not exist on ${payloadNetworkName(env)} or has already closed).`,
    );
  }
  console.log(formatCampaignDetail(live, nowMs));
}

// --------------------------- Campaign transactions ---------------------------

async function cmdCreate(file: string, yes: boolean): Promise<void> {
  if (!existsSync(file)) {
    throw new Error(`Terms file not found: ${file}`);
  }
  const raw = readFileSync(file, "utf-8");

  const env = requireEnv();
  const { protocol, referenceHint } = requireCampaignProtocol(env);
  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);
  const walletAddress = await wallet.getChangeAddress();

  await ensureDevnetFunded(provider, walletAddress);

  const terms = parseTermsFileContent(raw, { defaultSponsor: walletAddress });
  const builtTx = await buildCreateCampaignTx({
    provider,
    network,
    protocol,
    payer: wallet,
    terms,
    referenceScriptHint: referenceHint,
  });

  console.log(formatTxSummary(builtTx.summary, { title: terms.title }));
  if (!(await confirmOrAbort(yes, "Sign and submit this Create transaction?"))) {
    return;
  }

  await builtTx.built.sign();
  const txHash = await submitSignedTx({ tx: builtTx.built });
  console.log(`Submitted ${txHash}. Waiting for confirmation...`);
  await waitForTx(provider, txHash, protocol.address);
  console.log(`Campaign created!`);
  console.log(`  ID: ${builtTx.summary.campaignId}`);
  console.log(`  tx: ${txHash}`);
}

async function cmdContribute(
  id: string,
  units: number,
  refundToArg: string | undefined,
  yes: boolean,
): Promise<void> {
  if (!HASH32_RE.test(id)) {
    throw new Error(
      `Invalid campaign ID "${id}": expected a 64-character hex token name.`,
    );
  }
  const env = requireEnv();
  const { protocol, referenceHint } = requireCampaignProtocol(env);
  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);
  const walletAddress = await wallet.getChangeAddress();

  const live = await getCampaign(provider, protocol, id);
  if (live === null) {
    throw new Error(
      `Campaign ${id.toLowerCase()} not found (it may not exist on ${payloadNetworkName(env)} or may have already closed).`,
    );
  }

  const refundTo = refundToArg ?? walletAddress;
  const builtTx = await buildContributeTx({
    provider,
    network,
    protocol,
    payer: wallet,
    live,
    units,
    refundTo,
    referenceScriptHint: referenceHint,
  });

  const cost = BigInt(units) * campaignPrice(live.campaign.terms);
  const nextCampaign = builtTx.summary.nextCampaign!;
  const pos = nextCampaign.positions.find((p) => p.refundTo === refundTo);
  const resultingUnits = pos?.units ?? units;
  const refundOutcome = BigInt(resultingUnits) * remainingRate(nextCampaign);

  console.log(
    formatTxSummary(builtTx.summary, {
      title: live.campaign.terms.title,
      units,
      contributionCost: cost,
      resultingUnits,
      callerNote: `Refund outcome if cancelled before any milestone pays: ${formatAda(refundOutcome)} -> ${refundTo}.`,
    }),
  );
  if (!(await confirmOrAbort(yes, "Sign and submit this Contribute transaction?"))) {
    return;
  }

  await builtTx.built.sign();
  const txHash = await submitSignedTx({ tx: builtTx.built });
  console.log(`Submitted ${txHash}. Waiting for confirmation...`);
  await waitForTx(provider, txHash, protocol.address);
  console.log(`Contribution confirmed!`);
  console.log(`  Campaign: ${live.id}`);
  console.log(`  tx:       ${txHash}`);
}

async function finishMultisigAction(options: {
  env: ReadOnlyEnv;
  provider: ReturnType<typeof createProvider>;
  wallet: Awaited<ReturnType<typeof createWalletFromEnv>>["wallet"];
  walletAddress: string;
  built: BuiltTx;
  approvers: readonly string[];
  quorum: number;
  outPath?: string;
  actionName: string;
}): Promise<void> {
  const cosigned = await addCosignature({ tx: options.built, signer: options.wallet });
  const status = await missingApprovers({
    tx: cosigned.built,
    approvers: options.approvers,
  });

  const shouldExport =
    options.outPath !== undefined || !cosigned.complete || options.quorum > 1;

  if (shouldExport) {
    const payloadJson = serializeTxPayload({
      v: 1,
      network: payloadNetworkName(options.env),
      cbor: cosigned.cbor,
    });
    const writeInfo = options.outPath !== undefined ? console.log : console.error;
    if (options.outPath !== undefined) {
      writeFileSync(options.outPath, payloadJson);
      writeInfo(`Saved ${options.actionName} transaction payload to ${options.outPath}`);
    } else {
      process.stdout.write(payloadJson);
    }
    writeInfo(`  txHash:           ${cosigned.txHash}`);
    writeInfo(
      `  Signed approvers: ${status.signed.length > 0 ? status.signed.join(", ") : "none"} (${status.signed.length}/${options.quorum})`,
    );
    writeInfo(
      `  Missing approvers: ${status.missing.length > 0 ? status.missing.join(", ") : "none"}`,
    );
    if (cosigned.complete) {
      writeInfo(
        `  Ready to submit:  npm run --silent start -- submit ${options.outPath ?? "<tx-file>"}`,
      );
    } else {
      writeInfo(
        `  Next signer:      npm run --silent start -- sign ${options.outPath ?? "<tx-file>"} --out ${options.outPath ?? "<tx-file>"}`,
      );
    }
    return;
  }

  const txHash = await submitSignedTx({ tx: cosigned.built });
  console.log(`Submitted ${txHash}. Waiting for confirmation...`);
  await waitForTx(options.provider, txHash, options.walletAddress);
  console.log(`${options.actionName} confirmed!`);
  console.log(`  tx: ${txHash}`);
}

async function cmdPay(
  id: string,
  evidence: string,
  approversArg: readonly string[] | undefined,
  outPath: string | undefined,
  yes: boolean,
): Promise<void> {
  if (!HASH32_RE.test(id)) {
    throw new Error(
      `Invalid campaign ID "${id}": expected a 64-character hex token name.`,
    );
  }
  const env = requireEnv();
  const { protocol, referenceHint } = requireCampaignProtocol(env);
  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);
  const walletAddress = await wallet.getChangeAddress();
  const myKeyHash = paymentKeyHashOf(walletAddress);

  const live = await getCampaign(provider, protocol, id);
  if (live === null) {
    throw new Error(
      `Campaign ${id.toLowerCase()} not found (it may not exist on ${payloadNetworkName(env)} or may have already closed).`,
    );
  }

  const { terms } = live.campaign;
  const selectedApprovers = selectApproversForAction(
    approversArg,
    terms.approvers,
    terms.quorum,
    myKeyHash,
  );

  const builtTx = await buildPayTx({
    provider,
    network,
    protocol,
    payer: wallet,
    live,
    evidence,
    approvers: selectedApprovers,
    referenceScriptHint: referenceHint,
  });

  const willExport =
    outPath !== undefined ||
    terms.quorum > 1 ||
    !selectedApprovers.includes(myKeyHash);
  console.log(
    formatTxSummary(builtTx.summary, {
      title: terms.title,
      evidence,
      callerNote: willExport
        ? `Quorum is ${terms.quorum} of ${terms.approvers.length}; this step signs with your wallet and exports the exchange payload.`
        : undefined,
    }),
  );

  const question = willExport
    ? "Sign this Pay transaction and export the payload?"
    : "Sign and submit this Pay transaction?";
  if (!(await confirmOrAbort(yes, question))) return;

  await finishMultisigAction({
    env,
    provider,
    wallet,
    walletAddress,
    built: builtTx.built,
    approvers: terms.approvers,
    quorum: terms.quorum,
    outPath,
    actionName: "Pay",
  });
}

async function cmdSign(
  file: string,
  outPath: string | undefined,
  yes: boolean,
): Promise<void> {
  if (!existsSync(file)) {
    throw new Error(`Transaction file not found: ${file}`);
  }
  const payload = parseTxPayload(readFileSync(file, "utf-8"));

  const env = requireEnv();
  const expectedNetwork = payloadNetworkName(env);
  if (payload.network !== undefined && payload.network !== expectedNetwork) {
    throw new Error(
      `Network mismatch: payload is for "${payload.network}", but current environment is "${expectedNetwork}".`,
    );
  }

  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);
  const walletAddress = await wallet.getChangeAddress();
  const myKeyHash = paymentKeyHashOf(walletAddress);
  const builder = new TxBuilder({ network, provider });
  const loaded = await builder.fromCbor(payload.cbor);

  const check = await verifyCosignPayload({
    env,
    provider,
    network,
    cbor: payload.cbor,
    loaded,
    payloadNetwork: payload.network,
    approverKeyHash: myKeyHash,
  });

  if (check.mode === "cosign") {
    console.log(
      formatCosignInspection(check.report, {
        campaignId: check.live.id,
        title: check.live.campaign.terms.title,
        network: payload.network,
      }),
    );
    if (!check.report.ok) {
      throw new Error(
        `Refusing to sign: cosign verification failed (${check.report.issues.join("; ")}).`,
      );
    }
    if (check.report.signedApprovers.includes(myKeyHash)) {
      console.log("Note: your wallet key hash has already signed this transaction.");
    }
    if (!(await confirmOrAbort(yes, "Add your signature to this transaction?"))) {
      return;
    }

    const witnessCbor = await wallet.signTxWitnesses(payload.cbor, [myKeyHash]);
    const mergedCbor = await mergeCosignWitness(payload.cbor, witnessCbor, {
      knownUtxos: check.knownUtxos,
    });
    const afterReport = await inspectCosignTx({
      cbor: mergedCbor,
      campaignAddress: check.protocol.address,
      policyId: check.protocol.policyId,
      tokenName: check.live.id,
      liveCampaignUtxo: check.live.utxo,
      network: networkConfig(network),
      now: check.now,
      knownUtxos: check.knownUtxos,
      approverKeyHash: myKeyHash,
    });
    if (!afterReport.ok) {
      throw new Error(
        `Post-sign verification failed (${afterReport.issues.join("; ")}).`,
      );
    }

    const targetPath = outPath ?? file;
    writeFileSync(
      targetPath,
      serializeTxPayload({
        v: 1,
        network: payload.network ?? expectedNetwork,
        cbor: mergedCbor,
      }),
    );

    console.log(`Updated transaction written to ${targetPath}`);
    console.log(`  txHash:  ${afterReport.txHash ?? loaded.txHash}`);
    console.log(
      `  Signed:  ${afterReport.verifiedSigners.length > 0 ? afterReport.verifiedSigners.join(", ") : "none"}`,
    );
    if (afterReport.quorumMet) {
      console.log("  Quorum:  MET (all required signatures present)");
      console.log(`  Submit:  npm run --silent start -- submit ${targetPath}`);
    } else {
      console.log(
        `  Quorum:  NOT YET MET (still missing: ${afterReport.missingApprovers.join(", ")})`,
      );
    }
    return;
  }

  console.log(
    "Note: protocol blueprint or Settings deployment not configured locally; running basic CBOR inspection.",
  );
  console.log(formatPartialTxInspection(check.report));

  if (!check.report.myKeyIsRequired) {
    console.log(
      `Warning: your wallet key hash (${myKeyHash}) is not in this transaction's required signers.`,
    );
  }
  if (check.report.myKeyAlreadySigned) {
    console.log("Note: your wallet key hash has already signed this transaction.");
  }

  if (!(await confirmOrAbort(yes, "Add your signature to this transaction?"))) {
    return;
  }

  const cosigned = await addCosignature({ tx: loaded, signer: wallet });
  const targetPath = outPath ?? file;
  writeFileSync(
    targetPath,
    serializeTxPayload({
      v: 1,
      network: payload.network ?? expectedNetwork,
      cbor: cosigned.cbor,
    }),
  );

  console.log(`Updated transaction written to ${targetPath}`);
  console.log(`  txHash:  ${cosigned.txHash}`);
  console.log(
    `  Signed:  ${cosigned.signedKeyHashes.length > 0 ? cosigned.signedKeyHashes.join(", ") : "none"}`,
  );
  if (cosigned.complete) {
    console.log("  Quorum:  MET (all required signatures present)");
    console.log(`  Submit:  npm run --silent start -- submit ${targetPath}`);
  } else {
    const missing = cosigned.missing.map((m) => m.keyHash).join(", ");
    console.log(`  Quorum:  NOT YET MET (still missing: ${missing})`);
  }
}

async function cmdSubmit(file: string, yes: boolean): Promise<void> {
  if (!existsSync(file)) {
    throw new Error(`Transaction file not found: ${file}`);
  }
  const payload = parseTxPayload(readFileSync(file, "utf-8"));

  const env = requireReadOnlyEnv();
  const expectedNetwork = payloadNetworkName(env);
  if (payload.network !== undefined && payload.network !== expectedNetwork) {
    throw new Error(
      `Network mismatch: payload is for "${payload.network}", but current environment is "${expectedNetwork}".`,
    );
  }

  const provider = createProvider(env.provider);
  const network = await resolveNetwork(env, provider);
  const builder = new TxBuilder({ network, provider });
  const loaded = await builder.fromCbor(payload.cbor);

  const check = await verifyCosignPayload({
    env,
    provider,
    network,
    cbor: payload.cbor,
    loaded,
    payloadNetwork: payload.network,
  });

  if (check.mode === "cosign") {
    console.log(
      formatCosignInspection(check.report, {
        campaignId: check.live.id,
        title: check.live.campaign.terms.title,
        network: payload.network,
      }),
    );
    if (!check.report.ok) {
      throw new Error(
        `Refusing to submit: cosign verification failed (${check.report.issues.join("; ")}).`,
      );
    }
    if (!check.report.quorumMet || loaded.missing.length > 0) {
      const missingList =
        loaded.missing.length > 0
          ? loaded.missing.map((m) => m.keyHash)
          : check.report.missingApprovers;
      throw new Error(
        `Cannot submit: transaction is missing ${missingList.length} required signature(s): ${missingList.join(", ")}.`,
      );
    }
  } else {
    console.log(formatPartialTxInspection(check.report));
    if (check.report.missingSigners.length > 0) {
      throw new Error(
        `Cannot submit: transaction is missing ${check.report.missingSigners.length} required signature(s): ${check.report.missingSigners.join(", ")}.`,
      );
    }
  }

  if (!(await confirmOrAbort(yes, "Submit this signed transaction to the chain?"))) {
    return;
  }

  const txHash = await submitSignedTx({ tx: loaded, submitter: provider });
  console.log(`Submitted ${txHash}. Waiting for confirmation...`);
  await waitForTx(provider, txHash, loaded.outputs[0]?.address);
  console.log(`Transaction confirmed: ${txHash}`);
}

async function cmdRefund(
  id: string,
  early: boolean,
  approversArg: readonly string[] | undefined,
  outPath: string | undefined,
  yes: boolean,
): Promise<void> {
  if (!HASH32_RE.test(id)) {
    throw new Error(
      `Invalid campaign ID "${id}": expected a 64-character hex token name.`,
    );
  }
  const env = requireEnv();
  const { protocol, referenceHint } = requireCampaignProtocol(env);
  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);
  const walletAddress = await wallet.getChangeAddress();

  const live = await getCampaign(provider, protocol, id);
  if (live === null) {
    throw new Error(
      `Campaign ${id.toLowerCase()} not found (it may not exist on ${payloadNetworkName(env)} or may have already closed).`,
    );
  }

  const { terms } = live.campaign;
  if (!early) {
    const builtTx = await buildRefundTx({
      provider,
      network,
      protocol,
      payer: wallet,
      live,
      referenceScriptHint: referenceHint,
    });
    console.log(
      formatTxSummary(builtTx.summary, {
        title: terms.title,
        earlyRefund: false,
        callerNote:
          "You pay only the network fee. Every contributor receives their exact unspent ADA and the sponsor receives the reserve.",
      }),
    );
    if (!(await confirmOrAbort(yes, "Sign and submit this Refund transaction?"))) {
      return;
    }
    await builtTx.built.sign();
    const txHash = await submitSignedTx({ tx: builtTx.built });
    console.log(`Submitted ${txHash}. Waiting for confirmation...`);
    await waitForTx(provider, txHash, walletAddress);
    console.log(`Refund confirmed! Campaign ${live.id} is now closed.`);
    console.log(`  tx: ${txHash}`);
    return;
  }

  const myKeyHash = paymentKeyHashOf(walletAddress);
  const selectedApprovers = selectApproversForAction(
    approversArg,
    terms.approvers,
    terms.quorum,
    myKeyHash,
  );

  const builtTx = await buildRefundTx({
    provider,
    network,
    protocol,
    payer: wallet,
    live,
    approvers: selectedApprovers,
    referenceScriptHint: referenceHint,
  });

  const willExport =
    outPath !== undefined ||
    terms.quorum > 1 ||
    !selectedApprovers.includes(myKeyHash);
  console.log(
    formatTxSummary(builtTx.summary, {
      title: terms.title,
      earlyRefund: true,
      callerNote: "No protocol fee is charged on refunds.",
    }),
  );

  const question = willExport
    ? "Sign this early Refund transaction and export the payload?"
    : "Sign and submit this early Refund transaction?";
  if (!(await confirmOrAbort(yes, question))) return;

  await finishMultisigAction({
    env,
    provider,
    wallet,
    walletAddress,
    built: builtTx.built,
    approvers: terms.approvers,
    quorum: terms.quorum,
    outPath,
    actionName: "Early Refund",
  });
}

// --------------------------- Idempotent Deploy -------------------------------

const STRICT_UINT_RE = /^\d+$/;

function parseNonNegativeInt(raw: string, label: string): number {
  if (!STRICT_UINT_RE.test(raw)) {
    throw new Error(`${label} must be a non-negative base-10 integer.`);
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${label} exceeds safe integer range.`);
  }
  return parsed;
}

function deploymentNetworkOf(env: ReadOnlyEnv): DeploymentNetwork {
  return env.provider.kind === "yaci" ? "devnet" : env.network;
}

function requireMainnetConfirmation(env: ReadOnlyEnv, confirmMainnet: boolean): void {
  if (env.network === "mainnet" && env.provider.kind !== "yaci" && !confirmMainnet) {
    throw new Error(
      "Refusing to submit a mainnet governance transaction without --confirm-mainnet.",
    );
  }
}

async function cmdDeploy(opts: {
  fee?: number;
  minQuorum?: number;
  maxContributors?: number;
  feeTo?: string;
  delay: number;
  yes: boolean;
  confirmMainnet?: boolean;
  allowScriptFeeTo?: boolean;
}): Promise<void> {
  if (!hasCampaignValidator()) {
    throw new Error(
      "Campaign validator is not in the bundled blueprint. Build on-chain first (`just build`).",
    );
  }

  const env = requireEnv();
  requireMainnetConfirmation(env, opts.confirmMainnet ?? false);
  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);
  const walletAddress = await wallet.getChangeAddress();

  await ensureDevnetFunded(provider, walletAddress);

  const baseRules = defaultRules(opts.feeTo ?? walletAddress);
  const requestedRules: Rules = {
    open: true,
    minQuorum: opts.minQuorum ?? baseRules.minQuorum,
    maxContributors: opts.maxContributors ?? baseRules.maxContributors,
    fee: opts.fee ?? baseRules.fee,
    feeTo: opts.feeTo ?? baseRules.feeTo,
  };

  if (isScriptFeeRecipient(requestedRules.feeTo) && !opts.allowScriptFeeTo) {
    throw new Error(
      "Refusing script feeTo address without --allow-script-fee-to: campaign payouts send ADA-only outputs with NoDatum, which permanently locks fees at datum-requiring scripts.",
    );
  }

  const resolved = resolveSettingsDeployment(env);

  const result = await runDeploy({
    network: env.network,
    networkId: env.networkId,
    walletAddress,
    requestedRules,
    applyDelay: opts.delay,
    existingDeployment: resolved?.deployment ?? null,
    existingReferenceHint: resolved?.registry?.referenceScript,
    findSettingsUtxo: (ref) => findSettingsUtxo(provider, ref),
    launchSettings: (rules, applyDelay) =>
      launchSettings({ provider, wallet, network, rules, applyDelay }),
    saveDeployment: (deployment) => saveDeployment(deployment),
    resolveProtocol: (settings) =>
      resolveCampaignProtocol({ settings, networkId: env.networkId }),
    findReferenceScript: (protocol, hint) =>
      findReferenceScript(provider, protocol, hint),
    buildPublishScript: (protocol) =>
      buildPublishScriptTx({
        provider,
        network,
        protocol,
        payer: wallet,
        referenceScriptUtxo: null,
      }),
    confirmAndSubmit: async (step, summaryText, built, waitAddress) => {
      console.log(summaryText);
      const label =
        step === "settings"
          ? "Sign and submit Settings launch transaction?"
          : "Sign and submit reference script publish transaction?";
      const ok = await confirmOrAbort(opts.yes, label);
      if (!ok) {
        throw new Error("Deployment aborted by user.");
      }
      await built.sign();
      await built.submit({ submitter: wallet });
      console.log(`Submitted ${built.txHash}. Waiting for confirmation...`);
      await waitForTx(provider, built.txHash, waitAddress);
      return built.txHash;
    },
    log: (line) => console.log(line),
  });

  console.log("");
  console.log(
    `Deploy complete (${result.settingsReused ? "Settings reused" : "Settings launched"}, ` +
      `${result.referenceScriptReused ? "reference script reused" : "reference script published"}).`,
  );
  console.log("");
  console.log("Paste into off-chain/src/deployments.ts (inside DEPLOYMENTS):");
  console.log(result.tsBlock);
  console.log("");
  console.log("Paste into README.md (Deployed on Preprod table):");
  console.log(result.readmeRows);
}

// --------------------------- Legacy Settings commands ------------------------

type ParsedRuleArgs = {
  rules: Rules;
  confirmMainnet: boolean;
  allowScriptFeeTo: boolean;
};

function parseRuleFlags(args: string[], base: Rules): ParsedRuleArgs {
  const next: Rules = { ...base };
  let confirmMainnet = false;
  let allowScriptFeeTo = false;
  for (let i = 0; i < args.length; ) {
    const flag = args[i];
    if (flag === "--confirm-mainnet") {
      confirmMainnet = true;
      i += 1;
      continue;
    }
    if (flag === "--allow-script-fee-to") {
      allowScriptFeeTo = true;
      i += 1;
      continue;
    }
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
        next.minQuorum = parseNonNegativeInt(value, "--min-quorum");
        break;
      case "--max-contributors":
        next.maxContributors = parseNonNegativeInt(value, "--max-contributors");
        break;
      case "--fee":
        next.fee = parseNonNegativeInt(value, "--fee");
        break;
      case "--fee-to":
        next.feeTo = value;
        break;
      default:
        throw new Error(
          `Unknown option "${flag}". Use --open, --min-quorum, --max-contributors, --fee, --fee-to, --confirm-mainnet, --allow-script-fee-to.`,
        );
    }
    i += 2;
  }
  return { rules: next, confirmMainnet, allowScriptFeeTo };
}

async function connectSettings(confirmMainnet = false) {
  const env = requireEnv();
  requireMainnetConfirmation(env, confirmMainnet);
  const deployment =
    resolveSettingsDeployment(env)?.deployment ??
    loadDeployment(DEPLOYMENT_FILE, {
      network: deploymentNetworkOf(env),
      networkId: env.networkId,
    });
  if (deployment === null) {
    throw new Error(
      `No Settings instance (${DEPLOYMENT_FILE} missing). Launch one first: npm run --silent start -- settings-init`,
    );
  }
  return createSettingsFromEnv({ env, deployment });
}

async function settingsInit(
  applyDelay: number,
  options: { force?: boolean; confirmMainnet?: boolean } = {},
): Promise<void> {
  const env = requireEnv();
  requireMainnetConfirmation(env, options.confirmMainnet ?? false);
  if (existsSync(DEPLOYMENT_FILE) && !options.force) {
    throw new Error(
      `${DEPLOYMENT_FILE} already exists. Refusing to overwrite without --force.`,
    );
  }

  const { wallet, provider } = await createWalletFromEnv(env);

  const address = await wallet.getChangeAddress();
  await ensureDevnetFunded(provider, address);

  const initialRules = defaultRules(address);
  const { built, deployment, rules } = await launchSettings({
    provider,
    wallet,
    network: await resolveNetwork(env, provider),
    rules: initialRules,
    applyDelay,
  });
  const ref = settingsRefFor(deployment, env.networkId);
  const persistedDeployment = {
    ...deployment,
    network: deploymentNetworkOf(env),
    networkId: env.networkId,
    policyId: ref.policyId,
  };

  await built.sign();
  await built.submit();
  // Persist immediately after submit so a timeout in waitForTx cannot lose the on-chain coordinates.
  saveDeployment(persistedDeployment);

  const { txHash } = built;
  await waitForTx(provider, txHash, address);

  console.log(`Settings launched: ${formatRules(rules)}`);
  console.log(`  tx: ${txHash}`);
  console.log(`  saved to ${DEPLOYMENT_FILE}.`);
}

async function settingsPropose(args: string[]): Promise<{
  applyAfter: number | null;
  confirmMainnet: boolean;
}> {
  const confirmMainnet = args.includes("--confirm-mainnet");
  const { settings, provider, wallet } = await connectSettings(confirmMainnet);
  const address = await wallet.getChangeAddress();
  const state = await settings.read();
  const parsed = parseRuleFlags(args, state.rules);
  const nextRules = parsed.rules;

  if (isScriptFeeRecipient(nextRules.feeTo) && !parsed.allowScriptFeeTo) {
    throw new Error(
      "Refusing script feeTo address without --allow-script-fee-to: campaign payouts send ADA-only outputs with NoDatum, which permanently locks fees at datum-requiring scripts.",
    );
  }

  if (rulesEqual(state.rules, nextRules) && state.pending === null) {
    console.log(`Settings already match (${formatRules(nextRules)}); nothing to do.`);
    return { applyAfter: null, confirmMainnet: parsed.confirmMainnet };
  }
  if (state.pending && rulesEqual(state.pending.rules, nextRules)) {
    console.log(
      `Proposal already pending (${formatRules(nextRules)}); apply after ${new Date(state.pending.applyAfter).toISOString()}.`,
    );
    return { applyAfter: state.pending.applyAfter, confirmMainnet: parsed.confirmMainnet };
  }

  const proposal = await settings.propose(nextRules, proposeTtlMs(provider));
  await proposal.built.sign();
  await proposal.built.submit();
  const proposeTx = proposal.built.txHash;
  console.log(`Proposed: ${formatRules(nextRules)}`);
  console.log(`  tx: ${proposeTx}`);
  console.log(`  apply after: ${new Date(proposal.applyAfter).toISOString()}`);
  await waitForTx(provider, proposeTx, address);
  return { applyAfter: proposal.applyAfter, confirmMainnet: parsed.confirmMainnet };
}

async function settingsApply(
  options: { confirmMainnet?: boolean } = {},
): Promise<void> {
  const { settings, provider, wallet } = await connectSettings(
    options.confirmMainnet ?? false,
  );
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
  const { applyAfter, confirmMainnet } = await settingsPropose(args);
  if (applyAfter !== null) {
    await settingsApply({ confirmMainnet });
  }
}

// --------------------------- Entry point -------------------------------------

async function main(): Promise<void> {
  const cmd = parseCliArgs(process.argv.slice(2));

  switch (cmd.kind) {
    case "help":
      console.log(formatUsage());
      return;
    case "status":
      await printStatus();
      return;
    case "list":
      await cmdListCampaigns();
      return;
    case "show":
      await cmdShowCampaign(cmd.id);
      return;
    case "create":
      await cmdCreate(cmd.file, cmd.yes);
      return;
    case "contribute":
      await cmdContribute(cmd.id, cmd.units, cmd.refundTo, cmd.yes);
      return;
    case "pay":
      await cmdPay(cmd.id, cmd.evidence, cmd.approvers, cmd.out, cmd.yes);
      return;
    case "sign":
      await cmdSign(cmd.file, cmd.out, cmd.yes);
      return;
    case "submit":
      await cmdSubmit(cmd.file, cmd.yes);
      return;
    case "refund":
      await cmdRefund(cmd.id, cmd.early, cmd.approvers, cmd.out, cmd.yes);
      return;
    case "deploy":
      await cmdDeploy(cmd);
      return;
    case "settings-init":
      await settingsInit(cmd.delay, {
        force: cmd.force,
        confirmMainnet: cmd.confirmMainnet,
      });
      return;
    case "settings-propose":
      await settingsPropose(cmd.args);
      return;
    case "settings-apply":
      await settingsApply({ confirmMainnet: cmd.confirmMainnet });
      return;
    case "settings-set":
      await settingsSet(cmd.args);
      return;
    default: {
      const _exhaustive: never = cmd;
      throw new Error(`Unhandled command: ${String(_exhaustive)}`);
    }
  }
}

main().catch((err) => {
  console.error(formatCliError(err));
  process.exit(1);
});
