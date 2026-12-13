import test from 'node:test'
import assert from 'node:assert/strict'
import { lab } from './harness.js'
import { act, issue, load, team } from './setup.js'
import { person } from '../people.js'
import { processOne, processQueue } from '../worker.js'
import { provisionTestFunds, simulateDispatch } from '../simulator.js'
import { claim, request } from '../requests.js'
import { freeze } from '../safety.js'
import { recover, settle } from '../settlement.js'
import { overview } from '../views.js'
import { simulatePurchase, reconcile, paymentCoverage } from '../transactions.js'
import { balances } from '../ledger.js'

const withdrawal=amount=>({kind:'withdraw',fee:0,amount,purpose:'Return test USDCx'})

async function personal() {
  const db=await lab(),user=await person(db,'Avery')
  const who={actor:user.id,workspace:user.personal}
  const run=fn=>db.transaction(who,fn)
  const read=()=>run(overview)
  const order=data=>act(db,who,request,data)
  const finish=async data=>processOne(db,who.workspace,(await order(data)).operation)
  await run(tx=>provisionTestFunds(tx,3062))
  await finish(issue)
  const card=(await read()).cards[0]
  await finish(load(card,2062))
  const pay=data=>act(db,who,simulatePurchase,{card:card.id,...data})
  const giveBack=amount=>({kind:'return',card:card.id,version:card.version,fee:0,amount,purpose:'Unused balance'})
  return {db,who,read,run,order,finish,card,pay,giveBack}
}

test('K24 K25 K27 K35 K39 K46 | A return respects holds and only an exact test payout replenishes the wallet once',async()=>{
  const {db,who,read,run,order,finish,pay,giveBack}=await personal()
  await pay({action:'purchase',merchant:'Spotify',amount:899})
  const held=await pay({action:'hold',merchant:'Ride',amount:500})
  await assert.rejects(order(giveBack(602)),{code:'card_low'})
  await finish(giveBack(601))
  assert.equal((await read()).money.free,601)
  assert.equal((await read()).cards[0].available,0)
  await pay({action:'reverse',purchase:held.id})
  await finish(giveBack(500))
  assert.equal((await read()).money.free,1101)
  const {operation}=await order(withdrawal(1101))
  await assert.rejects(order(withdrawal(1)),{code:'funds_low'})
  await run(tx=>claim(tx,operation))
  const receipt=await run(tx=>simulateDispatch(tx,operation))
  const payout=receipt.payout
  assert.equal(payout.units,11010000)
  for(const mismatch of [{units:payout.units+1},{asset:'ADA'},{wallet:'other'},{ref:'other'}]) {
    const result=await run(tx=>settle(tx,operation,{...receipt,payout:{...payout,...mismatch}}))
    assert.equal(result.state,'review')
    assert.equal((await read()).money.usdcx,1000000000)
    assert.equal((await read()).money.reserved,1101)
  }
  await Promise.all([run(tx=>recover(tx,operation)),run(tx=>recover(tx,operation))])
  assert.equal(await processQueue(db),0)
  const after=await read()
  assert.equal(after.requests.find(r=>r.operation===operation).payout,payout.ref)
  assert.equal(after.money.free,0)
  assert.equal(after.money.reserved,0)
  assert.equal(after.money.usdcx,1011010000)
  assert.equal(after.cases.filter(c=>c.state!=='resolved').length,0)
  assert.deepEqual((await run(reconcile)).differences,[])
  for(const asset of ['USD','USDCX']) {
    assert.equal(Object.values(await run(tx=>balances(tx,asset))).reduce((a,b)=>a+b,0),0)
  }
})

test('K24 K25 K39 K46 | Freeze before return protects funds, even one cent prevents retirement and late refunds need review',async()=>{
  const {db,who,read,run,order,finish,card,pay,giveBack}=await personal()
  const purchase=await pay({action:'purchase',merchant:'Spotify',amount:899})
  const control=async kind=>({kind,card:card.id,version:(await read()).cards[0].version,fee:0,purpose:'Manage card'})
  const block=async()=>{
    const op=await act(db,who,freeze,card.id)
    await processOne(db,who.workspace,op.id)
  }
  await finish(giveBack(1100))
  await block()
  await assert.rejects(order(await control('retire')),{code:'unresolved'})
  await assert.rejects(order({...giveBack(1),version:(await read()).cards[0].version}),{code:'frozen'})
  await finish(await control('unfreeze'))
  await finish({...giveBack(1),version:(await read()).cards[0].version})
  await block()
  await finish(await control('retire'))
  assert.equal((await read()).cards.length,0)
  assert.equal((await read()).money.free,1101)
  await pay({action:'refund',amount:899,purchase:purchase.id})
  const after=await read()
  assert.equal(after.money.free,1101)
  assert.equal(after.money.cards,899)
  assert.ok(after.cases.some(c=>c.topic==='offboarding' && c.target===card.id))
  assert.deepEqual((await run(reconcile)).differences,[])
})

test('K13 K17 K25 K41 | Business withdrawals need an independent approver and pay only the company test wallet',async()=>{
  const db=await lab()
  const {owner,employee,approve}=await team(db)
  const read=()=>db.transaction(owner,overview)
  await assert.rejects(act(db,employee,request,withdrawal(10000)),{code:'forbidden'})
  const pending=await act(db,owner,request,withdrawal(10000))
  assert.equal(pending.state,'pending')
  assert.equal((await read()).money.free,10000)
  await approve(pending)
  await processQueue(db)
  assert.equal((await read()).money.free,0)
  assert.equal((await read()).money.usdcx,100000000)
  assert.equal((await read()).budget.used,0)
})

test('K22 K39 K46 | A read-only repeat payment check uses current available funds and never authorizes a charge',async()=>{
  const {db,who,read,pay,card}=await personal()
  const purchase=await pay({action:'purchase',merchant:'Spotify',amount:899})
  const check=(amount,who2=who)=>db.transaction({...who2,read:true},tx=>paymentCoverage(tx,{id:purchase.id,amount}))
  const before=await read()
  assert.equal((await check()).amount,899)
  assert.equal((await check()).after,202)
  assert.equal((await check(1101)).short,0)
  assert.equal((await check(1102)).topUp,500)
  assert.equal((await check(2000)).topUp,899)
  assert.equal((await check(1000000)).topUp,null)
  await assert.rejects(check(0),{code:'bad_amount'})
  const other=await person(db,'Riley')
  await assert.rejects(check(899,{actor:other.id,workspace:other.personal}),{code:'not_found'})
  assert.deepEqual((await read()).money,before.money)
  assert.deepEqual((await read()).activity,before.activity)
  const hold=await pay({action:'hold',merchant:'Ride',amount:600})
  assert.equal((await check()).short,398)
  await pay({action:'capture',purchase:hold.id,amount:500})
  assert.equal((await check()).short,298)
  const op=await act(db,who,freeze,card.id)
  assert.equal((await check()).reason,'frozen')
  await processOne(db,who.workspace,op.id)
  assert.equal((await check(10)).reason,'frozen')
})
