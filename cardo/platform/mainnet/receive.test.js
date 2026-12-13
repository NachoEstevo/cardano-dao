import test from 'node:test'
import assert from 'node:assert/strict'
import { walletOwner } from '../../cardano/lace-payment.js'
import { bech32 } from '../../cardano/node_modules/@scure/base/lib/esm/index.js'
import cbor from '../../cardano/node_modules/cbor-x/dist/decode-no-eval.cjs'
import { receivingAddress,copyAddress,unspentAda } from './web/receive.js'

const base='01'+'aa'.repeat(56)
const enterprise='61'+'bb'.repeat(28)
const connected={getNetworkId:async()=>1,getUnusedAddresses:async()=>[base]}

test('CIP-30 Mainnet destinations agree with Cardano serialization for fresh and reused addresses',async()=>{
  assert.deepEqual(await receivingAddress(connected,bech32),{address:walletOwner(base,'Mainnet'),reused:false})
  const used={...connected,getUnusedAddresses:async()=>[],getUsedAddresses:async()=>[enterprise]}
  assert.deepEqual(await receivingAddress(used,bech32),{address:walletOwner(enterprise,'Mainnet'),reused:true})
  for(const invalid of ['','61','60'+enterprise.slice(2),'11'+base.slice(2),'00'+base.slice(2),'e1'+enterprise.slice(2)])
    await assert.rejects(receivingAddress({...connected,getUnusedAddresses:async()=>[invalid]},bech32))
})

test('Copy rejects network changes, a different account and an expired or hidden screen',async()=>{
  const writes=[],clipboard={writeText:a=>writes.push(a)}
  const shown=walletOwner(base,'Mainnet')
  const networks=[1,0]
  for(const wallet of [{...connected,getNetworkId:async()=>networks.shift()},
    {...connected,getUnusedAddresses:async()=>[enterprise]}])
    await assert.rejects(copyAddress(wallet,bech32,shown,()=>true,clipboard))
  await assert.rejects(copyAddress(connected,bech32,shown,()=>false,clipboard))
  assert.deepEqual(writes,[])
  await copyAddress(connected,bech32,shown,()=>true,clipboard)
  assert.deepEqual(writes,[shown])
})

test('Only matching wallet outputs count, including Babbage maps and multiasset values',async()=>{
  const hash='cd'.repeat(32)
  const legacy='82825820'+hash+'0082581d'+enterprise+'1a001e8480'
  const map='82825820'+hash+'01a2005839'+base+'01821a000f4240a0'
  const wallet={...connected,getUtxos:async()=>[legacy,map]}
  assert.equal(await unspentAda(wallet,hash,cbor),3000000n)
  assert.equal(await unspentAda(wallet,'bb'.repeat(32),cbor),0n)
  for(const rows of [[legacy,legacy],[legacy.replace(enterprise,'60'+enterprise.slice(2))],['ff'],null])
    await assert.rejects(unspentAda({...wallet,getUtxos:async()=>rows},hash,cbor))
  const networks=[1,0]
  await assert.rejects(unspentAda({...wallet,getNetworkId:async()=>networks.shift()},hash,cbor))
})
