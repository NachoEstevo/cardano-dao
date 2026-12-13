import { getAddressDetails, validatorToScriptHash } from '@lucid-evolution/lucid';

function requireKeyAddress(address) {
  const details = getAddressDetails(address);
  if (details.paymentCredential?.type !== 'Key') {
    throw new TypeError('The reference output requires a key-controlled payment address.');
  }
}

// Lucid supplies the minimum ADA for this output. The host controls its recovery.
export function addScriptReferenceOutput(builder, script, address) {
  requireKeyAddress(address);
  if (script?.type !== 'PlutusV3') throw new TypeError('Expected a Plutus V3 reference script.');
  return builder.pay.ToAddressWithData(address, undefined, undefined, script);
}

export function publishScriptReference(lucid, script, address) {
  return addScriptReferenceOutput(lucid.newTx(), script, address);
}

// Pass a confirmed, unspent output. Its script hash must match the current blueprint.
export function useScriptReference(builder, script, utxo) {
  if (!utxo?.scriptRef || utxo.scriptRef.type !== script?.type || script.type !== 'PlutusV3' ||
      validatorToScriptHash(utxo.scriptRef) !== validatorToScriptHash(script)) {
    throw new TypeError('The UTxO does not contain the expected Plutus V3 script.');
  }
  return builder.readFrom([utxo]);
}

// Complete with the reference host's wallet. Lucid returns the output value as change, less fees.
export function recoverScriptReference(lucid, utxo) {
  requireKeyAddress(utxo.address);
  if (utxo.scriptRef?.type !== 'PlutusV3') throw new TypeError('The UTxO is missing its Plutus V3 script.');
  return lucid.newTx().collectFrom([utxo]);
}
