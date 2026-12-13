import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { planningDatabase } from '../db.js'
import { person,inbox,accept } from '../people.js'
import { attach,change,createTeam,dashboard } from './plans.js'
import { ready } from './server.js'

if(process.env.CARDO_DISPOSABLE!=='1'||process.env.RAILWAY_PROJECT_ID) throw Error('Isolated QA database required')
const db=planningDatabase(process.env.CARDO_DB_PASSWORD)
test.after(()=>db.close())
const month=new Date().toISOString().slice(0,7)
test('Production role has row isolation, no trial personas and no issuer or ledger access', async()=>{
  await ready(db)
  await assert.rejects(person(db,'Trial',randomUUID()),{code:'23514'})
  for (const table of ['cards','issuer_accounts','entries','operations'])
    await assert.rejects(db.transaction({},tx=>tx.run('select count(*) from '+table)),{code:'42501'})
})
test('Personal expense is persistent and idempotent and another user cannot access it',async()=>{
  const a=await person(db,'Owner'),b=await person(db,'Other')
  const who={workspace:a.personal,actor:a.id}
  const body={month,amount:'12.01',purpose:'Travel',merchant:'Trains'}
  const key=randomUUID()
  await Promise.all([change(db,who,key,'expense',body),change(db,who,key,'expense',body)])
  await assert.rejects(change(db,who,key,'expense',{...body,amount:'15'}),{code:'key_reused'})
  const data=await db.transaction({...who,read:true},tx=>dashboard(tx))
  assert.equal(data.spent,1201)
  assert.equal(data.requests.length,1)
  await assert.rejects(db.transaction({...who,actor:b.id,read:true},tx=>dashboard(tx)),{code:'not_found'})
  await assert.rejects(change(db,who,randomUUID(),'limit',{limit:'5'}),{code:'limit_in_use'})
})
test('An expense may link one confirmed Mainnet reference without changing its USD value',async()=>{
  const a=await person(db,'Owner'),b=await person(db,'Other')
  const who={workspace:a.personal,actor:a.id}
  const expense=()=>change(db,who,randomUUID(),'expense',{month,amount:'10',purpose:'Travel',merchant:'Taxi'})
  const {id}=await expense()
  const hash='a'.repeat(64),body={id,hash}
  const chain={confirmed:async payment=>payment.id===hash?1530:null}
  await assert.rejects(attach(db,who,randomUUID(),{id,hash:'abc'},chain),{code:'hash'})
  await assert.rejects(attach(db,{...who,actor:b.id},randomUUID(),body,chain),{code:'not_found'})
  await assert.rejects(attach(db,who,randomUUID(),{id,hash:'b'.repeat(64),block:123},chain),{code:'unconfirmed'})
  await attach(db,who,randomUUID(),body,chain)
  assert.equal((await attach(db,who,randomUUID(),body,chain)).replay,true)
  const data=await db.transaction({...who,read:true},tx=>dashboard(tx))
  assert.equal(data.requests[0].inclusion.block,1530)
  assert.equal(data.spent,1000)
  const second=await expense()
  await assert.rejects(attach(db,who,randomUUID(),{id:second.id,hash},chain),{code:'reused'})
})
test('Concurrent reviews fit the monthly limit once, expense releases the unused amount and removal revokes access',async()=>{
  const [owner,sam,other]=await Promise.all(['Owner','Member','Other'].map(name=>person(db,name)))
  const {id:workspace}=await createTeam(db,owner.id,{name:'Studio',limit:'80'})
  const act=(p,action,b)=>change(db,{actor:p.id,workspace},randomUUID(),action,{month,...b})
  const view=p=>db.transaction({actor:p.id,workspace,read:true},tx=>dashboard(tx))
  const invitation=await act(owner,'invite',{handle:sam.handle,cap:'75'})
  assert.equal((await inbox(db,sam.id)).invites[0].id,invitation.id)
  await assert.rejects(accept(db,other.id,workspace,invitation.id,true),{code:'not_found'})
  await accept(db,sam.id,workspace,invitation.id,true)
  const order={amount:'60',purpose:'Art'}
  const ids=await Promise.all([act(sam,'request',order),act(sam,'request',order)])
  await assert.rejects(act(sam,'approve',ids[0]),{code:'forbidden'})
  const result=await Promise.allSettled(ids.map(row=>act(owner,'approve',row)))
  assert.equal(result.filter(x=>x.status==='fulfilled').length,1)
  assert.equal(result.find(x=>x.reason).reason.code,'team_limit')
  const data=await view(owner)
  assert.equal(data.used,6000)
  const {id}=data.requests.find(r=>r.state==='approved')
  await assert.rejects(act(sam,'report',{id,merchant:'Art',amount:'60.01'}),{code:'over_budget'})
  await act(sam,'report',{id,merchant:'Art',amount:'31'})
  assert.equal((await view(sam)).used,3100)
  await assert.rejects(act(sam,'request',{...order,amount:'45'}),{code:'member_limit'})
  await act(owner,'remove',{id:sam.id})
  await assert.rejects(view(sam),{code:'not_found'})
  assert.equal((await view(owner)).spent,3100)
})

async function teamAccess(){
  const [owner,admin,finance,reviewer,auditor,staff,other]=await Promise.all(
    ['Owner','Admin','Finance','Approver','Auditor','Employee','Another'].map(name=>person(db,name)))
  const {id:workspace}=await createTeam(db,owner.id,{name:'Permissions',limit:'100'})
  const who=p=>({actor:p.id,workspace})
  const act=(p,action,fields={})=>change(db,who(p),randomUUID(),action,{month,...fields})
  const view=p=>db.transaction({...who(p),read:true},tx=>dashboard(tx))
  const join=async(p,role,by=owner)=>{
    const {id}=await act(by,'invite',{role,handle:p.handle,cap:'40'})
    await accept(db,p.id,workspace,id,true)
  }
  await join(admin,'admin')
  await join(finance,'finance')
  await join(reviewer,'approver')
  await join(auditor,'auditor')
  await join(staff,'employee',admin)
  return {owner,admin,finance,reviewer,auditor,staff,other,workspace,who,act,view,join}
}

test('Approvers see pending requests only, reports are read-only and staff see their own activity',async()=>{
  const {owner,admin,finance,reviewer,auditor,staff,other,act,view,join}=await teamAccess()
  const order={purpose:'Travel',amount:'20'}
  await join(other,'employee')
  const request=await act(staff,'request',order)
  for(const p of [staff,other,admin,finance,auditor]){
    await assert.rejects(act(p,'approve',request),{code:'forbidden'})
    await assert.rejects(act(p,'decline',request),{code:'forbidden'})
  }
  for(const p of [finance,reviewer,auditor,admin]){
    await assert.rejects(act(p,'request',order),{code:'forbidden'})
    await assert.rejects(act(p,'expense',{...order,merchant:'Shop'}),{code:'forbidden'})
  }
  assert.equal((await view(other)).requests.length,0)
  assert.equal((await view(reviewer)).requests[0].id,request.id)
  await act(reviewer,'approve',request)
  await act(staff,'report',{...request,amount:'11',merchant:'Taxi'})
  assert.equal((await view(reviewer)).requests.length,0)
  for(const p of [owner,finance,auditor]){
    const summary=await view(p)
    assert.equal(summary.rights.reports,true)
    assert.equal(summary.requests[0].merchant,'Taxi')
    assert.equal(summary.spent,1100)
  }
  const manager=await view(admin)
  assert.equal(manager.cap,null)
  assert.equal(manager.spent,null)
  assert.equal(manager.used,null)
  assert.deepEqual(manager.requests,[])
  assert.equal(manager.members.length,2)
  assert.ok(manager.members.every(m=>m.role==='employee' && m.used===null))
  assert.equal((await view(finance)).members.length,0)
  assert.equal((await view(other)).spent,0)
  const next=await act(other,'request',order)
  await act(reviewer,'decline',next)
  assert.equal((await view(other)).requests[0].state,'declined')
})

test('Administrators can manage employees only and cannot replace or withdraw an owner invitation',async()=>{
  const {owner,admin,finance,auditor,staff,other,act,view}=await teamAccess()
  const promote={role:'approver',handle:other.handle}
  await assert.rejects(act(admin,'invite',promote),{code:'forbidden'})
  await assert.rejects(act(auditor,'invite',{handle:other.handle,cap:'20'}),{code:'forbidden'})
  await assert.rejects(act(owner,'invite',{...promote,role:'owner'}),{code:'bad_role'})
  const invitation=await act(owner,'invite',promote)
  await assert.rejects(act(admin,'withdraw',invitation),{code:'forbidden'})
  await assert.rejects(act(admin,'invite',{handle:other.handle,cap:'10'}),{code:'forbidden'})
  assert.equal((await view(admin)).invites.length,0)
  const [row]=(await view(owner)).invites
  assert.equal(row.role,'approver')
  assert.equal(row.cap,0)
  await act(owner,'withdraw',invitation)
  const next=await act(admin,'invite',{handle:other.handle,cap:'10'})
  assert.equal((await view(admin)).invites[0].id,next.id)
  await act(admin,'withdraw',next)
  await assert.rejects(act(admin,'limit',{limit:'25'}),{code:'forbidden'})
  for(const p of [owner,finance,admin]){
    await assert.rejects(act(admin,'remove',{id:p.id.toUpperCase()}),{code:'forbidden'})
    await assert.rejects(act(admin,'limit',{person:p.id,limit:'1'}),{code:'forbidden'})
  }
  await assert.rejects(act(owner,'remove',{id:owner.id.toUpperCase()}),{code:'forbidden'})
  await assert.rejects(act(admin,'role',{id:staff.id,role:'admin'}),{code:'forbidden'})
  await act(admin,'limit',{person:staff.id,limit:'35'})
  assert.equal((await view(staff)).cap,3500)
  await act(admin,'remove',{id:staff.id})
  await assert.rejects(view(staff),{code:'not_found'})
})

test('Changing roles invalidates existing permissions, unused approvals and stale invitations, preserving reports',async()=>{
  const {owner,admin,staff,other,reviewer,workspace,who,act,view}=await teamAccess()
  const order={purpose:'Travel',amount:'10'}
  const logged=await act(staff,'request',order)
  await act(reviewer,'approve',logged)
  await act(staff,'report',{...logged,amount:'8',merchant:'Shop'})
  const allocated=await act(staff,'request',order)
  await act(owner,'approve',allocated)
  const pending=await act(staff,'request',order)
  await act(owner,'role',{id:staff.id,role:'approver'})
  await assert.rejects(act(staff,'approve',pending),{code:'forbidden'})
  await assert.rejects(act(staff,'report',{...allocated,amount:'1',merchant:'Shop'}),{code:'forbidden'})
  assert.equal((await view(owner)).used,800)
  const checkAttach=()=>attach(db,who(staff),randomUUID(),{...logged,hash:'a'.repeat(64)},
    {confirmed:async()=>assert.fail('read-only role queried the chain')})
  await assert.rejects(checkAttach(),{code:'forbidden'})
  await act(owner,'role',{id:staff.id,role:'auditor'})
  await assert.rejects(checkAttach(),{code:'forbidden'})
  await assert.rejects(act(owner,'role',{id:staff.id,role:'employee',cap:'7'}),{code:'limit_in_use'})
  await act(owner,'role',{id:staff.id,role:'employee',cap:'9'})
  assert.equal((await view(staff)).spent,800)
  const invitation=await act(admin,'invite',{handle:other.handle,cap:'10'})
  await act(owner,'role',{id:admin.id,role:'auditor'})
  await act(owner,'role',{id:admin.id,role:'admin'})
  await assert.rejects(accept(db,other.id,workspace,invitation.id,true),{code:'not_found'})
})
