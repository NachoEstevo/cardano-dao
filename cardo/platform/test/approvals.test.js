import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { lab } from './harness.js'
import { team, act, issue, load } from './setup.js'
import { request, decide, claim, voidStale } from '../requests.js'
import { headroom, statement } from '../ledger.js'
import { offer } from '../offers.js'
import { processQueue } from '../worker.js'

test('K16 K17 K22 K41 | Two holders compete for $100. An independent connection sees one approval waiting.',async()=>{
  const db=await lab()
  const {owner,reviewer,employee,approve}=await team(db,10000)
  async function ask(who) {
    const card=await db.transaction(who,tx=>tx.one(`INSERT INTO cards(workspace,holder,ref,tail,state,desired)
      VALUES($1,$2,$3,'4455','active','active') RETURNING *`,[who.workspace,who.actor,randomUUID()]))
    return act(db,who,request,load(card,7500))
  }
  const a=await ask(owner), b=await ask(employee)
  const started=Promise.withResolvers(), proceed=Promise.withResolvers()
  const first=act(db,reviewer,async function holdApproval(tx,body) {
    const result=await decide(tx,body)
    started.resolve((await tx.one('SELECT pg_backend_pid() AS pid')).pid)
    await proceed.promise
    return result
  },{id:a.id,decision:'approve'})
  first.catch(started.reject)
  const pid=await started.promise
  const second=approve(b).then(()=>null,err=>err.code)
  try {
    const deadline=Date.now()+2500
    let blocked
    do {
      blocked=await db.transaction({read:true},tx=>tx.one(`SELECT pid FROM pg_stat_activity
        WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))`,[pid]))
      if (!blocked) await wait(20)
    } while(!blocked && Date.now()<deadline)
    assert.ok(blocked && blocked.pid!==pid,'Second approval did not wait for the first writer')
    assert.equal((await db.transaction({...owner,read:true},statement)).free,10000)
  } finally {
    proceed.resolve()
    await Promise.allSettled([first,second])
  }
  assert.equal((await first).state,'queued')
  assert.equal(await second,'funds_low')
  const after=await db.transaction(owner,statement)
  assert.equal(after.reserved,7500)
  assert.equal(after.free,2500)
  await db.transaction(reviewer,tx=>voidStale(tx,owner.actor))
})

test('K13 K17 K20 K22 K24 K41 | Independent review, atomic gross caps, rollback and one dispatch per approval',async () => {
  const db = await lab()
  const {owner,reviewer,employee,approve} = await team(db)
  const card = await db.transaction(owner,tx=> tx.one(`INSERT INTO cards(workspace,holder,ref,tail,state,desired)
    VALUES($1,$2,$3,'4400','active','active') RETURNING *`,[tx.workspace,employee.actor,randomUUID()]))
  await assert.rejects(act(db,employee,request,issue),{code:'already_issued'})
  const asks = await Promise.all([1,2].map(()=>act(db,employee,request,load(card,7500))))
  await assert.rejects(act(db,employee,decide,{id:asks[0].id,decision:'approve'}),{code:'forbidden'})
  const results = await Promise.allSettled(asks.map(approve))
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  const { id,operation } = results.find(r=>r.status==='fulfilled').value
  await assert.rejects(approve({id}),{code:'already_decided'})
  const state = await db.transaction(employee,async tx=>({funds:await statement(tx),room:await headroom(tx,tx.member)}))
  assert.equal(state.room.remaining,2500)
  assert.equal(state.funds.free,2500)
  assert.equal(state.funds.reserved,7500)
  await db.transaction(reviewer,tx=>voidStale(tx,employee.actor))
  assert.equal(await db.transaction({workspace:owner.workspace},tx=>claim(tx,operation)),null)
  assert.equal((await db.transaction(owner,statement)).free,10000)
})

test('K22 K33 K34 K46 | Exact one-use price, independent treasury release, no immediate cash credit',async () => {
  const db=await lab()
  const {owner,reviewer,employee,approve}=await team(db,0)
  const input = {route:'deposit',gross:10000,pricing:'model'}
  await assert.rejects(offer(db,employee,input),{code:'forbidden'})
  const q = await offer(db,owner,input)
  const req = {kind:'fund',fee:0,amount:10000,purpose:'Payroll software',offer:q.id}
  await assert.rejects(act(db,owner,request,{...req,amount:20000}),{code:'quote_expired'})
  const pending = await act(db,owner,request,req)
  await assert.rejects(act(db,owner,request,req),{code:'quote_expired'})
  const [a,b]=await Promise.allSettled([approve(pending),approve(pending)])
  assert.equal([a,b].filter(x=>x.status==='fulfilled').length,1)
  const result = await db.transaction(reviewer,statement)
  assert.equal(result.free,0)
  assert.equal(result.committedAda,800000000)
  assert.equal(result.treasury,4200000000)
})

test('K33 K34 K46 | Expired prices cannot fund a request and disappear without changing active prices',async()=>{
  const db=await lab()
  const {owner}=await team(db,0)
  const input={route:'deposit',gross:5000,pricing:'model'}
  const old=await offer(db,owner,input), current=await offer(db,owner,input)
  await db.transaction(owner,tx=>tx.run("UPDATE offers SET expires=now()-interval '1 second' WHERE id=$1",[old.id]))
  const submit=quote=>act(db,owner,request,{kind:'fund',fee:0,amount:5000,purpose:'Tools',offer:quote.id})
  await assert.rejects(submit(old),{code:'quote_expired'})
  await processQueue(db)
  assert.deepEqual(await db.transaction(owner,tx=>tx.run('SELECT id FROM offers')),[{id:current.id}])
  await assert.rejects(submit(old),{code:'quote_expired'})
  assert.equal((await submit(current)).state,'pending')
  assert.equal((await db.transaction(owner,statement)).committedAda,0)
})
