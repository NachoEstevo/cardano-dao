import test from 'node:test'
import assert from 'node:assert/strict'
import { lab } from './harness.js'
import { trial } from '../trial.js'
import { inbox } from '../people.js'
import { simulatePurchase } from '../transactions.js'
import { processQueue } from '../worker.js'
import { overview, exportCsv, transactions } from '../views.js'
import { decide, request } from '../requests.js'
import { attach, receipt, reviewExpense } from '../expenses.js'
import { act, load } from './setup.js'
import { suspend } from '../safety.js'

test('K12 K38 K39 K40 K41 K42 K43 K44 K45 K47 K51 K63 | Approve $60, refuse a second $60, attach proof, export, revoke and keep personal access',async()=>{
  const db=await lab()
  const {actor,workspace,employee,reviewer}=await trial(db)
  const who={actor,workspace}
  const user={actor:employee,workspace}
  const second={actor:reviewer,workspace}
  const personal = (await inbox(db,employee)).spaces.find(s=>s.kind==='personal')
  const read=who=>db.transaction({...who,read:true},tx=>overview(tx))
  const dashboard=await read(who)
  assert.equal(dashboard.cards.length,4)
  assert.equal(dashboard.summary.pending,5999)
  const queue=await read(second)
  assert.equal(queue.money,null)
  assert.equal(queue.activity.rows.length,0)
  const pending=queue.requests.find(s=>s.state==='pending')
  assert.equal(pending.amount,6000)
  await act(db,second,decide,{id:pending.id,decision:'approve'})
  await processQueue(db)
  const view=await read(user)
  assert.equal(view.cards.length,1)
  assert.equal(view.members[0].remaining,4000)
  assert.equal(view.cards[0].available,5840)
  await assert.rejects(act(db,user,request,load(view.cards[0])),{code:'funding_limit'})
  const purchase=await act(db,user,simulatePurchase,{card:view.cards[0].id,merchant:'=test',amount:3100,action:'purchase'})
  const byReceipt=(scope,receipt)=>db.transaction({...scope,read:true},tx=>transactions(tx,{receipt,person:employee}))
  assert.deepEqual((await byReceipt(who,'missing')).rows.map(r=>r.id),[purchase.id])
  await act(db,user,attach,{purchase:purchase.id,note:'Stock photos'})
  assert.deepEqual((await byReceipt(who,'missing')).rows,[])
  assert.deepEqual((await byReceipt(who,'submitted')).rows.map(r=>r.id),[purchase.id])
  assert.deepEqual((await byReceipt(second,'submitted')).rows,[])
  assert.equal((await db.transaction(who,tx=>receipt(tx,purchase.id))).note,'Stock photos')
  await assert.rejects(db.transaction(second,tx=>receipt(tx,purchase.id)),{code:'forbidden'})
  await act(db,who,reviewExpense,{purchase:purchase.id,status:'changes',decision:'Attach receipt'})
  assert.deepEqual((await byReceipt(user,'changes')).rows.map(r=>r.id),[purchase.id])
  const pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgMF77HwAC9wHgivNbawAAAABJRU5ErkJggg=='
  await act(db,user,attach,{purchase:purchase.id,note:'Stock photos',image:pixel})
  const corrected=await db.transaction(who,tx=>receipt(tx,purchase.id))
  assert.equal(corrected.status,'submitted')
  assert.equal(corrected.decision,null)
  assert.match(corrected.image,/^iVBORw0KGgo/)
  await act(db,who,reviewExpense,{purchase:purchase.id,status:'reviewed',decision:'Accepted'})
  assert.deepEqual((await byReceipt(who,'reviewed')).rows.map(r=>r.id),[purchase.id])
  assert.doesNotMatch(await db.transaction(who,tx=>exportCsv(tx,{receipt:'submitted'})),/31\.00/)
  assert.match(await db.transaction(who,tx=>exportCsv(tx,{receipt:'reviewed'})),/31\.00/)
  const csv=await db.transaction(who,tx=>exportCsv(tx,{person:employee}))
  assert.match(csv,/"'=test"/)
  assert.match(csv,/31\.00/)
  assert.doesNotMatch(csv,/Spotify|Figma/)
  await assert.rejects(db.transaction(user,tx=>exportCsv(tx,{})),{code:'forbidden'})
  await act(db,who,suspend,{person:employee})
  await assert.rejects(read(user),{code:'not_found'})
  const privateView=await read({actor:employee,workspace:personal.id})
  assert.equal(privateView.activity.rows[0].merchant,'Spotify')
  await assert.rejects(read({actor,workspace:personal.id}),{code:'not_found'})
})
