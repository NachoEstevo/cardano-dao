import assert from 'node:assert/strict';
import { CML, getAddressDetails } from '@lucid-evolution/lucid';
import { inspect } from '../verify-signatures.js';
import { action, price } from './payments.js';

// A spent output alone does not identify who collected it. The caller must
// first check inclusion, then match the signed transaction to this reservation.
export function verifySpend(hash, cbor, reserve, ownerHash, merchantHash) {
  const { inputs, outputs, signers } = inspect(hash, cbor);
  const inputIndex = inputs.findIndex(input => input.transaction_id().to_hex() === reserve.input.txHash &&
    Number(input.index()) === reserve.input.outputIndex);
  assert.ok(inputIndex >= 0, 'The payment does not consume the specified reserve.');
  const redeemers = CML.Transaction.from_cbor_hex(cbor).witness_set().redeemers()?.to_flat_format();
  assert.equal(redeemers?.len(), 1);
  const spend = redeemers.get(0);
  assert.equal(spend.tag(), CML.RedeemerTag.Spend);
  assert.equal(Number(spend.index()), inputIndex);
  const code = spend.data().to_cbor_hex();
  assert.ok(code === action(0) || code === action(1));
  const collect = code === action(0);
  const recipient = collect ? merchantHash : ownerHash;
  assert.deepEqual(signers, [recipient]);
  assert.equal(reserve.amount, Number(price));
  assert.ok(outputs.some(output => {
    const { networkId, paymentCredential } = getAddressDetails(output.address);
    return networkId === 0 && paymentCredential?.type === 'Key' && paymentCredential.hash === recipient &&
      output.assets.lovelace === price && Object.keys(output.assets).length === 1;
  }), 'Missing exact payment to the expected signer.');
  return collect ? 'collect' : 'reclaim';
}
