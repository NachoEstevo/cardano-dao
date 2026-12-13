import { CML, coreToUtxo, getAddressDetails } from '@lucid-evolution/lucid';

const hex = /^(?:[a-f0-9]{2})+$/i;
const keyHash = /^[a-f0-9]{56}$/;
const txHash = /^[a-f0-9]{64}$/;
const collateral = 5_000_000n;
const feeBudget = 1_000_000n;
const openingBudget = 18_000_000n;
const ref = ({ txHash, outputIndex }) => `${txHash}#${outputIndex}`;
const pureAda = input => input.assets.lovelace > 0n && Object.keys(input.assets).length === 1 &&
  !input.datum && !input.datumHash && !input.scriptRef;

export function walletAddress(addressHex) {
  if (typeof addressHex !== 'string' || !/^(?:[a-f0-9]{58}|[a-f0-9]{114})$/i.test(addressHex))
    throw new Error('Invalid CIP-30 address');
  const details = getAddressDetails(addressHex.toLowerCase());
  if (details.networkId !== 0 || !['Base', 'Enterprise'].includes(details.type) || details.paymentCredential?.type !== 'Key')
    throw new Error('Use a key payment address on Preprod');
  return details.address.bech32;
}

function sameWallet(change, input, expectedHash) {
  const { networkId, type, paymentCredential, stakeCredential } = getAddressDetails(input.address);
  if (networkId !== 0 || !['Base', 'Enterprise'].includes(type) || paymentCredential?.type !== 'Key' ||
      (expectedHash && paymentCredential.hash !== expectedHash)) return false;
  return paymentCredential.hash === change.paymentCredential.hash ||
    (stakeCredential?.type === 'Key' && change.stakeCredential?.type === 'Key' && stakeCredential.hash === change.stakeCredential.hash);
}

function decodeInput(value) {
  try {
    if (typeof value !== 'string' || value.length > 8192 || !hex.test(value)) throw new Error();
    return coreToUtxo(CML.TransactionUnspentOutput.from_cbor_hex(value));
  } catch {
    throw new Error('Lace returned an invalid CIP-30 output.');
  }
}

function enough(inputs, opening) {
  const total = inputs.reduce((amount, input) => amount + input.assets.lovelace, 0n);
  if (opening && total < openingBudget) return false;
  return inputs.some(({ assets: { lovelace } }) => lovelace >= collateral && (opening || total - lovelace >= feeBudget));
}

export async function selectOwner(lucid, provider, { addressHex, utxos }, expectedHash) {
  const changeAddress = walletAddress(addressHex);
  const change = getAddressDetails(changeAddress);
  if (expectedHash !== undefined && (typeof expectedHash !== 'string' || !keyHash.test(expectedHash)))
    throw new Error('The expected payment key is invalid.');
  if (!Array.isArray(utxos) || !utxos.length || utxos.length > 64)
    throw new Error('Lace needs confirmed tADA on Preprod.');

  const groups = new Map();
  for (const input of utxos.map(decodeInput)) {
    if (!pureAda(input) || !sameWallet(change, input, expectedHash)) continue;
    const group = groups.get(input.address) ?? new Map();
    group.set(ref(input), input);
    groups.set(input.address, group);
  }

  const opening = expectedHash === undefined;
  const ordered = [...groups].sort(([left], [right]) => Number(right === changeAddress) - Number(left === changeAddress));
  for (const [address, claimed] of ordered) {
    if (!enough([...claimed.values()], opening)) continue;
    // The address's current UTxO set excludes spent outputs, unlike transaction history lookups.
    const index = new Map((await provider.getUtxos(address)).map(input => [ref(input), input]));
    const confirmed = [];
    for (const [outRef, input] of claimed) {
      const live = index.get(outRef);
      if (live?.address === address && pureAda(live) && live.assets.lovelace === input.assets.lovelace) confirmed.push(live);
    }
    if (!enough(confirmed, opening)) continue;
    confirmed.sort((a, b) => a.assets.lovelace > b.assets.lovelace ? -1 : Number(a.assets.lovelace < b.assets.lovelace));
    lucid.selectWallet.fromAddress(address, confirmed);
    return { address, utxos: confirmed };
  }
  throw new Error(opening
    ? 'You need at least 18 tADA in confirmed ADA-only outputs at one Lace address on Preprod. One output must hold at least 5 tADA.'
    : 'This payment key needs separate confirmed tADA outputs for collateral and the fee.');
}

export function assembleOwner({ cbor, owner }, hash, witness) {
  if (typeof hash !== 'string' || !txHash.test(hash)) throw new Error('Invalid transaction hash');
  if (typeof witness !== 'string' || witness.length > 32768 || !hex.test(witness))
    throw new Error('Invalid CIP-30 signature');

  const tx = CML.Transaction.from_cbor_hex(cbor);
  const body = tx.body();
  if (!tx.is_valid() || CML.hash_transaction(body).to_hex() !== hash) throw new Error('The transaction body changed');
  const keys = CML.TransactionWitnessSet.from_cbor_hex(witness).vkeywitnesses();
  if (keys?.len() !== 1) throw new Error('A payment signature is required');
  const signature = keys.get(0);
  const key = signature.vkey();
  const details = getAddressDetails(owner);
  if (details.networkId !== 0 || details.paymentCredential?.type !== 'Key' || key.hash().to_hex() !== details.paymentCredential.hash ||
      !key.verify(Buffer.from(hash, 'hex'), signature.ed25519_signature()))
    throw new Error('This signature does not match both the holder and the transaction');

  // The wallet supplies only its payment witness. Retain the saved Plutus witnesses, scripts, datums and metadata.
  const original = tx.witness_set();
  original.set_vkeywitnesses(keys);
  return CML.Transaction.new(body, original, true, tx.auxiliary_data()).to_cbor_hex();
}
