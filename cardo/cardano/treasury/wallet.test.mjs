import assert from 'node:assert/strict'
import test from 'node:test'
import { assetsToValue } from '@lucid-evolution/lucid'
import cbor from '../node_modules/cbor-x/dist/decode-no-eval.cjs'
import { usdcx } from '../../platform/amounts.js'
import { decodeBalance,walletBalance,shortfall } from '../../platform/web/wallet.js'

test('K32 K33 K38 | Local CIP-30 Cardano balance matches USDCx by full mainnet unit and exact precision',()=>{
  const fake='a1'.repeat(28)+usdcx.slice(56)
  const value=assetsToValue({lovelace:12345678n,[usdcx]:30000001n,[fake]:200000000n}).to_cbor_hex()
  assert.deepEqual(decodeBalance(value,1,cbor),{network:1,ada:'12.345678',usdcx:'30.000001'})
  assert.deepEqual(decodeBalance(value,0,cbor),{network:0,ada:'12.345678',usdcx:null})
  assert.equal(decodeBalance(assetsToValue({lovelace:1n}).to_cbor_hex(),1,cbor).usdcx,'0')
  assert.equal(decodeBalance(assetsToValue({lovelace:9_500_000_000_000_001n}).to_cbor_hex(),1,cbor).ada,'9500000000.000001')
  for(const bad of ['0','ff','ff0f','2000','a0','zz','ff'.repeat(66000)]) assert.throws(()=>decodeBalance(bad,1,cbor))
  assert.throws(()=>decodeBalance(value,2,cbor))
})

test('K32 K38 | Wallet reads use only network and balance and discard a change of network',async()=>{
  const calls=[]
  const api={getBalance:async()=>{calls.push('balance');return '01'},
    getNetworkId:async()=>{calls.push('network');return 1}}
  globalThis.CBOR=cbor
  try {
    const wallets={lace:{enable:async()=>api}}
    assert.equal((await walletBalance('lace',wallets)).ada,'0.000001')
    assert.deepEqual(calls,['network','balance','network'])
    const networks=[1,0]
    api.getNetworkId=async()=>networks.shift()
    await assert.rejects(walletBalance('lace',wallets))
    await assert.rejects(walletBalance('unknown',wallets))
  } finally {delete globalThis.CBOR}
})

test('K32 K33 K39 | Mainnet estimate checks the two balances separately, down to one atomic unit',()=>{
  const wallet={network:1,usdcx:'21.199999',ada:'0.849999'}
  const budget={asset:'21.2',ada:'0.85',expiry:'2026-12-13T00:00:00Z'}
  const now=Date.parse(budget.expiry)-1
  assert.deepEqual(shortfall(wallet,budget,now),['0.000001 USDCx','0.000001 ADA'])
  assert.deepEqual(shortfall({...wallet,usdcx:'21.2',ada:'0.85'},budget,now),[])
  assert.deepEqual(shortfall({...wallet,ada:'10'},budget,now),['0.000001 USDCx'])
  assert.throws(()=>shortfall(wallet,budget,now+1))
  assert.throws(()=>shortfall({...wallet,network:0},budget,now))
})
