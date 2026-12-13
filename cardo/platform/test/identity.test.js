import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { lab } from './harness.js'
import { person, createSpace, inbox, invite, accept, enrollCompany, memberCan } from '../people.js'
import { command } from '../db.js'
import { logout, openSession, session, startPasskey, finishPasskey, changeTester } from '../auth.js'

test('K11 K12 K13 K14 K15 K40 | Invitation binds an existing identity once and cannot activate money alone', async () => {
  const db = await lab()
  const [a,b,c] = await Promise.all(['Ava','Sam','Noah'].map(name => person(db,name)))
  const { id:workspace } = await createSpace(db,a.id,'company','Oak')
  assert.equal((await inbox(db,a.id)).spaces.length,2)
  const send = (body) => command(db,{actor:a.id,workspace},randomUUID(),'invite',body,tx=>invite(tx,body))
  const { id } = await send({handle:b.handle,role:'approver',cap:'0'})
  assert.equal((await inbox(db,b.id)).invites[0].id,id)
  await assert.rejects(accept(db,c.id,workspace,id,true),{code:'not_found'})
  await assert.rejects(accept(db,b.id,workspace,id,false),{code:'disclosure'})
  const outcomes = await Promise.allSettled([accept(db,b.id,workspace,id,true),accept(db,b.id,workspace,id,true)])
  assert.equal(outcomes.filter(o=>o.status==='fulfilled').length,1)
  assert.equal((await inbox(db,b.id)).invites.length,0)
  assert.deepEqual((await inbox(db,b.id)).spaces.find(s=>s.id===workspace).roles,['approver'])
  assert.equal((await inbox(db,b.id)).spaces.find(s=>s.id===workspace).status,'draft')
  const apply = (actor,action) => command(db,{actor,workspace},randomUUID(),'application',{action},tx=>enrollCompany(tx,action))
  await apply(a.id,'submit')
  await assert.rejects(apply(a.id,'approve'),{code:'forbidden'})
  await apply(b.id,'approve')
  assert.equal((await inbox(db,a.id)).spaces.find(s=>s.id===workspace).status,'eligible')
  assert.equal(memberCan({roles:['auditor']},'admin','finance'),false)
  await assert.rejects(send({handle:c.handle,role:'owner',cap:'500'}),{code:'bad_role'})
})

test('K11 K13 K45 | Consume rejected challenges once, revoke every session and isolate trial identities', async () => {
  const db = await lab()
  const origin = 'http://localhost:4190'
  const {nonce,options} = await startPasskey(db,origin,{mode:'register',name:'Sam'})
  assert.equal(options.rp.id,'localhost')
  assert.equal(options.authenticatorSelection.userVerification,'required')
  await assert.rejects(finishPasskey(db,origin,nonce,null,{id:'bad'}),{code:'invalid_passkey'})
  await assert.rejects(finishPasskey(db,origin,nonce,null,{}),{code:'challenge_expired'})
  const a = await person(db,'Sam'), b = await person(db,'Other')
  const key = await openSession(db,a.id), second = await openSession(db,a.id)
  assert.equal(await session(db,key),a.id)
  await assert.rejects(changeTester(db,key,b.id),{code:'forbidden'})
  await logout(db,key,true)
  await assert.rejects(session(db,second),{code:'sign_in'})
})
