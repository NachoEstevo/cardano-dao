import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID, randomBytes } from 'node:crypto'
import { lab } from './harness.js'
import { team, act, issue, load } from './setup.js'
import { processQueue } from '../worker.js'
import { simulatePurchase, verifyEvent, recordTransaction, reconcile } from '../transactions.js'
import { headroom, balances, statement } from '../ledger.js'
import { issuerMove } from '../simulator.js'
import { pause } from '../safety.js'

async function funded(db) {
  const ctx = await team(db,12000)
  await ctx.submit(ctx.employee,issue)
  await processQueue(db)
  const card=await db.transaction(ctx.employee,tx=>tx.one('SELECT * FROM cards'))
  await ctx.submit(ctx.employee,load(card,10000))
  await processQueue(db)
  const pay = data=>act(db,ctx.employee,simulatePurchase,{card:card.id,...data})
  return {...ctx,card,pay}
}

test('K17 K18 K22 K25 K26 K42 K51 K54 | M08 Rebuild the worked journal through a partial capture and refund',async()=>{
  const db=await lab()
  const {employee,owner,pay,submit,card}=await funded(db)
  const before=await db.transaction(owner,statement)
  assert.equal(before.free,1000)
  assert.equal(before.cards,9740)
  const hold=await pay({action:'hold',amount:4000,merchant:'Linear'})
  const held=await db.transaction(owner,statement)
  assert.equal(held.holds,4000)
  assert.equal(held.position,10740)
  await pay({action:'capture',purchase:hold.id,amount:3850})
  await pay({action:'fee',amount:50,merchant:'Card fee'})
  const refund=await pay({action:'refund',amount:850,purchase:hold.id})
  assert.equal(refund.state,'settled')
  await assert.rejects(pay({action:'refund',amount:3001,purchase:hold.id}),{code:'refund_excess'})
  await submit(employee,{kind:'return',card:card.id,version:1,amount:6689,fee:0,purpose:'Return unused funds'})
  await processQueue(db)
  const after=await db.transaction(owner,statement)
  assert.equal(after.holds,0)
  assert.equal(after.cards,1)
  assert.equal(after.free,7689)
  assert.equal(after.position,7690)
  assert.equal((await db.transaction(employee,tx=>headroom(tx,tx.member))).remaining,0)
  assert.deepEqual((await db.transaction(owner,reconcile)).differences,[])
  for (const asset of ['USD','LOVELACE','USDT_POL']) {
    const book = await db.transaction(owner,tx=>balances(tx,asset))
    assert.equal(Object.values(book).reduce((a,b)=>a+b,0),0)
  }
})

test('K19 K25 K47 K49 | M03 M07 Signed callbacks, final before pending, replay and contradictory final',async()=>{
  const db=await lab()
  const {owner,card}=await funded(db)
  const key = randomBytes(32)
  const sign = raw=>createHmac('sha256',key).update(raw).digest('hex')
  const send=(overrides={})=>{
    const payload = {id:'evt_'+randomUUID(),type:'card.transaction',created:Math.floor(Date.now()/1000),
      data:{sandbox:true,transaction_id:'txn01',card_id:card.ref,amount:10,currency:'USD',type:'purchase',
        group:'purchase',status:'success',is_final:true,is_credit:false,merchant:{name:'Figma'},
        occurred_at:new Date().toISOString(),...overrides}}
    const raw=Buffer.from(JSON.stringify(payload))
    return {raw,event:()=>verifyEvent(raw,sign(raw),key)}
  }
  const commit=event=>db.transaction({workspace:owner.workspace},tx=>recordTransaction(tx,event))
  const {raw,event}=send()
  assert.throws(()=>verifyEvent(Buffer.concat([raw,Buffer.from(' ')]),sign(raw),key),{code:'bad_signature'})
  for(const alter of [{sandbox:false},{currency:'GBP'},{amount:10.5e-7},{is_credit:true}])
    assert.throws(send(alter).event)
  assert.equal((await commit(event())).state,'settled')
  assert.equal((await commit(event())).replay,true)
  assert.equal((await commit(send({status:'pending',is_final:false}).event())).replay,true)
  await commit(send().event())
  const after=await db.transaction(owner,statement)
  assert.equal(after.holds,0)
  assert.equal(after.cards,8740)
  const mismatch=await commit(send({amount:11}).event())
  assert.equal(mismatch.state,'review')
  assert.equal((await db.transaction(owner,statement)).cards,8740)
  assert.equal((await db.transaction(owner,tx=>tx.one('SELECT blocked FROM cards'))).blocked,true)
})

test('K26 K49 K50 | M06 One unreported cent stops funding without rewriting balances',async()=>{
  const db=await lab()
  const {owner}=await funded(db)
  await db.transaction(owner,tx=>issuerMove(tx,'free',-1))
  const result=await db.transaction(owner,reconcile)
  assert.deepEqual(result.differences,[{account:'free',variance:-1}])
  assert.equal((await db.transaction(owner,statement)).free,1000)
  assert.equal(await db.transaction(owner,tx=>tx.space.paused),true)
  await assert.rejects(act(db,owner,pause,{paused:false}),{code:'unresolved'})
  await db.transaction(owner,tx=>issuerMove(tx,'free',1))
  assert.deepEqual((await db.transaction(owner,reconcile)).differences,[])
  assert.equal(await db.transaction(owner,tx=>tx.space.paused),true)
  await act(db,owner,pause,{paused:false})
  assert.equal(await db.transaction(owner,tx=>tx.space.paused),false)
})
