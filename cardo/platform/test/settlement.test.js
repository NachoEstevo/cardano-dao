import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { lab } from './harness.js'
import { team, act, issue, load } from './setup.js'
import { claim, request } from '../requests.js'
import { person } from '../people.js'
import { freeze, suspend } from '../safety.js'
import { simulateDispatch, provisionTestFunds, simulatedConversion } from '../simulator.js'
import { processOne, processQueue } from '../worker.js'
import { settle, recover } from '../settlement.js'
import { available, headroom, statement } from '../ledger.js'
import { offer } from '../offers.js'
import { destination, observe } from '../funding.js'
import { overview } from '../views.js'
import { execute } from '../actions.js'

test('K17 K18 K24 K35 K46 K49 | Recover an interrupted personal load from one stored receipt across concurrent requests',async()=>{
  const db=await lab()
  const user=await person(db,'Jo',randomUUID())
  const who={actor:user.id,workspace:user.personal}
  const run=fn=>db.transaction(who,fn)
  await run(tx=>provisionTestFunds(tx,1000))
  const {operation}=await act(db,who,request,issue)
  const created=await processOne(db,who.workspace,operation)
  const card={id:created.card,version:1}
  const q=await offer(db,who,{card:card.id,gross:2062,asset:'USDCx',route:'direct',pricing:'model'})
  const data={...load(card,2062),route:'direct',offer:q.id,scenario:'lost-reply'}
  const order=await act(db,who,request,data)
  const status=(as=who)=>execute(db,as,'requests/status',{id:order.id},randomUUID())
  assert.equal((await status()).state,'queued')
  const result=await processOne(db,who.workspace,order.operation)
  assert.equal(result.state,'review')
  assert.equal((await run(statement)).cards,0)
  assert.equal((await run(overview)).requests[0].stage,'transfer')
  await assert.rejects(act(db,who,request,load(card)),{code:'in_progress'})
  const other=await person(db,'Not Jo')
  await assert.rejects(status({actor:other.id,workspace:other.personal}),{code:'not_found'})
  const both=await Promise.all([status(),status()])
  assert.ok(both.every(r=>r.state==='done'))
  const statement1=await run(overview)
  assert.equal(statement1.cards[0].available,2000)
  assert.equal(statement1.money.usdcx,979380000)
  assert.equal(statement1.cases[0].state,'resolved')
  assert.ok(statement1.requests[0].credit)
  assert.equal((await run(tx=>tx.run("SELECT ref FROM issuer_movements WHERE kind='load'"))).length,1)
  assert.equal((await run(tx=>tx.run("SELECT 1 FROM entries WHERE ref=$1",[order.operation+'/net']))).length,1)
  await assert.rejects(act(db,{actor:other.id,workspace:other.personal},request,
    {...issue,scenario:'lost-reply'}),{code:'forbidden'})
})

test('K13 K17 K18 K49 | Missing evidence never unlocks a reservation or permits an unrelated employee to check it',async()=>{
  const db=await lab()
  const {owner,employee,submit}=await team(db)
  const order=await submit(owner,issue)
  const run=fn=>db.transaction(owner,fn)
  const txId=order.operation
  await run(tx=>claim(tx,txId))
  const status=as=>execute(db,as,'requests/status',{id:order.id,receipt:{result:'confirmed'}},randomUUID())
  await assert.rejects(status(employee),{code:'forbidden'})
  assert.equal((await status(owner)).state,'sent')
  assert.equal((await run(tx=>recover(tx,txId))).state,'review')
  assert.equal((await status(owner)).state,'review')
  assert.equal((await run(statement)).reserved,1000)
  assert.equal((await run(tx=>tx.run('SELECT 1 FROM issuer_movements'))).length,0)
  assert.equal((await run(tx=>tx.run('SELECT 1 FROM cases'))).length,1)
})

test('K17 K20 K23 K35 | Bad issuance proof preserves the transfer for reconciliation and a verified late receipt',async()=>{
  const db=await lab()
  const user=await person(db,'Jo')
  const who={actor:user.id,workspace:user.personal}
  const run=fn=>db.transaction(who,fn)
  await run(provisionTestFunds)
  const q=await offer(db,who,{route:'direct',gross:1000,pricing:'model'})
  const {operation}=await act(db,who,request,{...issue,route:'direct',offer:q.id})
  const task=await run(tx=>claim(tx,operation))
  await simulatedConversion(db,who.workspace,task.op,task.request)
  const receipt=await run(tx=>simulateDispatch(tx,operation))
  assert.equal((await run(tx=>settle(tx,operation,{...receipt,cardRef:'card_test_'+randomUUID()}))).state,'review')
  const saved=await run(tx=>tx.one('SELECT * FROM funding'))
  assert.ok(saved.transfer_id)
  assert.equal(saved.credit_id,null)
  assert.equal((await run(tx=>tx.one('SELECT stage FROM operations'))).stage,'transfer')
  assert.equal(await run(tx=>tx.one('SELECT * FROM cards')),undefined)
  assert.equal((await run(tx=>recover(tx,operation))).state,'done')
  assert.equal((await run(tx=>tx.one('SELECT credit_id FROM funding'))).credit_id,receipt.evidence)
  assert.equal((await run(tx=>tx.one('SELECT state FROM cases'))).state,'resolved')
  assert.equal((await run(tx=>tx.run('SELECT * FROM cards'))).length,1)
})

test('K23 K34 K35 | A reference without the matching Cardano release cannot unlock a top-up',async()=>{
  const db=await lab()
  const {owner,submit}=await team(db,0)
  const q=await offer(db,owner,{route:'deposit',gross:2000,pricing:'model'})
  const {operation}=await submit(owner,{kind:'fund',amount:2000,fee:0,purpose:'Tools',offer:q.id})
  const run=fn=>db.transaction(owner,fn)
  const {request:r}=await run(tx=>claim(tx,operation))
  const e={...await run(tx=>destination(tx,operation)),stage:'release',confirmed:true,
    ref:'yaci:'+'01'.repeat(32)+'#1',lovelace:r.terms.lovelace}
  assert.equal((await run(tx=>observe(tx,operation,e))).state,'review')
  const state=await run(statement)
  assert.equal(state.committedAda,r.terms.lovelace)
  assert.equal(state.transitAda+state.free,0)
  assert.equal((await run(tx=>tx.one('SELECT count(*) FROM issuer_movements'))).count,'0')
})

test('K23 K34 K35 | A repeated proof must have identical content, not just the same reference',async()=>{
  const db=await lab()
  const {owner,submit}=await team(db,0)
  const q=await offer(db,owner,{route:'deposit',gross:2000,pricing:'model'})
  const {operation}=await submit(owner,{kind:'fund',amount:2000,fee:0,purpose:'Tools',offer:q.id})
  const run=fn=>db.transaction(owner,fn)
  const {request:r}=await run(tx=>claim(tx,operation))
  const e={...await run(tx=>destination(tx,operation)),stage:'release',confirmed:true,ref:randomUUID(),lovelace:r.terms.lovelace}
  const add=changes=>run(tx=>observe(tx,operation,{...e,...changes}))
  await add({})
  assert.equal((await add({})).replay,true)
  for (const changed of [{lovelace:1},{confirmed:false},{intent:'other'}])
    await assert.rejects(add(changed),{code:'evidence_conflict'})
  assert.equal((await run(statement)).transitAda,r.terms.lovelace)
})

test('K16 K17 K18 K20 K22 K24 K41 K51 | M01 M02 Lost response after processor debit. Recover without retry.',async()=>{
  const db=await lab()
  const {employee,owner,submit}=await team(db,12000)
  const {workspace}=employee
  await submit(employee,issue)
  await Promise.all([processQueue(db),processQueue(db)])
  const card=await db.transaction(employee,tx=>tx.one('SELECT * FROM cards'))
  assert.equal((await db.transaction(owner,statement)).free,11000)
  const {operation}=await submit(employee,load(card))
  const run=fn=>db.transaction({workspace},fn)
  const claims=await Promise.all([run(tx=>claim(tx,operation)),run(tx=>claim(tx,operation))])
  assert.equal(claims.filter(Boolean).length,1)
  const receipt=await run(tx=>simulateDispatch(tx,operation))
  assert.equal((await run(statement)).cards,0)
  await run(tx=>tx.run("UPDATE operations SET updated=now()-interval '11 minutes' WHERE id=$1",[operation]))
  await processQueue(db)
  await run(tx=>recover(tx,operation))
  await run(tx=>settle(tx,operation,receipt))
  const funds=await run(statement)
  assert.equal(funds.position,10840)
  assert.equal(funds.free,5000)
  assert.equal(funds.cards,5840)
  assert.equal(funds.reserved,0)
  assert.equal((await db.transaction(employee,tx=>headroom(tx,tx.member))).remaining,4000)
  await assert.rejects(act(db,employee,request,load(card)),{code:'funding_limit'})
  assert.equal((await run(tx=>tx.run("SELECT 1 FROM issuer_movements WHERE kind='load'"))).length,1)
})

test('K17 K23 K24 K33 K34 K35 K39 K46 | Personal direct top-up bypasses the Business pocket and requires all three receipts',async()=>{
  const db=await lab()
  const user=await person(db,'Lina')
  const who={actor:user.id,workspace:user.personal}
  await db.transaction(who,tx=>provisionTestFunds(tx,1000))
  const create=await act(db,who,request,issue)
  const {card:id}=await processOne(db,who.workspace,create.operation)
  const card=await db.transaction(who,tx=>tx.one('SELECT * FROM cards WHERE id=$1',[id]))
  const price=await offer(db,who,{gross:2062,route:'direct',card:id,pricing:'model'})
  const job=await act(db,who,request,{...load(card,2062),route:'direct',offer:price.id})
  const settled=await processOne(db,who.workspace,job.operation)
  assert.equal(settled.state,'done')
  const state=await db.transaction(who,statement)
  assert.equal(state.free,0)
  assert.equal(state.position,2000)
  assert.equal(state.cards,2000)
  assert.equal(state.transitAda+state.committedAda,0)
  const f=await db.transaction(who,tx=>tx.one('SELECT * FROM funding'))
  assert.ok(f.release_id && f.swap_id && f.transfer_id && f.credit_id)
  assert.equal((await db.transaction(who,tx=>available(tx,id))).book,2000)
  await assert.rejects(act(db,who,request,{...load(card,2062),route:'direct',offer:price.id}),{ code:'quote_expired' })
})

test('K23 K34 K35 K49 | M05 Wrong token, reorg or partial delivery never credits the workspace',async()=>{
  const db=await lab()
  for (const bad of [{token:'wrong'},{confirmed:false},{units:100},{chain:1},{recipient:'different'}]) {
    const {owner,submit}=await team(db,0)
    const quote=await offer(db,owner,{gross:10000,route:'deposit',pricing:'model'})
    const {operation}=await submit(owner,{kind:'fund',amount:10000,fee:0,purpose:'Operations',offer:quote.id})
    const run=fn=>db.transaction({workspace:owner.workspace},fn)
    const task=await run(tx=>claim(tx,operation))
    const proof=await run(tx=>destination(tx,operation))
    const apply=(stage,extra)=>run(tx=>observe(tx,operation,{ ...proof,ref:randomUUID(),stage,confirmed:true,...extra }))
    await apply('release',{lovelace:task.request.terms.lovelace})
    await apply('swap',{})
    assert.equal((await apply('transfer',bad)).state,'review')
    assert.equal((await run(statement)).position,0)
    assert.equal((await run(statement)).transitAda,800000000)
  }
})

test('K27 K45 K49 | M04 Suspension cancels queued loads. Late unfreeze triggers a fresh freeze.',async()=>{
  const db=await lab()
  const {employee,owner,submit}=await team(db)
  const run=fn=>db.transaction({workspace:owner.workspace},fn)
  const created=await submit(employee,issue)
  await processOne(db,owner.workspace,created.operation)
  const card=await run(tx=>tx.one('SELECT * FROM cards'))
  await submit(employee,load(card))
  await db.transaction(employee,tx=>freeze(tx,card.id))
  await processQueue(db)
  const frozen=await run(tx=>tx.one('SELECT * FROM cards'))
  assert.equal(frozen.state,'frozen')
  assert.equal((await run(statement)).free,9000)
  const {operation}=await submit(owner,{kind:'unfreeze',card:card.id,version:frozen.version,
    holder:employee.actor,fee:0,purpose:'Found phone'})
  await run(tx=>claim(tx,operation))
  await act(db,owner,suspend,{person:employee.actor})
  await assert.rejects(db.transaction(employee,statement),{code:'not_found'})
  await processQueue(db)
  const late=await run(tx=>simulateDispatch(tx,operation))
  await run(tx=>settle(tx,operation,late))
  const pending=await run(tx=>tx.one('SELECT state,desired FROM cards'))
  assert.deepEqual(pending,{state:'active',desired:'frozen'})
  await processQueue(db)
  assert.equal((await run(tx=>tx.one('SELECT state FROM cards'))).state,'frozen')
})
