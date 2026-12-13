import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { database, migrate, command, audit } from '../db.js'
import { postgres } from '../dev/postgres.js'

test('K09 K10 K12 K16 K48 | RLS, restart, identical writers, rollback and cross-workspace references', async t => {
  const pg = await postgres()
  const config = await migrate(pg.config)
  let db = database(config, 1)
  const other = database(config)
  t.after(async () => {
    try { await Promise.all([db.close(), other.close()]) } finally { pg.stop() }
  })
  const a = randomUUID(), b = randomUUID(), actor = randomUUID()
  await db.transaction({}, async tx => {
    const role = await tx.one("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user")
    assert.deepEqual(role, { rolsuper:false, rolbypassrls:false })
    await tx.run("INSERT INTO people(id,name,handle) VALUES($1,'A','demo')",[actor])
  })
  for (const id of [a,b]) await db.transaction({}, async tx => {
    await tx.one("SELECT set_config('kado.scope',$1,true)",[id])
    await tx.run("INSERT INTO workspaces(id,name,kind,owner,status) VALUES($1,'Oak','company',$2,'eligible')",[id,actor])
    await tx.run("INSERT INTO members(workspace,person,roles,cap) VALUES($1,$2,'{owner}',10000)",[id,actor])
  })
  await db.transaction({workspace:a,actor}, async tx => {
    assert.deepEqual(await tx.run('SELECT id FROM workspaces'), [{ id:a }])
    assert.equal((await tx.run('SELECT * FROM memberships()')).length,2)
  })
  assert.deepEqual(await db.transaction({}, tx => tx.run('SELECT * FROM workspaces')), [])
  await assert.rejects(db.transaction({ workspace:a }, tx => audit(tx,'issue',b).then(() => {
    throw Error('crash')
  })), /crash/)
  await assert.rejects(db.transaction({workspace:a}, tx => tx.run(
    "INSERT INTO entries(workspace,ref,asset,debit,credit,units,memo) VALUES($1,'x','USD','a','b',2,'')", [b])), {code:'42501'})
  const card = await db.transaction({workspace:a}, tx => tx.one(
    "INSERT INTO cards(workspace,holder,ref,tail,state,desired) VALUES($1,$2,'abc','4444','active','active') RETURNING id", [a,actor]))
  await assert.rejects(other.transaction({workspace:b}, tx => tx.run(
    `INSERT INTO purchases(workspace,ref,card,kind,merchant,amount,state,happened)
     VALUES($1,'z',$2,'purchase','Store',33,'pending',now())`,[b,card.id])), {code:'23503'})
  const key = randomUUID()
  const run = (pool, amount = 10) => command(pool, {workspace:a,actor},key,'create',{amount},
    async () => ({ id:randomUUID() }))
  const results = await Promise.all([run(db),run(other)])
  assert.equal(results[0].id,results[1].id)
  assert.equal(results.filter(r=>r.replay).length,1)
  await db.close()
  db = database(config)
  assert.equal((await run(db)).id,results[0].id)
  await assert.rejects(run(other, 50), { code:'key_reused' })
  assert.equal((await db.transaction({workspace:a}, tx => tx.run('SELECT * FROM audit'))).length,1)
  await assert.rejects(db.transaction({workspace:a}, tx => tx.run('DELETE FROM audit')), {code:'42501'})
})
