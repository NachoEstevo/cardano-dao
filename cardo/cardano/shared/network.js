import {
  CML, Emulator, Koios, Lucid, coreToTxOutput, credentialToAddress,
  generateEmulatorAccountFromPrivateKey
} from '@lucid-evolution/lucid';
import { connectYaci, indexedOutputs, json } from '../yaci/network.js';

const funds = { lovelace: 100_000_000n };
const collateral = { lovelace: 10_000_000n };
const frame = time => Math.floor(time / 1_000) * 1_000;
const noAdvance = () => { throw new RangeError('Only the emulator supports advancing time.'); };
const noRefresh = async () => {};
const lovelaceOnly = u => u.assets.lovelace > 0n && Object.keys(u.assets).length === 1 &&
  !u.datum && !u.datumHash && !u.scriptRef;

function requireHash(hash) {
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) throw new RangeError('Invalid transaction hash.');
}

function verifiedBody(hash, cbor) {
  const tx = CML.Transaction.from_cbor_hex(cbor);
  const body = tx.body();
  if (!tx.is_valid() || CML.hash_transaction(body).to_hex() !== hash) {
    throw new Error('Invalid indexed transaction or hash mismatch.');
  }
  return body;
}

function transactionOutputs(hash, body) {
  const outputs = body.outputs();
  return Array.from({ length: outputs.len() }, (_, outputIndex) => ({
    ...coreToTxOutput(outputs.get(outputIndex)), txHash: hash, outputIndex
  }));
}

export async function emulator(opening = funds, fixture) {
  const accounts = fixture?.accounts ?? Array.from({ length: 3 }, () => generateEmulatorAccountFromPrivateKey(opening));
  const genesis = accounts.flatMap(account => [account, { address: account.address, assets: collateral }]);
  const provider = new Emulator(genesis);
  provider.time = frame(fixture?.start ?? provider.now());
  const lucid = await Lucid(provider, 'Custom');
  const [owner, ...merchants] = await Promise.all(accounts.map(async ({ address, privateKey }) => ({
    address, privateKey, utxos: await provider.getUtxos(address)
  })));
  const bodies = new Map();

  return {
    lucid, provider, owner, merchants,
    now: () => provider.now(), refresh: noRefresh,
    advance(ms) {
      if (!Number.isSafeInteger(ms) || ms < 0) throw new RangeError('Use a non-negative number of milliseconds.');
      provider.awaitSlot(Math.ceil(ms / 1_000));
    },
    async submit(cbor) {
      const body = CML.Transaction.from_cbor_hex(cbor).body();
      const hash = await provider.submitTx(cbor);
      provider.awaitBlock();
      bodies.set(hash, body);
      return hash;
    },
    async confirmed(hash) {
      requireHash(hash);
      const result = await provider.getTransactionStatus(hash);
      return result.status === 'confirmed' ? { block: result.confirmation.blockHeight } : null;
    },
    async outputs(hash) {
      requireHash(hash);
      const body = bodies.get(hash);
      return body ? transactionOutputs(hash, body) : [];
    }
  };
}

export async function yaci(opening = 100, { withMerchants = true } = {}) {
  const { lucid, provider, topup, indexer } = await connectYaci();
  // The faucet needs its own change from each top-up for the next transaction.
  const owner = await topup([opening, 10]);
  const merchants = withMerchants ? [await topup([100, 10]), await topup([100, 10])] : [];
  let tipTime;
  async function refresh() {
    const { slot } = await json(indexer, '/blocks/latest');
    if (!Number.isSafeInteger(slot) || slot < 0) throw new Error('Yaci returned an invalid slot.');
    tipTime = frame(lucid.slotToUnixTime(slot));
  }
  async function indexed(hash) {
    requireHash(hash);
    const row = await json(indexer, '/txs/' + hash, { pending404: true });
    if (!row) return null;
    if (row.hash !== hash || row.invalid !== false || !Number.isSafeInteger(row.block_height)) {
      throw new Error('Yaci did not return a valid transaction in a block.');
    }
    return row;
  }
  await refresh();

  return {
    lucid, provider, owner, merchants, refresh, now: () => tipTime, advance: noAdvance,
    submit: cbor => provider.submitTx(cbor),
    async confirmed(hash) {
      const row = await indexed(hash);
      return row ? { block: row.block_height } : null;
    },
    async outputs(hash) {
      return indexedOutputs(await indexed(hash));
    }
  };
}

function preprodMerchant(variable) {
  const privateKey = process.env[variable]?.trim();
  try {
    const hash = CML.PrivateKey.from_bech32(privateKey).to_public().hash().to_hex();
    return { address: credentialToAddress('Preprod', { type: 'Key', hash }), privateKey };
  } catch {
    throw new Error(`Set ${variable} to a test account key.`);
  }
}

async function preprod() {
  const accounts = ['KADO_LAB_MERCHANT_KEY', 'KADO_SHARED_SECOND_KEY'].map(preprodMerchant);
  if (accounts[0].address === accounts[1].address) throw new Error('Merchants must use separate accounts.');
  const { query, url } = await import('../preprod-index.js');
  const token = process.env.KOIOS_PREPROD_API_KEY?.trim();
  const provider = new Koios(url, token);
  const lucid = await Lucid(provider, 'Preprod');
  const merchants = await Promise.all(accounts.map(async account => ({
    ...account, utxos: (await provider.getUtxos(account.address)).filter(lovelaceOnly)
  })));

  async function indexed(hash) {
    requireHash(hash);
    const rows = await query('tx_cbor', { _tx_hashes: [hash] }, token);
    const row = rows.find(item => item.tx_hash === hash);
    if (!row) return null;
    if (!Number.isSafeInteger(row.block_height) || !row.cbor) throw new Error('Invalid block or body from Koios.');
    return { block: row.block_height, body: verifiedBody(hash, row.cbor) };
  }

  return {
    lucid, provider, owner: null, merchants,
    now: () => frame(Date.now()), refresh: noRefresh, advance: noAdvance,
    submit: cbor => provider.submitTx(cbor),
    async confirmed(hash) {
      const tx = await indexed(hash);
      return tx ? { block: tx.block } : null;
    },
    async outputs(hash) {
      const tx = await indexed(hash);
      return tx ? transactionOutputs(hash, tx.body) : [];
    }
  };
}

export async function connect(network) {
  switch (network) {
    case 'emulator': return emulator();
    case 'yaci': return yaci();
    case 'preprod': return preprod();
    default: throw new RangeError('Unknown Cardano network.');
  }
}
