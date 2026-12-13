import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { getAddressDetails, validatorToAddress } from '@lucid-evolution/lucid'
import { registry, reserves } from '../evidence.js'
import { vault } from '../reserve.js'
import { committedVault } from '../committed.js'
import { receipts, v2 } from '../contract/receipts.js'
import { cycle } from './payments.js'

test('Published Preprod addresses agree with the archived receipts and compiled spending scripts', () => {
  const offers = JSON.parse(readFileSync(new URL('./proof.json', import.meta.url)))
  const shared = JSON.parse(readFileSync(new URL('../shared/proof.json', import.meta.url)))
  const listed = new Set([...receipts, ...v2].map(row => row[2]))
  for (const {hash} of shared) listed.add(hash)
  for (const step of ['publish','fund','cancel','collect','close']) listed.add(offers[step])
  assert.equal(listed.size, 22)
  assert.equal(registry.length, 8)
  assert.equal(new Set(registry.map(item => item.address)).size, registry.length)
  assert.equal(registry[0].address, vault)
  assert.equal(registry[1].address, committedVault)
  assert.equal(registry[2].policy, offers.policy)
  assert.equal(registry[3].address, validatorToAddress('Preprod',cycle))
  const readme = readFileSync(new URL('../../../README.md', import.meta.url),'utf8')
  for (const {address,policy,tx} of registry) {
    const details = getAddressDetails(address)
    assert.equal(details.networkId, 0)
    assert.equal(details.paymentCredential.type,'Script')
    if (policy !== null) assert.equal(details.paymentCredential.hash,policy)
    assert.ok(listed.has(tx))
    const row = readme.split('\n').find(line => line.includes(address))
    assert.ok(row?.includes(tx) && row.includes(policy ?? 'Spend only'))
  }
})

test('A partial or duplicated Koios response cannot establish a reserve history', async () => {
  await assert.rejects(reserves(async()=>[]), /Incomplete reserve bodies/)
  const repeated = Array(7).fill({tx_hash:receipts[1][2]})
  await assert.rejects(reserves(async()=>repeated), /Missing reserve transaction/)
})
