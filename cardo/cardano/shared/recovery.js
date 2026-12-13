import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Koios, Lucid } from '@lucid-evolution/lucid';
import { url } from '../preprod-index.js';
import { assembleOwner } from './wallet.js';
import { reachedSlot } from './settlement.js';

function outRef(value) {
  const match = /^([a-f0-9]{64})#(0|[1-9][0-9]{0,4})$/.exec(value);
  if (!match || Number(match[2]) > 65_535) throw new Error('Enter a valid hash#index reference.');
  return { txHash: match[1], outputIndex: Number(match[2]) };
}

const pureAda = input => Object.keys(input.assets).length === 1 && input.assets.lovelace > 0n &&
  !input.datum && !input.datumHash && !input.scriptRef;

export async function prepareRecovery({ lucid, provider, now = Date.now }, { action, owner, seed, reference }) {
  if (action !== 'close' && action !== 'reclaim') throw new Error('Use close or reclaim.');
  const source = outRef(seed);
  const { txHash, outputIndex } = outRef(reference);
  const { close, protocolFor, readPending, reclaim } = await import('./protocol.js');
  const protocol = protocolFor(source, { address: owner }, lucid.config().network);
  const address = action === 'close' ? protocol.accountAddress : protocol.pendingAddress;
  const [outputs, wallet] = await Promise.all([provider.getUtxos(address), provider.getUtxos(owner)]);
  // A transaction lookup can also return already spent outputs. Use the live set.
  const input = outputs.find(item => item.txHash === txHash && item.outputIndex === outputIndex);
  if (!input) throw new Error('This output is no longer available at the contract address.');

  lucid.selectWallet.fromAddress(owner, wallet.filter(pureAda));
  let builder;
  if (action === 'close') {
    builder = close(lucid, protocol, { account: input, recipient: owner });
  } else {
    const { end } = readPending(input);
    const validFrom = lucid.slotToUnixTime(lucid.unixTimeToSlot(now()));
    if (validFrom < end) throw new Error('The authorization has not expired yet.');
    if (lucid.config().network === 'Preprod' && !await reachedSlot(lucid, end))
      throw new Error('Waiting for Preprod to confirm a block after expiry.');
    builder = reclaim(lucid, protocol, { pending: input, recipient: owner, validFrom: end });
  }
  const tx = await builder.complete({ changeAddress: owner });
  return {
    action, owner, reference, amount: String(input.assets.lovelace), fee: String(tx.toTransaction().body().fee()),
    hash: tx.toHash(), cbor: tx.toCBOR()
  };
}

async function main(args) {
  const [action, owner, seed, reference] = args;
  if (action === 'assemble' && args.length === 3) {
    const [quote, witness] = await Promise.all([readFile(owner, 'utf8'), readFile(seed, 'utf8')]);
    const prepared = JSON.parse(quote.replace(/^\uFEFF/, ''));
    console.log(assembleOwner(prepared, prepared.hash, witness.trim()));
    return;
  }

  if ((action !== 'close' && action !== 'reclaim') || args.length !== 4)
    throw new Error('Run recovery.js close|reclaim HOLDER SEED#INDEX OUTPUT#INDEX or recovery.js assemble QUOTE WITNESS.');
  const provider = new Koios(url, process.env.KOIOS_PREPROD_API_KEY?.trim());
  const lucid = await Lucid(provider, 'Preprod');
  const quote = await prepareRecovery({ lucid, provider }, { action, owner, seed, reference });
  console.log(JSON.stringify(quote, null, 2));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
