import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  CML, credentialToAddress, unixTimeToSlot, validatorToAddress, validatorToScriptHash
} from '@lucid-evolution/lucid';
import { query } from '../preprod-index.js';
import { inspect } from '../verify-signatures.js';
import { cycle, funds, inline, listingFor, none, price } from './payments.js';

const steps = ['publish', 'fund', 'cancel', 'collect', 'close'];
const period = 900_000;
const address = hash => credentialToAddress('Preprod', { type: 'Key', hash });
const isReference = (input, hash, index) =>
  input.transaction_id().to_hex() === hash && Number(input.index()) === index;

// Public proof. No access to the local wallets or the issuer is required.
export async function inspectProof(read = query) {
  const proof = JSON.parse(readFileSync(new URL('./proof.json', import.meta.url)));
  const hashes = steps.map(name => proof[name]);
  assert.ok(hashes.every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)));
  assert.equal(new Set(hashes).size, steps.length);
  const [bodies, rows] = await Promise.all([
    read('tx_cbor', { _tx_hashes: hashes }),
    read('tx_info', { _tx_hashes: hashes, _scripts: true, _inputs: true })
  ]);
  assert.equal(bodies.length, steps.length);
  assert.equal(rows.length, steps.length);

  const txs = {};
  for (const name of steps) {
    const hash = proof[name];
    const row = rows.find(r => r.tx_hash === hash);
    const encoded = bodies.find(r => r.tx_hash === hash);
    assert.ok(Number.isSafeInteger(row?.block_height) && row.block_height > 0 &&
      typeof row.block_hash === 'string' && /^[a-f0-9]{64}$/.test(row.block_hash) &&
      encoded?.block_height === row.block_height &&
      encoded.block_hash === row.block_hash && Number.isSafeInteger(row.absolute_slot) &&
      row.absolute_slot >= 0 && encoded.absolute_slot === row.absolute_slot,
      'Unconfirmed inclusion for ' + name + ' ' + hash);
    const tx = inspect(hash, encoded.cbor);
    assert.equal(tx.signers.length, 1);
    // Read the remaining fields from the body whose hash and witnesses were verified.
    const body = CML.Transaction.from_cbor_hex(encoded.cbor).body();
    const fee = Number(body.fee());
    assert.ok(Number.isSafeInteger(fee) && fee > 0 && String(fee) === row.fee,
      'Fee mismatch for ' + name);
    txs[name] = { ...tx, body, row, fee };
  }

  const { publish, fund, cancel, collect, close } = txs;
  const [owner] = fund.signers;
  const [merchant] = publish.signers;
  assert.notEqual(owner, merchant);
  const config = listingFor(proof.seed, { address: address(merchant) }, 'Preprod');
  const vault = validatorToAddress('Preprod', cycle);
  assert.equal(config.policy, proof.policy);
  assert.equal(vault, proof.vault);
  assert.ok(publish.inputs.some(input => isReference(input, proof.seed.txHash, proof.seed.outputIndex)));
  assert.equal(publish.outputs[0].address, config.listing);
  assert.deepEqual(publish.outputs[0].assets, config.publication);
  assert.equal(publish.outputs[0].datum, inline([price, none, none]).value);
  const policy = CML.ScriptHash.from_hex(config.policy);
  const offerToken = CML.AssetName.from_hex(config.unit.slice(config.policy.length));
  for (const [tx, quantity] of [[publish, 1n], [close, -1n]]) {
    assert.equal(tx.body.mint()?.get(policy, offerToken), quantity);
    assert.ok(tx.row.plutus_contracts.some(c => c.valid_contract === true &&
      c.script_hash === config.policy && c.spends_input === null));
  }

  assert.equal(fund.outputs.filter(o => o.address === vault).length, 2);
  const cycleHash = validatorToScriptHash(cycle);
  for (const [index, spend, signer] of [[0, collect, merchant], [1, cancel, owner]]) {
    const from = proof.start + index * period;
    const locked = fund.outputs[index];
    assert.equal(locked.address, vault);
    assert.deepEqual(locked.assets, funds);
    assert.equal(locked.datum, inline([
      owner, merchant, config.policy, price, BigInt(from), BigInt(from + period)
    ]).value);
    assert.deepEqual(spend.signers, [signer]);
    const refs = spend.inputs.filter(i => i.transaction_id().to_hex() === proof.fund);
    assert.deepEqual(refs.map(i => Number(i.index())), [index]);
    assert.ok(spend.outputs.some(o => o.address === address(signer) && o.assets.lovelace === price &&
      Object.keys(o.assets).length === 1));
    assert.ok(spend.row.plutus_contracts.some(c => c.valid_contract === true && c.script_hash === cycleHash &&
      c.spends_input?.tx_hash === proof.fund && c.spends_input.tx_index === index));
  }

  const start = BigInt(unixTimeToSlot('Preprod', proof.start));
  const boundary = BigInt(unixTimeToSlot('Preprod', proof.start + period));
  const cancelSlot = BigInt(cancel.row.absolute_slot);
  const collectSlot = BigInt(collect.row.absolute_slot);
  const cancelEnd = cancel.body.ttl();
  const collectStart = collect.body.validity_interval_start();
  const collectEnd = collect.body.ttl();
  assert.ok(cancelEnd !== undefined && cancelSlot < cancelEnd && cancelEnd <= boundary);
  assert.ok(collectStart !== undefined && collectStart >= start && collectSlot >= collectStart &&
    collectEnd !== undefined && collectSlot < collectEnd && collectEnd <= boundary);
  const referenceInputs = collect.body.reference_inputs();
  assert.ok(referenceInputs?.len() === 1 && isReference(referenceInputs.get(0), proof.publish, 0));
  assert.ok(close.inputs.some(i => isReference(i, proof.publish, 0)));
  assert.ok(close.row.plutus_contracts.some(c => c.valid_contract === true && c.script_hash === config.policy &&
    c.spends_input?.tx_hash === proof.publish && c.spends_input.tx_index === 0));
  assert.deepEqual(close.signers, [merchant]);

  const transactions = steps.map((step, index) => {
    const { row, signers, fee } = txs[step];
    if (index > 0) {
      const previous = txs[steps[index - 1]].row;
      assert.ok(previous.block_height < row.block_height && previous.absolute_slot < row.absolute_slot,
        'Unexpected inclusion order for ' + step);
    }
    return { step, hash: proof[step], block: row.block_height, fee, signer: signers[0] === owner ? 'holder' : 'merchant' };
  });
  const contracts = [
    { name: "Subscription offer", address: config.listing, policy: config.policy, tx: proof.publish },
    { name: "Renewal reserve", address: vault, policy: null, tx: proof.fund }
  ];
  return { transactions, contracts };
}

export async function verifyProof(read = query) {
  return (await inspectProof(read)).transactions;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.table(await verifyProof());
}
