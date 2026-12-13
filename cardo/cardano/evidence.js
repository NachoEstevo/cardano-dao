import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { committedHash, committedVault } from './committed.js'
import { scriptHash, vault } from './reserve.js'
import { receipts, v2 } from './contract/receipts.js'
import { inspect } from './verify-signatures.js'
import { inspectProof as subscriptions } from './lab/verify.js'
import { inspectProof as accounts } from './shared/verify.js'
import { query } from './preprod-index.js'

export const registry = JSON.parse(readFileSync(new URL('./preprod-registry.json', import.meta.url)))
const hashOf = row => row[2]

export async function reserves(read) {
  const hashes = [...receipts, ...v2].map(hashOf)
  assert.equal(new Set(hashes).size, 7)
  const bodies = await read('tx_cbor', { _tx_hashes: hashes })
  const records = await read('tx_info', { _tx_hashes: hashes, _scripts: true, _inputs: true })
  assert.equal(bodies.length, hashes.length, 'Incomplete reserve bodies')
  assert.equal(records.length, hashes.length, 'Incomplete reserve records')
  const transactions = hashes.map(hash => {
    const source = bodies.find(row => row.tx_hash === hash)
    const record = records.find(row => row.tx_hash === hash)
    assert.ok(source && record, 'Missing reserve transaction')
    assert.ok(Number.isSafeInteger(source.block_height) && source.block_height > 0)
    assert.match(source.block_hash, /^[0-9a-f]{64}$/)
    for (const key of ['block_height', 'block_hash', 'absolute_slot']) {
      assert.equal(record[key], source[key], 'Inconsistent inclusion records')
    }
    return { ...inspect(hash, source.cbor), hash, block: source.block_height, scripts: record.plutus_contracts }
  })
  const [fund, collect, recover, commit, pay, unused, refund] = transactions
  const spends = [
    [fund, 0, collect, vault, scriptHash, 1],
    [fund, 1, recover, vault, scriptHash, 1],
    [commit, 0, pay, committedVault, committedHash, 2],
    [unused, 0, refund, committedVault, committedHash, 1]
  ]
  for (const [open, index, close, address, script, signatures] of spends) {
    assert.equal(open.signers.length, 1)
    assert.equal(open.outputs[index].address, address)
    assert.deepEqual(open.outputs[index].assets, { lovelace: 3_000_000n })
    assert.ok(open.block < close.block)
    assert.equal(close.signers.length, signatures)
    assert.equal(new Set(close.signers).size, signatures)
    assert.ok(close.inputs.some(input => input.transaction_id().to_hex() === open.hash && Number(input.index()) === index))
    assert.ok(close.scripts.some(item => item.valid_contract === true && item.script_hash === script &&
      item.spends_input?.tx_hash === open.hash && item.spends_input.tx_index === index))
  }
  return {
    contracts: [
      { name: 'Reserve V1', address: vault, policy: null, tx: fund.hash },
      { name: 'Committed reserve V2', address: committedVault, policy: null, tx: commit.hash }
    ],
    transactions: transactions.map(({ hash, block }) => ({ hash, block }))
  }
}

// Derive the script addresses before comparing with the published list.
// These historical transactions never authorize a new payment.
export async function verifyEvidence(read) {
  const groups = [await reserves(read), await subscriptions(read), await accounts(undefined, read)]
  const contracts = groups.flatMap(group => group.contracts)
  const transactions = groups.flatMap(group => group.transactions)
  assert.deepEqual(contracts, registry, 'Unexpected Preprod script, policy or reference')
  assert.equal(new Set(transactions.map(tx => tx.hash)).size, 22)
  return { contracts, transactions }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const read = (path, body) => query(path, body, process.env.KOIOS_API_KEY)
    const { contracts, transactions } = await verifyEvidence(read)
    console.table(contracts.map(({ name, address, policy }) => ({ name, address, policy: policy ?? 'Spend only' })))
    console.table(transactions.map(({ hash, block }) => ({ hash, block })))
    console.log('Verified 22 historical Preprod transactions. The card funding policy is tested separately.')
  } catch (error) {
    const cause = /^Koios HTTP \d{3}$/.test(error.message) ? error.message :
      error.code === 'ERR_ASSERTION' ? 'Receipt or registry mismatch' : 'Could not read or decode Preprod records'
    console.error(cause+'. Evidence is unverified. Check Koios availability and the pinned builds.')
    process.exitCode = 1
  }
}
