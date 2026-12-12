import {
  awaitTransactionConfirmation, core, type IFetcher, type ISubmitter, KoiosProvider, networkConfig, type NetworkInput, type UTxO, YaciProvider,
} from "@meshsdk/core";
import { inspectCosignTxStrict, type ReviewContext, type StrictCosignContext, type StrictCosignReview } from "./cosign-strict.js";
import { parseAddress } from "./datum.js";
import { assertLaunchDeployment } from "./launch.js";
import { inspectLaunchTxStrict, type StrictLaunchReview } from "./launch-cosign.js";
import { listCampaigns, type CampaignProtocol } from "./protocol.js";
import { chainTime, findSettingsUtxo, parseBlockTimeMs } from "./settings.js";
import { defaultCosignTtlMs } from "./transactions.js";

type Ref = UTxO["input"];
export type CosignWallet = Omit<StrictCosignContext["wallet"], "signer">;
export type { StrictCosignReview } from "./cosign-strict.js";
export type { StrictLaunchReview } from "./launch-cosign.js";

/** A fixed verification message safe to display to a person inspecting the transaction. */
export class CosignReviewError extends Error {}

const id = (r: Ref) => r.txHash + "#" + r.outputIndex;
const MAX_FEE = 2_000_000n;
const MAX_COLLATERAL = 5_000_000n;
const completeLiveReviews = new WeakSet<StrictCosignReview>();
const completeLaunches = new WeakSet<StrictLaunchReview>();

function checkedHex(raw: unknown, maxBytes: number) {
  if (typeof raw !== "string" || raw.length > 2 * maxBytes || !/^(?:[0-9a-f]{2})+$/i.test(raw)) {
    throw new CosignReviewError("The chain provider did not return the original transaction bytes.");
  }
  return core.HexBlob(raw.toLowerCase());
}

async function yaciBody(provider: YaciProvider, hash: string) {
  const info = await provider.get(`txs/${hash}`);
  if (info?.hash !== hash || !Number.isSafeInteger(info.block_height) || info.block_height < 0) throw new CosignReviewError("The chain did not locate the input transaction.");
  const block = await provider.get(`blocks/${info.block_height}`);
  if (typeof block?.hash !== "string" || !/^[0-9a-f]{64}$/.test(block.hash)) throw new CosignReviewError("The input block could not be located.");
  const raw = await provider.get(`blocks/${block.hash}/cbor/hex`);
  const reader = new core.CborReader(checkedHex(raw?.cborHex, 1024 * 1024));
  reader.readStartArray(); // Hard-fork envelope [era, block].
  reader.readUInt();
  reader.readStartArray(); // Conway block [header, transaction bodies, witness sets, ...].
  reader.skipValue();
  reader.readStartArray();
  while (reader.peekState() !== core.Serialization.CborReaderState.EndArray) {
    const body = core.HexBlob.fromBytes(reader.readEncodedValue());
    if (core.blake2b.hash(body, 32).toString() === hash) return body;
  }
  throw new CosignReviewError("The original input transaction was not found in its block.");
}

async function parentBody(provider: IFetcher, hash: string) {
  let body: core.HexBlob;
  if (provider instanceof YaciProvider) {
    body = await yaciBody(provider, hash);
  } else {
    const response = provider instanceof KoiosProvider
      ? (await provider.post("tx_cbor", { _tx_hashes: [hash] }))?.[0]
      : await provider.get(`txs/${hash}/cbor`);
    const full = checkedHex(response?.cbor, 65536);
    body = core.HexBlob.fromBytes(core.readTransactionItems(full).top.items[0]!);
  }
  // The hash is taken over the original bytes, including any noncanonical map ordering.
  if (core.blake2b.hash(body, 32).toString() !== hash) {
    throw new CosignReviewError("The input does not match the original transaction on this chain.");
  }
  return { body, tx: core.TransactionBody.fromCbor(body) };
}

function unspentReader(provider: IFetcher) {
  // A new reader is created for every inspection, including the one just before signing.
  const parents = new Map<string, ReturnType<typeof parentBody>>();
  const byAddress = new Map<string, Promise<UTxO[]>>();
  const outpoints = new Map<string, Promise<{ body: string; address: string }>>();
  async function resolve(ref: Ref) {
    let parent = parents.get(ref.txHash);
    if (!parent) {
      parent = parentBody(provider, ref.txHash);
      parents.set(ref.txHash, parent);
    }
    const { body, tx } = await parent;
    const outputs = tx.outputs();
    const previous = ref.outputIndex === outputs.length ? tx.collateralReturn() : outputs[ref.outputIndex];
    if (!previous) throw new CosignReviewError("A transaction input has no matching original output.");
    const address = previous.address().toBech32();
    let available = byAddress.get(address);
    if (!available) {
      available = provider.fetchAddressUTxOs(address);
      byAddress.set(address, available);
    }
    if (!(await available).some(u => id(u.input) === id(ref))) {
      throw new CosignReviewError("A transaction input is no longer unspent on this chain.");
    }
    return { body, address: String(address) };
  }
  return (ref: Ref) => {
    let result = outpoints.get(id(ref));
    if (!result) {
      result = resolve(ref);
      outpoints.set(id(ref), result);
    }
    return result;
  };
}

type LiveOptions = {
  provider: IFetcher; network: NetworkInput; protocol: CampaignProtocol; wallet: CosignWallet | null;
};

function readTransaction(cbor: string) {
  if (cbor.length > 32768 || !/^(?:[0-9a-f]{2})+$/i.test(cbor)) throw new CosignReviewError("Invalid transaction bytes.");
  let transaction: core.Transaction;
  try {
    transaction = core.Transaction.fromCbor(core.TxCBOR(cbor));
  } catch {
    throw new CosignReviewError("The transaction bytes are incomplete or invalid.");
  }
  if (!transaction.isValid()) throw new CosignReviewError("This transaction has is_valid = false.");
  return transaction;
}

/** Routing hint only. Every launch must pass the full, independent inspection below. */
export function isLaunchRequest(cbor: string): boolean {
  try {
    const mint = readTransaction(cbor).body().mint();
    return !!mint && [...mint.values()].some(q => q > 0n);
  } catch { return false; }
}

async function reviewParameters(provider: IFetcher) {
  if (!(provider instanceof KoiosProvider)) {
    return Promise.all([chainTime(provider), provider.fetchProtocolParameters(Number.NaN), provider.fetchCostModels()]);
  }
  // Without an epoch Mesh requests a new tip for each call. A review must use
  // the same epoch for the clock, the fee schedule and the evaluator.
  try {
    const rows = await provider.get("tip");
    const epoch = rows?.[0]?.epoch_no;
    if (!Array.isArray(rows) || rows.length !== 1 || !Number.isSafeInteger(epoch) || epoch < 0) {
      throw new Error("Invalid Koios epoch.");
    }
    const now = parseBlockTimeMs(rows);
    const [params, models] = await Promise.all([
      provider.fetchProtocolParameters(epoch), provider.fetchCostModels(epoch),
    ]);
    if (params.epoch !== epoch) throw new Error("Mismatched fee schedule.");
    return [now, params, models] as const;
  } catch {
    throw new CosignReviewError("Could not verify the current Preprod epoch and protocol parameters. Inspect the transaction again.");
  }
}

async function reviewContext(transaction: core.Transaction, options: LiveOptions, read: ReturnType<typeof unspentReader>): Promise<ReviewContext> {
  const { provider, network, wallet } = options;
  const [now, params, models] = await reviewParameters(provider);
  if (Math.abs(Date.now() - now) > 180_000) throw new CosignReviewError("The chain tip is too far from the current time to approve this transaction.");
  const required = transaction.body().requiredSigners()?.values().map(k => k.value()) ?? [];
  const keys = wallet?.paymentKeys.map(k => k.toLowerCase()) ?? [];
  await core.Crypto.ready();
  const present = new Set(transaction.witnessSet().vkeys()?.values().map(w => core.Ed25519PublicKey.fromHex(w.vkey()).hash().hex()));
  const requested = keys.filter(k => required.includes(k));
  const signer = requested.find(k => !present.has(k)) ?? null;
  if (!models[2]?.length) throw new CosignReviewError("The provider did not supply a current Plutus V3 cost model.");
  const config = networkConfig(network);
  const evaluator = new core.OfflineEvaluatorScalus(provider, undefined, config.slotConfig, models);
  return {
    network, now, expiresBy: now + defaultCosignTtlMs(network),
    maxFee: MAX_FEE, maxCollateral: MAX_COLLATERAL,
    // Wallet isolation applies when asking for a new signature. A payer or any other
    // reader may still verify and relay an already complete transaction.
    wallet: { signer, paymentKeys: signer ? keys : [], inputs: signer ? wallet?.inputs ?? [] : [] },
    params, v3CostModel: models[2],
    readUnspent: async ref => (await read(ref)).body,
    evaluateTx: (tx, utxos) => evaluator.evaluateTx(tx, utxos),
  };
}

function liveReview<T extends StrictCosignReview | StrictLaunchReview>(result: T, completed: WeakSet<T>): Readonly<T> {
  const signWith: StrictCosignReview["signWith"] = sign => {
    if (Date.now() >= result.validUntil) throw new CosignReviewError("The transaction expired before the wallet could sign.");
    return result.signWith(sign);
  };
  const review = Object.freeze({ ...result, signWith });
  if (result.missing.length === 0) completed.add(review);
  return review;
}

/** Read current chain and wallet facts independently of any claims in the exchange envelope. */
export async function inspectLiveCosignTx(cbor: string, options: LiveOptions) {
  const { provider, protocol } = options;
  const transaction = readTransaction(cbor);
  const inputs = transaction.body().inputs().values().map(input => ({
    txHash: String(input.transactionId()), outputIndex: Number(input.index()),
  }));
  const spent = new Set(inputs.map(id));
  const read = unspentReader(provider);
  const [campaigns, context] = await Promise.all([listCampaigns(provider, protocol), reviewContext(transaction, options, read)]);
  const matches = campaigns.filter(c => spent.has(id(c.utxo.input)));
  if (matches.length !== 1) throw new CosignReviewError("The transaction must spend exactly one live campaign in this deployment.");
  const live = matches[0]!;
  const funding = inputs.find(ref => id(ref) !== id(live.utxo.input));
  if (!funding) throw new CosignReviewError("The fee payer must supply a funding input.");
  const payer = await read(funding);
  const key = parseAddress(payer.address)?.payment;
  if (key?.kind !== "key") throw new CosignReviewError("The fee payer must fund the transaction from a payment key.");
  const result = await inspectCosignTxStrict(cbor, {
    ...context, campaign: live.utxo, unit: live.unit, payer: { changeAddress: payer.address, paymentKeys: [key.hash] },
  });
  if (!result.ok) throw new CosignReviewError(result.reason);
  return { review: liveReview(result, completeLiveReviews), campaign: live };
}

export async function inspectLiveLaunchTx(cbor: string, options: LiveOptions): Promise<{ review: StrictLaunchReview }> {
  const { provider } = options;
  const { network, protocol, wallet } = structuredClone({ network: options.network, protocol: options.protocol, wallet: options.wallet });
  const transaction = readTransaction(cbor);
  assertLaunchDeployment(protocol, network);
  // Check the builder's canonical form without ever handing re-encoded bytes to a wallet.
  if (core.Transaction.fromCore(transaction.toCore()).toCbor() !== cbor.toLowerCase()) {
    throw new CosignReviewError("The campaign launch must use the canonical transaction format.");
  }
  const [settings, context] = await Promise.all([
    findSettingsUtxo(provider, protocol.settings),
    reviewContext(transaction, { provider, network, protocol, wallet }, unspentReader(provider)),
  ]);
  if (!settings) throw new CosignReviewError("The current Settings could not be found on this chain.");
  const result = await inspectLaunchTxStrict(cbor, context, protocol, structuredClone(settings));
  if (!result.ok) throw new CosignReviewError(result.reason);
  return { review: liveReview(result, completeLaunches) };
}

export async function submitReviewedCosign(review: StrictCosignReview, submitter: ISubmitter) {
  if (!completeLiveReviews.has(review)) throw new CosignReviewError("Inspect the fully signed transaction on its live chain before submitting.");
  return submitReviewed(review, submitter);
}

export async function submitReviewedLaunch(review: StrictLaunchReview, submitter: ISubmitter) {
  // A retry must establish that the same inputs and Settings are still live.
  if (!completeLaunches.delete(review)) throw new CosignReviewError("Inspect the fully signed transaction on its live chain before submitting.");
  return submitReviewed(review, submitter);
}

async function submitReviewed(review: StrictCosignReview | StrictLaunchReview, submitter: ISubmitter) {
  if (Date.now() >= review.validUntil) throw new CosignReviewError("The transaction expired before submission.");
  const submitted = await submitter.submitTx(review.cbor);
  if (submitted.toLowerCase() !== review.txHash) throw new CosignReviewError("The provider returned a different transaction ID.");
  return review.txHash;
}

/** Require both inclusion and successful script execution for the locally computed ID. */
export async function confirmCampaignTransaction(txHash: string, provider: IFetcher): Promise<void> {
  await awaitTransactionConfirmation(provider, txHash, { timeoutMs: 120_000 });
  let valid: unknown;
  if (provider instanceof YaciProvider) {
    // The Yaci Store 2.0.7 receipt uses "invalid", which this Mesh version does not map.
    const tx = await provider.get(`txs/${txHash}`);
    if (tx?.hash === txHash && Number.isSafeInteger(tx.block_height) && tx.block_height >= 0 && typeof tx.invalid === "boolean") {
      valid = !tx.invalid;
    }
  } else {
    const tx = await provider.fetchTxInfo(txHash);
    if (tx.hash === txHash && typeof tx.block === "string" && /^[0-9a-f]{64}$/i.test(tx.block)) valid = tx.validContract;
  }
  if (valid === false) throw Object.assign(new Error("Script execution failed on chain. The collateral was charged."), { code: "SCRIPT_FAILED" });
  if (valid !== true) throw new Error("The provider has not confirmed successful script execution.");
}
