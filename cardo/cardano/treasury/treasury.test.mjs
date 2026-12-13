import assert from 'node:assert/strict'
import test from 'node:test'
import { ledger } from './test-ledger.js'
import { floor,open,transition } from './protocol.js'
import { releaseTestFunds } from './release.js'
import { commitment,matchesRelease } from './proof.js'

const ada=1_000_000n
const intent='18'.repeat(32)
const rejected=/failed script execution (Spend|Mint)/i

test('Cardo treasury builders refuse Mainnet before constructing a transaction',()=>{
  const live={config:()=>({network:'Mainnet'})}
  assert.throws(()=>open(live,{},floor+1n,[]),assert.AssertionError)
  assert.throws(()=>transition(live,{},null,{},[]),assert.AssertionError)
})

test('K30 K31 K32 K36 | Two distinct keys, competing spends, allowance rollover, pause, resume and recovery',async()=>{
  const vault=await ledger({company:true})
  const open={kind:'open',principal:5000n*ada+floor}
  await assert.rejects(vault.build(open,1),rejected)
  const first=await vault.apply(open)
  assert.equal(first.signatures,2)
  const request=amount=>vault.release(ada*amount,intent)
  await assert.rejects(vault.build(request(300n),1),rejected)
  const competing=await vault.build(request(600n))
  const paid=await vault.apply(request(300n))
  assert.equal(paid.lovelace,300000000)
  assert.equal(paid.ref,'emulator:'+paid.hash+'#1')
  await assert.rejects(vault.submit(competing.cbor))
  const saved=vault.snapshot()
  assert.equal(saved.used,300n*ada)
  assert.equal(saved.principal,4700n*ada+floor)
  assert.equal((await vault.evaluate(request(700n))).signatures,0)
  for(const n of [701n,900n]) await assert.rejects(vault.evaluate(request(n)),rejected)
  assert.deepEqual(vault.snapshot(),saved)
  await vault.apply({kind:'add',amount:ada})
  assert.equal(vault.snapshot().used,300n*ada)
  await vault.apply({kind:'toggle'})
  await assert.rejects(vault.build(request(1n)),rejected)
  await vault.apply({kind:'toggle'})
  await vault.apply(request(700n))
  assert.equal(vault.snapshot().used,1000n*ada)
  vault.advance(600000)
  await vault.apply(request(900n))
  assert.equal(vault.snapshot().window,1n)
  assert.equal(vault.snapshot().used,900n*ada)
  await vault.apply({kind:'toggle'})
  vault.advance(6_000_000)
  await assert.rejects(vault.build({kind:'close'},1),rejected)
  await vault.apply({kind:'close'})
  assert.equal(vault.snapshot(),null)
})

test('K30 K31 K32 K34 | Payment output and salted commitment for one personal conversion',async()=>{
  const expiry=Date.now()+600000
  const req={amount:2062,reviewer:null,terms:{lovelace:168000000,validUntil:new Date(expiry).toISOString()}}
  const target={expiry,units:20620000,intent}
  const release=await releaseTestFunds(req,target)
  const proof=release.proof
  assert.equal(matchesRelease(target,req,release),true)
  for(const change of [{ref:release.ref.replace('#1','#0')},{lovelace:1},{proof:null},
    {proof:{...proof,signatures:2}},{proof:{...proof,release:proof.open}},
    {proof:{...proof,network:'yaci'}},{proof:{...proof,salt:'01'.repeat(32)}}])
    assert.equal(matchesRelease(target,req,{...release,...change}),false)
  assert.equal(matchesRelease({...target,intent:'ab'.repeat(32)},req,release),false)
  assert.equal(matchesRelease(target,{...req,reviewer:'second'},release),false)
  assert.equal(proof.signatures,1)
  assert.equal(proof.network,'emulator')
  assert.equal(release.ref,'emulator:'+proof.release+'#1')
  assert.equal(proof.intent,commitment(target,proof,release.lovelace))
  for(const tamper of [{unit:'other'},{payee:'other'},{open:'other'},{salt:'other'},{network:'other'}])
    assert.notEqual(proof.intent,commitment(target,{...proof,...tamper},release.lovelace))
  assert.notEqual(proof.intent,commitment(target,proof,release.lovelace+1))
  assert.notEqual(proof.intent,commitment({...target,expiry:expiry+1},proof,release.lovelace))
  await assert.rejects(releaseTestFunds(req,{...target,units:1}))
  await assert.rejects(releaseTestFunds(req,{...target,expiry:1}))
})
