import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { CML, coreToTxOutput, credentialToAddress, getAddressDetails } from '@lucid-evolution/lucid';
import { committedVault, decodeCommitment } from './committed.js';
import { cycleLovelace, cycleMs } from './plan.js';
import { query } from './preprod-index.js';

const list = xs => Array.from({ length: xs.len() }, (_, i) => xs.get(i));
const paymentHash = address => getAddressDetails(address).paymentCredential.hash;

// Verify the witnesses against the ledger body, independently of the UI counter.
export function inspect(hash, cbor) {
  const tx = CML.Transaction.from_cbor_hex(cbor);
  const body = tx.body();
  assert.equal(CML.hash_transaction(body).to_hex(), hash, 'Transaction body does not match the hash');
  assert.equal(tx.is_valid(), true);
  const witnesses = tx.witness_set();
  assert.equal(witnesses.bootstrap_witnesses()?.len() ?? 0, 0);
  const signers = list(witnesses.vkeywitnesses()).map(w => {
    assert.ok(w.vkey().verify(Buffer.from(hash, 'hex'), w.ed25519_signature()), 'Invalid signature');
    return w.vkey().hash().to_hex();
  });
  return { signers, inputs: list(body.inputs()), outputs: list(body.outputs()).map(o => coreToTxOutput(o)) };
}

export function verifySignatures(funding, collections) {
  const deposit = inspect(funding.hash, funding.cbor);
  assert.equal(deposit.signers.length, 1, 'Expected one funding signer');
  const owner = credentialToAddress('Preprod', { type: 'Key', hash: deposit.signers[0] });
  const locked = deposit.outputs.filter(o => o.address === committedVault);
  assert.ok([1, 2, 5].includes(locked.length), 'Unexpected reserve count');
  assert.equal(collections.length, locked.length, 'A renewal remains unverified');
  const first = decodeCommitment(locked[0], owner);
  const expected = [paymentHash(first.operator), paymentHash(first.attestor)].sort();
  const renewals = collections.map(({ hash, cbor }, index) => {
    const terms = decodeCommitment(deposit.outputs[index], owner);
    assert.equal(terms.mandate, first.mandate);
    assert.equal(terms.operator, first.operator);
    assert.equal(terms.attestor, first.attestor);
    assert.equal(terms.start, first.start + index * cycleMs);
    assert.equal(terms.deadline, terms.start + 2 * cycleMs);
    assert.equal(terms.lovelace, cycleLovelace);
    const tx = inspect(hash, cbor);
    assert.deepEqual(tx.signers.sort(), expected, 'Unexpected renewal signers');
    const refs = tx.inputs.filter(r => r.transaction_id().to_hex() === funding.hash);
    assert.deepEqual(refs.map(r => Number(r.index())), [index], 'Incorrect renewal output');
    assert.ok(tx.outputs.some(o => o.address === terms.operator && o.assets.lovelace === cycleLovelace));
    return { cycle: index + 2, hash, ownerSignatures: 0, serviceSignatures: tx.signers.length };
  });
  return { funding: funding.hash, ownerSignatures: deposit.signers.length, renewals };
}

export async function verifyOnPreprod(hashes, read = query) {
  assert.ok([2, 3, 6].includes(hashes.length) && hashes.every(h => /^[a-f0-9]{64}$/.test(h)) &&
    new Set(hashes).size === hashes.length, 'Supply funding and each collection in cycle order');
  const rows = await read('tx_cbor', { _tx_hashes: hashes });
  const [funding, ...collections] = hashes.map(hash => {
    const row = rows.find(r => r.tx_hash === hash);
    assert.ok(row?.block_height && row.cbor, 'Missing Preprod transaction ' + hash);
    return { hash, cbor: row.cbor };
  });
  return verifySignatures(funding, collections);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await verifyOnPreprod(process.argv.slice(2)), null, 2));
}
