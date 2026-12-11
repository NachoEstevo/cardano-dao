import { createHash } from "node:crypto";
import { link, lstat, mkdtemp, readFile, realpath, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { core, KoiosProvider, networkConfig } from "@meshsdk/core";
import {
  buildPublishScriptTx, bundledBlueprint, CAMPAIGN_VALIDATOR_SUFFIX, decodeSettings,
  defaultRules, fetchAddressUtxosChecked, findReferenceScript, findSettingsUtxo, findValidator,
  getDeployment, holdsSettingsNft, isMatchingReferenceScriptUtxo, launchSettings,
  resolveCampaignProtocol, rulesEqual, settingsRefFor, validateSettingsDeployment,
} from "../src/index.ts";

const HASH = /^[0-9a-f]{64}$/;
const SETTINGS = "settings";
const REFERENCE = "campaign-reference";
const APPLY_DELAY = 0;

const outpoint = ({ txHash, outputIndex }) => `${txHash}#${outputIndex}`;
const sameOutput = (a, b) => outpoint(a) === outpoint(b);
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const adaOnly = ({ amount, plutusData, dataHash, scriptRef, scriptHash }) =>
  amount.length === 1 && amount[0].unit === "lovelace" && /^[1-9]\d*$/.test(amount[0].quantity) &&
  !plutusData && !dataHash && !scriptRef && !scriptHash;

function paymentKey(address) {
  const error = new Error("Supply a Shelley payment-key address beginning with addr_test1, funded on Preprod.");
  if (typeof address !== "string" || !/^addr_test1[0-9a-z]{50,110}$/.test(address)) throw error;
  let parsed;
  try { parsed = core.Cardano.Address.fromBech32(address); } catch { throw error; }
  const credential = (parsed.asBase() ?? parsed.asEnterprise())?.getPaymentCredential();
  if (parsed.getNetworkId() !== 0 || credential?.type !== core.Cardano.CredentialType.KeyHash ||
      parsed.toBech32() !== address) throw error;
  return String(credential.hash);
}

async function artifact(path) {
  const info = await lstat(path).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (info === null) return null;
  if (!info.isFile() || info.size > 256_000) throw new Error(`Invalid deployment file ${path}.`);
  return readFile(path, "utf8");
}

// Publish a complete file without replacing another invocation's state.
async function save(directory, name, text) {
  const path = join(directory, name);
  const found = await artifact(path);
  if (found === text) return;
  if (found !== null) throw new Error(`Deployment file differs: ${path}. Keep the original directory for reconciliation.`);
  const temp = await mkdtemp(join(directory, ".prepare-eternl-"));
  const source = join(temp, name);
  try {
    await writeFile(source, text, { flag: "wx", mode: 0o600 });
    await link(source, path).catch(async (error) => {
      if (error.code !== "EEXIST" || await artifact(path) !== text) throw error;
    });
  } finally {
    await unlink(source).catch((error) => { if (error.code !== "ENOENT") throw error; });
    await rmdir(temp);
  }
}

function parseTransaction(cbor, txHash) {
  if (typeof cbor !== "string" || !/^(?:[0-9a-f]{2})+$/i.test(cbor) || !HASH.test(txHash)) {
    throw new Error("Invalid deployment transaction bytes or ID.");
  }
  const raw = core.TxCBOR(cbor);
  const originalBody = core.HexBlob.fromBytes(core.readTransactionItems(raw).top.items[0]);
  if (core.blake2b.hash(originalBody, 32).toString() !== txHash) {
    throw new Error(`Transaction body differs from expected ID ${txHash}.`);
  }
  const transaction = core.Transaction.fromCbor(raw);
  return { transaction, body: transaction.body().toCore(), outputs: core.getTransactionOutputs(raw) };
}

async function loadDraft(directory, kind, config) {
  const record = await artifact(join(directory, `${kind}.draft.json`));
  const hex = await artifact(join(directory, `${kind}.cbor`));
  if (record === null) {
    if (hex !== null) throw new Error(`Missing ${kind}.draft.json. Restore it before continuing.`);
    return null;
  }
  const draft = JSON.parse(record);
  if (draft?.kind !== kind || Object.keys(config).some((key) => draft.config?.[key] !== config[key])) {
    throw new Error(`The ${kind} draft belongs to a different owner, chain, or protocol configuration.`);
  }
  if (hex !== null && hex !== `${draft.cbor}\n`) throw new Error(`The ${kind}.cbor file differs from its draft.`);
  return draft;
}

function verifyOutput({ body, outputs }, point, deployment, protocol, rules, initial) {
  const utxo = outputs.find(({ input }) => sameOutput(input, point));
  if (!utxo) throw new Error(`Missing deployment output ${outpoint(point)}.`);
  if (initial) {
    const ref = protocol.settings;
    if (!holdsSettingsNft(utxo, ref) || !utxo.output.plutusData ||
        body.mint?.size !== 1 || body.mint.get(ref.policyId + ref.tokenName) !== 1n ||
        !body.inputs.some(({ txId, index }) =>
          txId === deployment.seedUtxo.txHash && index === deployment.seedUtxo.outputIndex)) {
      throw new Error("Settings launch does not mint the expected NFT from the recorded seed input.");
    }
    const { state } = decodeSettings(utxo.output.plutusData, 0);
    if (state.pending !== null || !rulesEqual(state.rules, rules)) {
      throw new Error("Settings launch rules differ from the expected defaults.");
    }
  } else if (utxo.output.plutusData || utxo.output.dataHash || !isMatchingReferenceScriptUtxo(utxo, protocol)) {
    throw new Error(`Output ${outpoint(point)} does not hold the expected campaign reference script.`);
  }
}

function verifyDraft(draft, deployment, protocol, rules) {
  const record = parseTransaction(draft.cbor, draft.txHash);
  const { body, transaction } = record;
  const witness = transaction.witnessSet().toCore();
  const initial = draft.kind === SETTINGS;
  if (!transaction.isValid() || witness.signatures.size || witness.bootstrap?.length ||
      (body.networkId !== undefined && body.networkId !== 0)) {
    throw new Error("Expected an unsigned deployment transaction for a test network.");
  }
  if (!initial && draft.scriptHash !== protocol.scriptHash) {
    throw new Error("The reference draft belongs to a different campaign script.");
  }
  verifyOutput(record, { txHash: draft.txHash, outputIndex: 0 }, deployment, protocol, rules, initial);
  return body;
}

async function presentDraft(directory, draft, body, provider, owner, protocol, rebuild) {
  const funded = await funding(provider, owner, 0);
  const refs = new Set([...body.inputs, ...(body.collaterals ?? [])].map(({ txId, index }) => `${txId}#${index}`));
  const utxos = funded.utxos.filter(({ input }) => refs.has(outpoint(input)));
  if (new Set(utxos.map(({ input }) => outpoint(input))).size !== refs.size) {
    throw new Error(`Transaction ${draft.txHash} is not confirmed and some inputs are unavailable. ` +
      "Recheck the same directory after the indexer catches up.");
  }
  // Reconcile saved bytes against the actual inputs and current ledger parameters before showing them again.
  if (rebuild && await rebuild({ changeAddress: owner, utxos }) !== draft.cbor) {
    throw new Error(`Cannot reproduce the unsigned transaction ${draft.txHash}. Keep the original directory.`);
  }
  const name = `${draft.kind}.cbor`;
  await save(directory, `${draft.kind}.draft.json`, json(draft));
  await save(directory, name, `${draft.cbor}\n`);
  return {
    status: "unsigned", network: draft.config.network, owner, purpose: draft.kind,
    txHash: draft.txHash, file: join(directory, name), outputIndex: 0,
    address: draft.kind === SETTINGS ? protocol.settings.address : protocol.address,
    scriptHash: draft.kind === SETTINGS ? protocol.settings.policyId : protocol.scriptHash,
    depositLovelace: body.outputs[0].value.coins.toString(), feeLovelace: body.fee.toString(),
    changeLovelace: body.outputs.slice(1).reduce((total, output) => total + output.value.coins, 0n).toString(),
    totalCollateralLovelace: body.totalCollateral?.toString(),
  };
}

async function funding(provider, owner, count) {
  const utxos = (await fetchAddressUtxosChecked(provider, owner))
    .filter(({ output }) => output.address === owner && adaOnly(output))
    .sort((a, b) => Number(BigInt(b.output.amount[0].quantity) - BigInt(a.output.amount[0].quantity)) ||
      outpoint(a.input).localeCompare(outpoint(b.input)));
  if (utxos.length < count) throw new Error(`Fund the same owner address with ${count} separate ADA-only outputs.`);
  return { changeAddress: owner, utxos };
}

async function verifyReceipt(readConfirmed, point, deployment, protocol, rules, initial) {
  const confirmed = await readConfirmed(point.txHash);
  if (confirmed === null) return false;
  if (!confirmed.valid) throw new Error(`Transaction ${point.txHash} failed on chain. Keep the deployment files.`);
  verifyOutput(confirmed, point, deployment, protocol, rules, initial);
  return true;
}

// The CLI fixes Preprod. The injected chain reader also lets a local fixture exercise the same flow.
export async function prepareEternlDeployment({ owner, directory, provider, network, readConfirmed }) {
  const authKeyHash = paymentKey(owner);
  directory = await realpath(directory);
  if (!(await stat(directory)).isDirectory()) throw new Error("Supply an existing output directory.");
  const chain = networkConfig(network);
  const networkName = chain.name;
  if (networkName !== "preprod" && networkName !== "devnet") throw new Error("Only Preprod deployment is supported.");
  if (!bundledBlueprint) throw new Error("Campaign blueprint is missing. Run just build-on-chain first.");
  const blueprint = findValidator(bundledBlueprint, CAMPAIGN_VALIDATOR_SUFFIX);
  const config = { owner, network: networkName, magic: chain.magic, applyDelay: APPLY_DELAY,
    blueprintHash: createHash("sha256").update(blueprint).digest("hex") };
  const rules = defaultRules(owner);
  const reader = {
    fetchAddressUTxOs: provider.fetchAddressUTxOs.bind(provider),
    fetchUTxOs: provider.fetchUTxOs.bind(provider),
    fetchProtocolParameters: provider.fetchProtocolParameters.bind(provider),
    fetchCostModels: provider.fetchCostModels.bind(provider),
  };
  const registered = networkName === "preprod" ? getDeployment("preprod") : null;
  let settings = await loadDraft(directory, SETTINGS, config);
  let reference = await loadDraft(directory, REFERENCE, config);
  const saved = await artifact(join(directory, "settings.json"));
  const previousSettings = Boolean(settings);
  const makeSettings = (wallet) => launchSettings({ provider: reader, wallet, network, rules, applyDelay: APPLY_DELAY });
  if (!settings && !registered) {
    if (reference || saved !== null) {
      throw new Error("Restore the original Settings draft before continuing.");
    }
    const wallet = await funding(provider, owner, 2);
    const { built, deployment } = await makeSettings(wallet);
    settings = { kind: SETTINGS, config, deployment, txHash: built.txHash, cbor: built.tx };
  }

  const expectedNetwork = { network: networkName, networkId: 0 };
  const deployment = validateSettingsDeployment(settings?.deployment ?? registered?.settings, expectedNetwork);
  if (deployment.authKeyHash !== authKeyHash || deployment.applyDelay !== APPLY_DELAY || deployment.pendingDeployment) {
    throw new Error("Settings owner or apply delay differs from this deployment request.");
  }
  const settingsRef = settingsRefFor(deployment, 0);
  const protocol = resolveCampaignProtocol({ settings: settingsRef, networkId: 0 });
  const launchHash = settings?.txHash ?? deployment.launchTxHash;
  if (!HASH.test(launchHash ?? "")) throw new Error("The Settings launch transaction ID is required.");
  if (registered && (registered.settings.launchTxHash !== launchHash || registered.scriptHash !== protocol.scriptHash)) {
    throw new Error("Settings draft or blueprint differs from the registered Preprod deployment.");
  }
  const settingsBody = settings && verifyDraft(settings, deployment, protocol, rules);
  const launchPoint = { txHash: launchHash, outputIndex: 0 };
  if (!await verifyReceipt(readConfirmed, launchPoint, deployment, protocol, rules, true)) {
    if (!settings || registered || reference || saved !== null) {
      throw new Error(`Awaiting confirmation of Settings launch ${launchHash}.`);
    }
    const rebuild = previousSettings ? async (payer) => (await makeSettings(payer)).built.tx : null;
    return presentDraft(directory, settings, settingsBody, provider, owner, protocol, rebuild);
  }
  const live = await findSettingsUtxo(provider, settingsRef);
  if (!live) throw new Error(`The Settings NFT is not live at ${settingsRef.address}.`);
  const { state } = decodeSettings(live.output.plutusData, 0);
  if (!rulesEqual(state.rules, rules) || (state.pending && !rulesEqual(state.pending.rules, rules))) {
    throw new Error("Live or proposed Settings rules differ from the deployment defaults.");
  }

  const final = saved === null ? null : validateSettingsDeployment(JSON.parse(saved), expectedNetwork);
  if (final && (final.launchTxHash !== launchHash || final.policyId !== settingsRef.policyId || !final.referenceScript)) {
    throw new Error("The saved descriptor differs from the confirmed Settings deployment.");
  }
  const recorded = registered?.referenceScript ?? final?.referenceScript;
  if (recorded && final && !sameOutput(final.referenceScript, recorded)) {
    throw new Error("The saved campaign reference differs from the registered Preprod deployment.");
  }
  const prepared = reference ? { txHash: reference.txHash, outputIndex: 0 } : null;
  const existing = await findReferenceScript(provider, protocol, recorded ?? prepared ?? undefined);
  if (recorded && (!existing || !sameOutput(existing.input, recorded))) {
    throw new Error(`The recorded campaign reference ${outpoint(recorded)} is not live.`);
  }
  const confirmReference = (point) => verifyReceipt(readConfirmed, point, deployment, protocol, rules, false);
  const previousReference = Boolean(reference);
  const makeReference = (payer) => buildPublishScriptTx({ provider: reader, payer, network, protocol });
  if (prepared && !recorded && (!existing || !sameOutput(existing.input, prepared)) && await confirmReference(prepared)) {
    throw new Error(`The confirmed campaign reference ${outpoint(prepared)} is not live.`);
  }
  if (!existing) {
    if (!reference) {
      const { txHash, cbor } = await makeReference(await funding(provider, owner, 1));
      reference = { kind: REFERENCE, config, scriptHash: protocol.scriptHash, txHash, cbor };
    }
    const body = verifyDraft(reference, deployment, protocol, rules);
    const rebuild = previousReference ? async (payer) => (await makeReference(payer)).cbor : null;
    return presentDraft(directory, reference, body, provider, owner, protocol, rebuild);
  }
  const referencePoint = existing.input;
  if (!await confirmReference(referencePoint)) {
    throw new Error(`Awaiting confirmation of reference ${outpoint(referencePoint)}.`);
  }
  const { seedUtxo, applyDelay } = deployment;
  const descriptor = { seedUtxo, authKeyHash, applyDelay, launchTxHash: launchHash,
    referenceScript: { txHash: referencePoint.txHash, outputIndex: referencePoint.outputIndex },
    network: networkName, networkId: 0, policyId: settingsRef.policyId };
  await save(directory, "settings.json", json(descriptor));
  return {
    status: "confirmed", network: networkName, owner, file: join(directory, "settings.json"),
    settings: { ...settingsRef, unit: settingsRef.policyId + settingsRef.tokenName,
      launch: launchPoint, live: live.input, rules },
    campaign: { address: protocol.address, scriptHash: protocol.scriptHash, reference: referencePoint },
  };
}

async function main() {
  const [owner, directory, ...extra] = process.argv.slice(2);
  if (!owner || !directory || extra.length > 0) {
    throw new Error("Usage: just -f off-chain/Justfile prepare-eternl <owner-address> <output-directory>");
  }
  paymentKey(owner);
  const provider = new KoiosProvider("preprod");
  const genesis = await provider.get("genesis");
  if (!Array.isArray(genesis) || genesis.length !== 1 || String(genesis[0].networkmagic) !== "1") {
    throw new Error("Koios did not identify the chain as Preprod (magic 1).");
  }
  const readConfirmed = async (txHash) => {
    const rows = await provider.post("tx_cbor", { _tx_hashes: [txHash] });
    if (Array.isArray(rows) && rows.length === 0) return null;
    const row = rows?.[0];
    if (!Array.isArray(rows) || rows.length !== 1 || row?.tx_hash !== txHash || !HASH.test(row?.block_hash ?? "")) {
      throw new Error(`Koios did not return a confirmed block for ${txHash}.`);
    }
    const record = parseTransaction(row.cbor, txHash);
    const valid = record.transaction.isValid();
    if (row.valid_contract !== undefined && row.valid_contract !== valid) {
      throw new Error(`Koios returned inconsistent execution status for ${txHash}.`);
    }
    return { ...record, valid };
  };
  const result = await prepareEternlDeployment({ owner, directory, provider, network: "preprod", readConfirmed });
  console.log(json(result).trimEnd());
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
