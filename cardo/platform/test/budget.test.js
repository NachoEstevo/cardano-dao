import test from 'node:test'
import assert from 'node:assert/strict'
import { lab } from './harness.js'
import { trial } from '../trial.js'
import { overview } from '../views.js'
import { evaluateBudget } from '../budget.js'
import { act } from './setup.js'
import { decide } from '../requests.js'
import { pause } from '../safety.js'
import { processQueue } from '../worker.js'
import { monthLedger } from '../../cardano/treasury/month.js'
import { utcPeriod } from '../ledger.js'

test('K22 K30 K31 K34 K36 K41 | Orbit Studio uses one Cardano budget for previews and approved card funding',async()=>{
  const db=await lab()
  const {actor,workspace,reviewer,employee}=await trial(db)
  const owner={actor,workspace},staff={actor:employee,workspace},second={actor:reviewer,workspace}
  const read=who=>db.transaction({...who,read:true},tx=>overview(tx))
  const inspect=(amount,who=owner)=>db.transaction({...who,read:true},tx=>evaluateBudget(tx,amount))
  const before=await read(owner)
  assert.equal(before.budget.limit,100000)
  assert.equal(before.budget.used,30000)
  assert.equal(before.budget.remaining,70000)
  assert.equal(before.budget.revision,3)
  const history=await db.transaction({...owner,read:true},tx=>tx.run('SELECT * FROM budget_steps ORDER BY revision'))
  history[1].intent='f'.repeat(64)
  await assert.rejects(monthLedger(workspace,utcPeriod(),100000,history),/signed release/)
  assert.equal((await read(staff)).budget,null)
  await assert.rejects(inspect(70000,staff),{code:'forbidden'})
  for(const [amount,excess] of [[70000,0],[70001,1],[70100,100],[90000,20000]]) {
    const quote=await inspect(amount)
    assert.equal(quote.accepted,excess===0)
    assert.equal(quote.excess,excess)
    assert.equal(quote.signatures,0)
    assert.equal(quote.input,before.budget.input)
  }
  const after=await read(owner)
  assert.deepEqual(after.budget,before.budget)
  assert.deepEqual(after.money,before.money)
  assert.deepEqual(after.requests,before.requests)
  const pending=(await read(second)).requests.find(r=>r.state==='pending')
  const order=await act(db,second,decide,{id:pending.id,decision:'approve'})
  const queued=await read(owner)
  assert.equal(queued.budget.used,30000)
  assert.equal(queued.budget.committed,6000)
  assert.equal(queued.budget.remaining,64000)
  assert.equal((await inspect(70000)).reason,'reserved')
  await processQueue(db)
  const current=await read(owner)
  assert.equal(current.budget.used,36000)
  assert.equal(current.budget.revision,4)
  assert.equal(current.budget.committed,0)
  assert.equal(current.budget.remaining,64000)
  const receipt=current.requests.find(r=>r.operation===order.operation).allocation
  assert.equal(receipt.input,before.budget.input)
  assert.equal(receipt.signatures,2)
  assert.equal(receipt.output,current.budget.input.replace('#0','#1'))
  assert.equal((await read(staff)).cards[0].available,5840)
  assert.equal((await inspect(64000)).accepted,true)
  assert.equal((await inspect(64001)).reason,'allowance')
  await processQueue(db)
  assert.deepEqual((await read(owner)).budget,current.budget)
  await act(db,owner,pause,{paused:true})
  assert.equal((await inspect(64000)).reason,'paused')
  await act(db,owner,pause,{paused:false})
  assert.equal((await inspect(64000)).accepted,true)
  assert.equal((await read(owner)).budget.used,36000)
  await assert.rejects(db.transaction(owner,tx=>tx.run('DELETE FROM budget_steps')),{code:'42501'})
})
