import {
  CML, Data, Lucid, coreToTxOutput, coreToUtxo, getAddressDetails, validatorToAddress
} from '@lucid-evolution/lucid';
import { assemble, walletAddress } from '../wallet-api.js';
import { inspect } from '../verify-signatures.js';
import { verifySpend } from './lace-receipt.js';
import { action, cycle, funds, key, listingFor, price, publish, twoCycles } from './payments.js';

export const demoMerchant = 'addr_test1vqcpgqurwcl5ah4r4mt0nn5sdx4936gn0x5r4uneacu3c4sq7fs2u';
const vault = validatorToAddress('Preprod', cycle);
const period = 900_000;
const quoteDuration = 180_000;
const collateral = 5_000_000n;
const feeLimit = 1_000_000n;
const txHash = /^[a-f0-9]{64}$/;
const hex = /^(?:[a-f0-9]{2})+$/i;
const lovelaceOnly = utxo => utxo.assets.lovelace > 0n && Object.keys(utxo.assets).length === 1 &&
  !utxo.datum && !utxo.datumHash && !utxo.scriptRef;
const ref = ({ txHash, outputIndex }) => txHash + '#' + outputIndex;
const matches = (row, output) => row.tx_hash === output.txHash && row.tx_index === output.outputIndex &&
  row.address === output.address && row.value === output.assets.lovelace.toString();

export class LaceError extends Error {}

function requireLace(condition, message) {
  if (!condition) throw new LaceError(message);
}

function decodeWalletAddress(value) {
  try { return walletAddress(value); }
  catch { throw new LaceError('Select a Lace payment address on Cardano Preprod.'); }
}

function sameWallet(address, other) {
  const left = getAddressDetails(address);
  const right = getAddressDetails(other);
  return right.paymentCredential?.type === 'Key' && (left.paymentCredential.hash === right.paymentCredential.hash ||
    left.stakeCredential?.type === 'Key' && right.stakeCredential?.type === 'Key' &&
    left.stakeCredential.hash === right.stakeCredential.hash);
}

function paymentWitness(tx, expectedKey) {
  const signed = { hash: tx.toHash(), cbor: tx.toCBOR() };
  const { signers } = inspect(signed.hash, signed.cbor);
  requireLace(signers.length === 1 && signers[0] === expectedKey, 'The transaction requires a valid payment signature.');
  return signed;
}

function quote(tx, spending = false) {
  const body = tx.toTransaction().body();
  const fee = body.fee();
  requireLace(fee > 0n && fee <= feeLimit, 'The fee exceeds the 1 tADA limit.');
  if (spending) requireLace(body.total_collateral() > 0n && body.total_collateral() <= collateral,
    'Collateral exceeds the 5 tADA limit.');
  return Number(fee);
}

function depositCycles(hash, outputs, ownerHash, merchantHash) {
  const reserves = outputs.map((output, outputIndex) => ({ ...output, txHash: hash, outputIndex }))
    .filter(output => output.address === vault);
  requireLace(reserves.length === 2 && ownerHash !== merchantHash, 'The funding transaction does not match two Cardo reserves.');
  const cycles = reserves.map(input => {
    try {
      const datum = Data.from(input.datum);
      const [owner, merchant, policy, amount, from, to] = datum.fields;
      const start = Number(from);
      const end = Number(to);
      requireLace(datum.index === 0 && datum.fields.length === 6 && owner === ownerHash && merchant === merchantHash &&
        typeof policy === 'string' && /^[0-9a-f]{56}$/.test(policy) && amount === price &&
        input.assets.lovelace === amount && Object.keys(input.assets).length === 1 &&
        !input.scriptRef && typeof from === 'bigint' && Number.isSafeInteger(start) && start > 0 &&
        typeof to === 'bigint' && Number.isSafeInteger(end) && end === start + period,
      'The reserve does not match the lab terms.');
      return { input, outputIndex: input.outputIndex, start, end, amount: Number(amount), policy };
    } catch (error) {
      if (error instanceof LaceError) throw error;
      throw new LaceError('The reserve terms are invalid.');
    }
  }).sort((left, right) => left.start - right.start);
  requireLace(cycles[0].end === cycles[1].start && cycles[0].policy === cycles[1].policy,
    'The reserves belong to different subscriptions.');
  return cycles.map((item, i) => ({ ...item, index: i + 1 }));
}

const cycleReceipt = ({ index, outputIndex, start, end, amount }) => ({ index, outputIndex, start, end, amount });

export function createLaceApi({ provider, read, store, merchantKey, merchant = demoMerchant, now = Date.now }) {
  const merchantWallet = { address: merchant };
  const merchantHash = key(merchantWallet);
  let merchantEnabled = false;
  if (merchantKey) {
    try { merchantEnabled = CML.PrivateKey.from_bech32(merchantKey).to_public().hash().to_hex() === merchantHash; }
    catch { /* Fallo seguro si el comercio configurado es inválido. */ }
  }
  const clock = () => Math.floor(now() / 1000) * 1000;
  let publishing;
  const spending = new Map();

  function requireMerchant() {
    requireLace(merchantEnabled, 'The test merchant is disabled. Start Cardo Lace with the local Preprod key.');
  }

  async function merchantLucid() {
    requireMerchant();
    const lucid = await Lucid(provider, 'Preprod');
    lucid.selectWallet.fromPrivateKey(merchantKey);
    const wallet = (await lucid.wallet().getUtxos()).filter(utxo => utxo.address === merchant &&
      lovelaceOnly(utxo) && utxo.assets.lovelace <= 30_000_000n);
    lucid.overrideUTxOs(wallet);
    return { lucid, wallet };
  }

  async function indexedTransaction(hash) {
    const rows = await read('tx_cbor', { _tx_hashes: [hash] });
    return rows.find(row => row.tx_hash === hash && row.block_height > 0);
  }

  async function expiredTransaction(hash, known) {
    const recorded = known ?? await store.transaction(hash);
    if (!recorded || now() < recorded.expiresAt) return false;
    const body = CML.Transaction.from_cbor_hex(recorded.cbor).body();
    if (CML.hash_transaction(body).to_hex() !== hash || body.ttl() == null) return false;
    const [tip] = await read('tip');
    if (!Number.isSafeInteger(tip?.abs_slot) || BigInt(tip.abs_slot) < body.ttl() ||
        !Number.isSafeInteger(tip.block_time) || Math.abs(now() - tip.block_time * 1_000) > 120_000) return false;
    const inputs = body.inputs();
    const refs = Array.from({ length: inputs.len() }, (_, index) => {
      const input = inputs.get(index);
      return input.transaction_id().to_hex() + '#' + input.index();
    });
    const rows = await read('utxo_info', { _utxo_refs: refs, _extended: false });
    if (!refs.length || !refs.every(item => rows.some(row =>
      ref({ txHash: row.tx_hash, outputIndex: row.tx_index }) === item && row.is_spent === false))) return false;
    return !await indexedTransaction(hash);
  }

  async function transactionStatus(hash) {
    requireLace(typeof hash === 'string' && txHash.test(hash), 'The transaction hash is invalid.');
    const indexed = await indexedTransaction(hash);
    if (indexed) {
      inspect(hash, indexed.cbor);
      return { hash, status: 'confirmed' };
    }
    return { hash, status: await expiredTransaction(hash) ? 'expired' : 'pending' };
  }

  async function offer() {
    const record = await store.read();
    if (!record) return { status: 'missing', hash: null };
    const config = listingFor(record.seed, merchantWallet, 'Preprod');
    const found = (await provider.getUtxos(config.listing)).filter(u =>
      u.txHash === record.hash && u.assets[config.unit] === 1n && u.datum);
    const status = found.length === 1 ? 'ready' : await expiredTransaction(record.hash, record) ? 'expired' : 'pending';
    return { status, hash: record.hash, record, config, input: found[0] };
  }

  async function submit({ hash, cbor, expiresAt }) {
    // El hash es conocido antes de enviar. Un fallo de transporte no confirma el rechazo.
    const submitted = now() < expiresAt ? await provider.submitTx(cbor).catch(() => null) : null;
    if (submitted && submitted !== hash) throw new Error('Preprod returned an unexpected hash.');
    return { hash, status: 'pending' };
  }

  async function publishOffer() {
    requireMerchant();
    const existing = await offer();
    if (existing.status === 'ready') return { hash: existing.hash, status: 'ready' };
    if (existing.status === 'pending') return submit(existing.record);
    const { lucid, wallet } = await merchantLucid();
    const seed = wallet.find(u => u.assets.lovelace >= 6_000_000n);
    requireLace(seed, 'The merchant needs an output of at least 6 tADA and enough funds for the offer and collateral.');
    const config = listingFor(seed, merchantWallet, 'Preprod');
    const expiresAt = clock() + quoteDuration;
    const tx = await publish(lucid, seed, merchantWallet, config).pay.ToAddress(merchant, { lovelace: collateral })
      .validTo(expiresAt)
      .complete({ setCollateral: collateral });
    quote(tx, true);
    const signed = paymentWitness(await tx.sign.withWallet().complete(), merchantHash);
    const record = { ...signed, expiresAt, seed: { txHash: seed.txHash, outputIndex: seed.outputIndex } };
    await store.write(record, existing.hash);
    return submit(record);
  }

  async function fundingDetails(hash) {
    requireLace(typeof hash === 'string' && txHash.test(hash), 'The funding hash is invalid.');
    const indexed = await indexedTransaction(hash);
    if (!indexed) return { hash, status: await expiredTransaction(hash) ? 'expired' : 'pending' };
    const deposit = inspect(hash, indexed.cbor);
    requireLace(deposit.signers.length === 1, 'Funding requires one signature from the account holder.');
    const [ownerHash] = deposit.signers;
    const cycles = depositCycles(hash, deposit.outputs, ownerHash, merchantHash);
    const history = await read('utxo_info', { _utxo_refs: cycles.map(item => ref(item.input)), _extended: false });
    const verified = cycles.map(item => history.find(row => matches(row, item.input) && typeof row.is_spent === 'boolean'));
    if (verified.some(row => !row)) return { hash, status: 'pending' };
    const time = clock();
    return { hash, status: 'confirmed', ownerHash, cycles: cycles.map((item, index) => ({
      ...item,
      status: verified[index].is_spent ? 'spent' : time < item.start ? 'future' : time >= item.end ? 'expired' : 'available'
    })) };
  }

  async function status({ funding, transaction }) {
    const [current, deposit, pending] = await Promise.all([
      offer(), funding == null ? undefined : fundingDetails(funding),
      transaction == null ? undefined : transactionStatus(transaction)
    ]);
    const cycles = deposit?.cycles && await Promise.all(deposit.cycles.map(async item => {
      const result = { ...cycleReceipt(item), status: item.status,
        canCollect: merchantEnabled && current.status === 'ready' && item.policy === current.config.policy && item.status === 'available',
        canReclaim: item.status === 'future' || item.status === 'expired' };
      const submitted = await store.spend(ref(item.input));
      if (!submitted) return result;
      const indexed = await indexedTransaction(submitted.hash);
      if (indexed && item.status === 'spent') {
        const action = verifySpend(submitted.hash, indexed.cbor, item, deposit.ownerHash, merchantHash);
        return { ...result, spend: { hash: submitted.hash, action } };
      }
      if (!indexed && await expiredTransaction(submitted.hash, submitted)) return result;
      return { ...result, canCollect: false, canReclaim: false, pending: { hash: submitted.hash, action: submitted.kind } };
    }));
    return {
      merchant, merchantEnabled, offer: { status: current.status, hash: current.hash },
      ...(deposit && { funding: { hash: deposit.hash, status: deposit.status, cycles } }),
      ...(pending && { transaction: pending })
    };
  }

  async function walletInputs(values, change, ownerHash) {
    requireLace(Array.isArray(values) && values.length > 0 && values.length <= 64,
      'Lace returned no available outputs. Use a test account with tADA.');
    let inputs;
    try {
      inputs = values.map(value => {
        requireLace(typeof value === 'string' && value.length <= 8192 && hex.test(value), 'Invalid Lace output.');
        return coreToUtxo(CML.TransactionUnspentOutput.from_cbor_hex(value));
      });
    } catch {
      throw new LaceError('The wallet returned an invalid output.');
    }
    const unique = new Map();
    for (const input of inputs) {
      if (!lovelaceOnly(input) || !input.address.startsWith('addr_test1') || !sameWallet(change, input.address)) continue;
      if (!ownerHash || key(input) === ownerHash) unique.set(ref(input), input);
    }
    requireLace(unique.size, 'Lace has no ADA-only outputs for the expected payment key.');
    const indexed = await read('utxo_info', { _utxo_refs: [...unique.keys()], _extended: true });
    const groups = new Map();
    for (const input of unique.values()) {
      const row = indexed.find(row => matches(row, input));
      if (!row || row.is_spent !== false || row.datum_hash || row.inline_datum || row.reference_script ||
          !Array.isArray(row.asset_list) || row.asset_list.length !== 0) continue;
      const group = groups.get(input.address) ?? [];
      group.push(input);
      groups.set(input.address, group);
    }
    const needed = ownerHash ? collateral : collateral + 2n * price + feeLimit;
    const candidates = [...groups.values()].sort((left, right) => Number(right[0].address === change) - Number(left[0].address === change));
    const wallet = candidates.find(group => group.reduce((total, utxo) => total + utxo.assets.lovelace, 0n) >= needed &&
      (!ownerHash || group.some(utxo => utxo.assets.lovelace >= collateral)));
    requireLace(wallet, 'There are not enough confirmed ADA-only funds on Preprod for one signature and collateral.');
    if (ownerHash) requireLace(wallet.length >= 2,
      'Lace needs one output for collateral and another for the fee. Wait for Lace to sync the deposit before reclaiming the funds.');
    return wallet;
  }

  async function getCycle(funding, outputIndex) {
    requireLace(Number.isSafeInteger(outputIndex) && outputIndex >= 0, 'Select a reserve output.');
    const deposit = await fundingDetails(funding);
    const reserve = deposit.cycles?.find(item => item.outputIndex === outputIndex);
    requireLace(reserve && reserve.status !== 'spent', 'The reserve is pending, missing, or already spent.');
    return { reserve, ownerHash: deposit.ownerHash };
  }

  function spend(lucid, reserve, receiver, redeemer) {
    return lucid.newTx().collectFrom([reserve.input], action(redeemer))
      .attach.SpendingValidator(cycle).addSignerKey(key({ address: receiver })).pay.ToAddress(receiver, funds);
  }

  async function prepare(body) {
    const { action, addressHex, utxos, funding, outputIndex } = body;
    requireLace(action === 'fund' || action === 'reclaim', 'The Lace action is invalid.');
    const change = decodeWalletAddress(addressHex);
    const account = action === 'reclaim' ? await getCycle(funding, outputIndex) : undefined;
    const current = action === 'fund' ? await offer() : undefined;
    if (account) requireLace(['future', 'expired'].includes(account.reserve.status), 'Wait for the active cycle to expire.');
    if (current) requireLace(current.status === 'ready', 'Wait for Preprod to confirm the merchant offer.');
    const wallet = await walletInputs(utxos, change, account?.ownerHash);
    const owner = wallet[0].address;
    requireLace(key({ address: owner }) !== merchantHash, 'Use a different wallet for the account holder and the merchant.');
    const lucid = await Lucid(provider, 'Preprod');
    lucid.selectWallet.fromAddress(owner, wallet);
    const time = clock();
    let expiresAt = time + quoteDuration;
    let builder;
    if (account) {
      const { reserve } = account;
      requireLace(time < reserve.start || time >= reserve.end, 'Wait for the active cycle to expire.');
      builder = spend(lucid, reserve, owner, 1);
      if (time < reserve.start) expiresAt = Math.min(expiresAt, reserve.start);
      else builder.validFrom(time);
    } else {
      builder = twoCycles(lucid, vault, { address: owner }, merchantWallet, current.config.policy, time - 30_000, period)
        .pay.ToAddress(owner, { lovelace: collateral });
    }
    const tx = await builder.validTo(expiresAt).complete({ setCollateral: collateral });
    const fee = quote(tx, Boolean(account));
    requireLace(now() < expiresAt, 'The prepared transaction expired. Prepare a new transaction.');
    const cbor = tx.toCBOR();
    const hash = tx.toHash();
    const outputs = tx.toTransaction().body().outputs();
    const cycles = account ? [cycleReceipt(account.reserve)] : depositCycles(hash,
      Array.from({ length: outputs.len() }, (_, i) => coreToTxOutput(outputs.get(i))),
      key({ address: owner }), merchantHash).map(cycleReceipt);
    await store.remember({ hash, cbor, owner, expiresAt, kind: action, outRef: account && ref(account.reserve.input) });
    return { action, cbor, hash, owner, amount: Number(price) * cycles.length, fee, expiresAt, cycles };
  }

  async function submitWitness({ hash, witness }) {
    requireLace(typeof hash === 'string' && txHash.test(hash), 'The transaction hash is invalid.');
    const item = await store.transaction(hash);
    requireLace(item?.owner && now() < item.expiresAt, 'The signature belongs to an unknown or expired transaction.');
    let signed;
    try { ({ signed } = assemble(item, hash, witness)); }
    catch { throw new LaceError('The Lace signature does not match this account holder and transaction.'); }
    const record = { ...item, cbor: signed };
    if (!item.outRef) {
      await store.remember(record, true);
      return submit(record);
    }
    requireLace(!spending.has(item.outRef), 'A transaction is already spending this output. Check its status.');
    const pending = (async () => {
      const existing = await store.spend(item.outRef);
      if (existing && existing.hash !== hash) requireLace((await transactionStatus(existing.hash)).status === 'expired',
        'A transaction is already spending this output. Check its status.');
      await store.remember(record, true);
      await store.bindSpend(item.outRef, hash);
      return submit(record);
    })().finally(() => spending.delete(item.outRef));
    spending.set(item.outRef, pending);
    return pending;
  }

  async function collect({ funding, outputIndex }) {
    requireMerchant();
    const id = ref({ txHash: funding, outputIndex });
    const existing = await store.spend(id);
    if (existing) {
      const pending = await transactionStatus(existing.hash);
      if (pending.status === 'pending') {
        requireLace(existing.kind === 'collect', 'A reclaim transaction is pending. Check its status.');
        return submit(existing);
      }
      if (pending.status === 'confirmed') {
        requireLace(existing.kind === 'collect', 'The account holder already reclaimed this reserve.');
        return { hash: existing.hash, status: 'ready' };
      }
    }
    const { reserve, ownerHash } = await getCycle(funding, outputIndex);
    const current = await offer();
    requireLace(current.status === 'ready' && reserve.policy === current.config.policy &&
      Data.from(current.input.datum).fields[0] === price, 'The reserve amount does not match the current merchant price.');
    requireLace(reserve.status === 'available', 'The cycle is not active.');
    const { lucid } = await merchantLucid();
    const time = clock();
    const expiresAt = Math.min(reserve.end, time + quoteDuration);
    requireLace(time < expiresAt && time >= reserve.start && ownerHash !== merchantHash, 'The cycle is not active.');
    const tx = await spend(lucid, reserve, merchant, 0).readFrom([current.input])
      .validFrom(time).validTo(expiresAt).complete({ setCollateral: collateral });
    quote(tx, true);
    requireLace(now() < expiresAt, 'The collection window ended.');
    const signed = paymentWitness(await tx.sign.withWallet().complete(), merchantHash);
    const record = { ...signed, expiresAt, kind: 'collect' };
    await store.remember(record);
    await store.bindSpend(id, signed.hash);
    return submit(record);
  }

  return async (operation, body) => {
    switch (operation) {
      case 'status': return status(body);
      case 'publish':
        publishing ??= publishOffer().finally(() => { publishing = undefined; });
        return publishing;
      case 'prepare': return prepare(body);
      case 'submit': return submitWitness(body);
      case 'collect': {
        requireLace(typeof body.funding === 'string' && txHash.test(body.funding) &&
          Number.isSafeInteger(body.outputIndex) && body.outputIndex >= 0, 'The payment output is invalid.');
        const id = ref({ txHash: body.funding, outputIndex: body.outputIndex });
        requireLace(!spending.has(id), 'A transaction is already spending this output. Check its status.');
        const pending = collect(body).finally(() => spending.delete(id));
        spending.set(id, pending);
        return pending;
      }
      default: throw new LaceError('Unknown operation.');
    }
  };
}
