import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { postgres } from './postgres.js'
import { database, migrate } from '../db.js'
import { person } from '../people.js'
import { execute, reveal } from '../actions.js'
import { provisionTestFunds } from '../simulator.js'
import { offer } from '../offers.js'
import { processOne } from '../worker.js'
import { overview, verifyFunding } from '../views.js'
import { releaseTestFunds } from '../../cardano/treasury/release.js'
import { ledger } from '../../cardano/treasury/test-ledger.js'
import { inspectYaci } from '../../cardano/treasury/yaci-proof.js'

const network=process.argv[2]??'yaci'
assert.ok(['yaci','emulator'].includes(network))
const pg=await postgres()
let db
async function test() {
  db=database(await migrate(pg.config))
  const profile=await person(db,'Personal',randomUUID())
  const who={workspace:profile.personal,actor:profile.id}
  const run=fn=>db.transaction(who,fn)
  const read=()=>run(tx=>overview(tx))
  const send=(path,data,key=randomUUID())=>execute(db,who,path,data,key)
  await run(provisionTestFunds)
  async function order(terms,gross) {
    const price=await offer(db,who,{route:'direct',gross,card:terms.card??null,asset:'USDCx',pricing:'model'},network)
    const req={...terms,route:'direct',offer:price.id,purpose:'Test'}
    const key=randomUUID()
    const pending=await send('requests',req,key)
    console.log('Queued',terms.kind,network)
    let failure
    const receipt=await processOne(db,who.workspace,pending.operation,async(request,target)=>{
      try { return await releaseTestFunds(request,target,network) }
      catch(error) {failure=error;throw error}
    })
    if(failure) throw failure
    assert.equal(receipt.state,'done')
    assert.equal((await send('requests',req,key)).replay,true)
    const record=(await read()).requests.find(r=>r.id===pending.id)
    assert.equal(record.proof.network,network)
    assert.equal(record.proof.signatures,1)
    assert.equal(record.release,network+':'+record.proof.release+'#1')
    assert.ok(record.credit && record.transfer && record.swap && record.dex)
    if(network==='yaci') {
      const before=await read()
      const confirmed=await verifyFunding(db,who,pending.id)
      assert.equal(confirmed.release,record.proof.release)
      assert.equal(confirmed.block,record.proof.block)
      assert.equal(confirmed.lovelace,Number(record.lovelace))
      assert.ok(confirmed.recoveryBlock>=confirmed.block)
      const deadline=Date.parse(record.expires)
      const changed={...record.proof,intent:randomUUID().replaceAll('-','').repeat(2)}
      await assert.rejects(inspectYaci(changed,confirmed.lovelace,deadline),{code:'ERR_ASSERTION'})
      await assert.rejects(inspectYaci(record.proof,confirmed.lovelace,deadline+1),{code:'ERR_ASSERTION'})
      assert.deepEqual((await read()).money,before.money)
      console.log('Yaci verified. Wrong order and deadline refused. Recovery block',confirmed.recoveryBlock)
    } else await assert.rejects(verifyFunding(db,who,pending.id),{code:'not_indexed'})
    console.log('Confirmed',terms.kind,JSON.stringify({release:record.release,block:record.proof.block,
      signerCount:record.proof.signatures,localFee:record.proof.fees}))
  }
  await order({kind:'issue',fee:1000,acceptFee:true,product:'online'},1000)
  const [card]=(await read()).cards
  assert.equal(card.available,0)
  const session=randomUUID()
  const {ticket}=await run(tx=>reveal(tx,card.id,null,session))
  assert.equal((await run(tx=>reveal(tx,card.id,ticket,session))).mode,'fictional')
  await order({kind:'load',fee:62,amount:2062,version:card.version,card:card.id},2062)
  assert.equal((await read()).cards[0].available,2000)
  await send('trial/purchases',{card:card.id,amount:899,merchant:'Spotify',action:'purchase'})
  const view=await read()
  assert.equal(view.activity.rows.length,1)
  assert.equal(view.cards[0].available,1101)
  assert.equal(view.money.usdcx,969380000)
  assert.equal(view.money.free+view.money.committedAda+view.money.committedUsdcx+view.money.transitAda,0)
  assert.deepEqual((await send('reconcile',{})).differences,[])
  console.log('Personal card OK. Test USD 20.00 received, 8.99 spent, 11.01 available. Simulated DEX, bridge and issuer.')

  // Use 0.01 test ADA per budget unit to stay below the devnet faucet limit.
  const unit=10_000n
  const vault=await ledger({network,company:true,allowance:1000n*unit})
  await vault.apply({kind:'open',principal:54_000_000n})
  const request=n=>vault.release(n*unit,'45'.repeat(32))
  const failed=/failed script execution Spend/i
  await assert.rejects(vault.evaluate(request(300n),1),failed)
  const paid=await vault.apply(request(300n))
  assert.equal(paid.signatures,2)
  const snapshot=vault.snapshot()
  assert.equal(snapshot.used,300n*unit)
  assert.equal((await vault.evaluate(request(700n))).signatures,0)
  for (const n of [701n,900n]) await assert.rejects(vault.evaluate(request(n)),failed)
  assert.deepEqual(vault.snapshot(),snapshot)
  console.log('Local Plutus evaluation on',network,'state. Used 300/1000. Accepted 700, rejected 701 and 900. No preview signed or sent.')
  await vault.apply({kind:'toggle'})
  await assert.rejects(vault.evaluate(request(200n)),failed)
  const close=await vault.apply({kind:'close'})
  assert.equal(vault.snapshot(),null)
  console.log('Company OK. Rejected single signer, excess and paused release. Recovered balance.',close.hash)
}

try { await test() }
catch(error) {
  console.error(String(error.stack).replace(/[a-zA-Z0-9_]{56,}/g,'[redacted]').slice(0,1300))
  process.exitCode=1
} finally {
  try {await db?.close()} finally {pg.stop()}
}
