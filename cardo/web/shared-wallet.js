import { checkNetwork, enableWallet } from './wallet.js';

const isHex = value => typeof value === 'string' && /^(?:[a-f0-9]{2})+$/i.test(value);
const networkMessages = new Set([
  'Switch your wallet to Cardano Preprod. Mainnet is unavailable.',
  'Set your wallet to Preprod. Preview and other test networks are unsupported.',
  'Use a compatible Preprod payment address.'
]);

async function preprodAddress(api) {
  try { return (await checkNetwork(api)).addressHex; }
  catch (cause) {
    if (networkMessages.has(cause?.message)) throw cause;
    throw new Error('Could not verify the network in Lace. Check your wallet and try again.', { cause });
  }
}

// CIP-19 base addresses with two key credentials can rotate the payment key within one stake account.
function credentials(address) {
  const type = address.slice(0, 2);
  if ((address.length === 58 && type !== '60') || (address.length === 114 && !['00', '20'].includes(type)))
    throw new Error('Use a Lace payment address on Cardano Preprod.');
  return { payment: address.slice(2, 58), stake: type === '00' ? address.slice(58) : null };
}

export async function connectLace() {
  const connector = window.cardano?.lace;
  if (typeof connector?.enable !== 'function') throw new Error('Install and unlock Lace to connect your test wallet.');
  let api;
  try { api = await enableWallet(connector); }
  catch (cause) { throw new Error('Could not connect to Lace. Unlock it and try again.', { cause }); }
  const connected = credentials(await preprodAddress(api));

  async function currentAddress() {
    const addressHex = await preprodAddress(api);
    const current = credentials(addressHex);
    if (current.payment !== connected.payment && (!connected.stake || current.stake !== connected.stake))
      throw new Error('The account changed. Reconnect Lace.');
    return addressHex;
  }

  return {
    async inputs() {
      await currentAddress();
      let walletUtxos;
      try { walletUtxos = await api.getUtxos(); }
      catch (cause) { throw new Error('Could not read funds from Lace. Check your wallet and try again.', { cause }); }
      const utxos = Array.isArray(walletUtxos) ? walletUtxos.slice(0, 64) : [];
      if (!utxos.length) throw new Error('Lace needs available test funds on Cardano Preprod.');
      if (utxos.some(value => !isHex(value) || value.length > 8192)) throw new Error('Lace returned an invalid output.');
      return { addressHex: await currentAddress(), utxos };
    },
    async sign(cbor) {
      if (!isHex(cbor)) throw new Error('The prepared transaction is invalid.');
      await currentAddress();
      let witness;
      try { witness = await api.signTx(cbor, true); }
      catch (cause) {
        if (cause?.code === 2) throw new Error('You canceled signing in Lace.', { cause });
        throw new Error('Lace could not sign the transaction. Check your wallet before trying again.', { cause });
      }
      await currentAddress();
      if (!isHex(witness) || witness.length > 32768) throw new Error('Lace did not return a valid signature.');
      return witness;
    }
  };
}
