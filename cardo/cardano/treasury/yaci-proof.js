import assert from 'node:assert/strict'
import { datumToHash } from '@lucid-evolution/lucid'
import { indexedOutputs, json, yaciIndexer } from '../yaci/network.js'
import { floor, fromOpening, read, releaseData } from './protocol.js'

// This observer reads only. It never creates a wallet, sends a transaction,
// calls the faucet, or decides whether a card balance should change.
export async function inspectYaci(proof,lovelace,deadline) {
  const indexer=yaciIndexer()
  const hashes=[proof.open,proof.release,proof.close]
  assert.equal(proof.network,'yaci')
  assert.ok(hashes.every(hash=>typeof hash==='string' && /^[a-f0-9]{64}$/.test(hash)))
  const rows=await Promise.all([...hashes.map(hash=>json(indexer,'/txs/'+hash)),
    json(indexer,'/txs/'+proof.release+'/redeemers')])
  return verifyIndexedRelease(proof,lovelace,deadline,rows)
}

const spends=(tx,hash)=>tx.inputs.some(i=>i.tx_hash===hash && i.output_index===0)
function plain(output,address,amount) {
  assert.ok(output && output.address===address && !output.datum && !output.datumHash && !output.scriptRef)
  assert.deepEqual(output.assets,{lovelace:amount})
}

export function verifyIndexedRelease(proof,lovelace,deadline,[open,payment,close,redeemers]) {
  const chain=[open,payment,close]
  assert.deepEqual(chain.map(t=>t.hash),[proof.open,proof.release,proof.close])
  assert.ok(chain.every(t=>t.invalid===false && Number.isSafeInteger(t.block_height) &&
    Number.isSafeInteger(t.fees) && t.fees>0 && t.fees<=2_000_000))
  assert.ok(open.block_height<=payment.block_height && payment.block_height<=close.block_height)
  assert.equal(payment.block_height,proof.block)
  assert.equal(open.fees+payment.fees+close.fees,proof.fees)
  assert.ok(spends(payment,open.hash) && spends(close,payment.hash))
  // The dedicated owner funds the opening from a single seed input.
  assert.equal(open.inputs.length,1)
  const input=open.inputs[0]
  const seed={txHash:input.tx_hash,outputIndex:input.output_index,address:input.address}
  const first=indexedOutputs(open).find(o=>o.outputIndex===0)
  const vault=fromOpening(seed,seed.address,first.datum)
  const value=BigInt(lovelace)
  assert.equal(vault.unit,proof.unit)
  assert.equal(vault.rules.signers.length,proof.signatures===1?1:3)
  assert.equal(vault.rules.ceiling,value)
  assert.equal(vault.rules.allowance,value)
  assert.equal(first.assets.lovelace,value+floor)
  const before=read(vault,first)
  assert.ok(!before.paused && before.used===0n && before.revision===0n)
  const outputs=indexedOutputs(payment)
  const next=outputs.find(o=>o.outputIndex===0)
  const after=read(vault,next)
  assert.ok(!after.paused && after.used===value && after.revision===1n)
  assert.equal(next.assets.lovelace,floor)
  plain(outputs.find(o=>o.outputIndex===1),proof.payee,value)

  // Rebuild the exact Aiken argument. Matching only the amount and the payee
  // would allow another order with the same price to pass this check.
  assert.equal(redeemers.length,1)
  const spend=redeemers[0]
  assert.equal(spend.purpose,'spend')
  assert.equal(spend.script_hash,proof.unit.slice(0,56))
  const data=releaseData(first,{amount:value,payee:proof.payee,intent:proof.intent,deadline})
  assert.equal(spend.redeemer_data_hash,datumToHash(data))
  const returned=indexedOutputs(close)
  plain(returned.find(o=>o.outputIndex===0),vault.recovery,floor)
  assert.ok(returned.every(o=>!o.assets[proof.unit]))
  return {block:payment.block_height,release:payment.hash,lovelace,fees:proof.fees,
    recoveryBlock:close.block_height}
}
