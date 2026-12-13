import { allowed, check, found, label } from '../errors.js'
import { usd } from '../amounts.js'
import { command } from '../db.js'
import { createSpace, invite, memberCan, withdrawInvite } from '../people.js'

const owner = tx => memberCan(tx.member,'owner')
const company = tx => tx.space.kind==='company'
const period = () => new Date().toISOString().slice(0,7)+'-01'
const teamRoles=['employee','finance','admin','approver','auditor']

// Existing owners may have multiple roles. Each delegated membership carries
// exactly one role, so a team administrator cannot inherit approval rights.
function access(tx) {
  const isOwner=tx.actor===tx.space.owner && owner(tx)
  const role=isOwner?'owner':tx.member.roles[0]
  allowed(isOwner || (company(tx) && tx.member.roles.length===1 && teamRoles.includes(role)))
  return {role,rights:{
    owner:isOwner,manage:company(tx) && (isOwner || role==='admin'),
    review:company(tx) && (isOwner || role==='approver'),
    reports:isOwner || role==='finance' || role==='auditor',
    request:role==='employee',expense:isOwner
  }}
}

// Registration does not supply a budget or provision any assets.
export function emptyBudget(tx) {
  return tx.run('UPDATE workspaces SET cap=0 WHERE id=$1',[tx.workspace])
}

export function createTeam(db, actor, {name,limit}) {
  const cap=usd(limit)
  return createSpace(db,actor,'company',name,tx=>
    tx.run('UPDATE workspaces SET cap=$1 WHERE id=$2',[cap,tx.workspace]))
}

// The workspace lock held by command serializes approvals, changes of limit
// and expense reports. Only an approval consumes budget. Reporting a lower
// amount releases the difference. No ledger entries or issuer jobs are created.
async function totals(tx,month,person=null) {
  return tx.one(`SELECT coalesce(sum(coalesce(e.amount,r.amount)),0)::int AS used,
      coalesce(sum(e.amount),0)::int AS spent
    FROM requests r LEFT JOIN expenses e ON (r.workspace,r.id)=(e.workspace,e.request)
    WHERE r.period=$1 AND r.state='approved' AND ($2::uuid IS NULL OR r.holder=$2)`,[month,person])
}

async function room(tx,month,person,amount) {
  const member=found(await tx.one("SELECT cap,roles FROM members WHERE person=$1 AND status='active'",[person]))
  const total=await totals(tx,month)
  check(total.used+amount<=tx.space.cap,'team_limit','This exceeds the remaining monthly budget.')
  if(person!==tx.space.owner) {
    allowed(member.roles.length===1 && member.roles[0]==='employee')
    const own=await totals(tx,month,person)
    check(own.used+amount<=member.cap,'member_limit','This exceeds your monthly limit.')
  }
}

export async function dashboard(tx,selected) {
  const current=period()
  const month=selected ? selected+'-01' : current
  check(/^20\d\d-(0[1-9]|1[0-2])-01$/.test(month) && month<=current,'invalid_month',undefined,400)
  const {role,rights}=access(tx)
  const person=rights.request ? tx.actor : null
  const requests=role==='admin' ? [] : await tx.run(`SELECT r.id,r.purpose,r.amount,r.state,r.created,r.actor,
    p.name,e.merchant,e.amount AS spent,e.created AS reported,r.terms->'inclusion' AS inclusion
    FROM requests r JOIN people p ON p.id=r.actor
    LEFT JOIN expenses e ON (e.workspace,e.request)=(r.workspace,r.id)
    WHERE r.period=$1 AND ($2::uuid IS NULL OR r.actor=$2)
      AND (NOT $3 OR r.state='pending') ORDER BY r.created DESC`,[month,person,role==='approver'])
  const members=rights.manage ? await tx.run(`SELECT p.id,p.name,p.handle,m.cap,m.roles[1] AS role,
    CASE WHEN $3 THEN coalesce(sum(coalesce(e.amount,r.amount)),0)::int END AS used
    FROM members m JOIN people p ON m.person=p.id LEFT JOIN requests r
    ON r.workspace=m.workspace AND r.actor=m.person AND r.period=$1 AND r.state='approved'
    LEFT JOIN expenses e ON (e.workspace,e.request)=(r.workspace,r.id)
    WHERE m.status='active' AND m.person<>$2 AND ($3 OR m.roles=ARRAY['employee'])
    GROUP BY p.id,m.cap,m.roles ORDER BY p.name`,[month,tx.actor,rights.owner]) : []
  const invites=rights.manage ? await tx.run(`SELECT i.id,p.name,p.handle,i.cap,i.roles[1] AS role FROM invites i
    JOIN people p ON i.recipient=p.id WHERE i.state='open' AND i.expires>now()
    AND ($1 OR (i.creator=$2 AND i.roles=ARRAY['employee']))`,[rights.owner,tx.actor]) : []
  const summary=role==='admin' ? {cap:null,used:null,spent:null} :
    {cap:person?tx.member.cap:tx.space.cap,...await totals(tx,month,person)}
  return {admin:rights.owner,team:company(tx),role,rights,month:month.slice(0,7),current:current===month,
    ...summary,requests,members,invites}
}

function roleCap(tx,role,cap) {
  check(teamRoles.includes(role),'bad_role','Select a team role.',422)
  if(role!=='employee')return 0
  const value=usd(cap)
  check(value<=tx.space.cap,'team_limit','Set a limit within the team budget.')
  return value
}

async function managedMember(tx,id,ownerAccess) {
  const member=found(await tx.one("SELECT person AS id,roles FROM members WHERE person=$1 AND status='active'",[id]))
  // Compare canonical database UUIDs even when the caller used uppercase.
  allowed(member.id!==tx.space.owner && member.id!==tx.actor && member.roles.length===1 &&
    teamRoles.includes(member.roles[0]) && (ownerAccess || member.roles[0]==='employee'))
  return member
}

async function act(tx,action,body) {
  const month=period()
  const {actor,workspace}=tx
  const {rights}=access(tx)
  if(action==='invite' || action==='withdraw') {
    allowed(rights.manage)
    if(action==='withdraw') {
      if(!rights.owner)allowed(await tx.one(`SELECT 1 FROM invites WHERE id=$1 AND creator=$2
        AND roles=ARRAY['employee'] AND state='open'`,[body.id,actor]))
      return withdrawInvite(tx,body.id)
    }
    const role=body.role??'employee'
    if(!rights.owner){
      allowed(role==='employee')
      // invite() replaces any prior invitation for this recipient. Protect
      // owner invitations and those issued by another administrator.
      allowed(!await tx.one(`SELECT 1 FROM invites i JOIN people p ON p.id=i.recipient
        WHERE p.handle=$1 AND i.state='open' AND i.expires>now()
        AND (i.creator<>$2 OR i.roles<>ARRAY['employee'])`,[label(body.handle,12,12).toLowerCase(),actor]))
    }
    roleCap(tx,role,body.cap)
    return invite(tx,{role,handle:body.handle,cap:body.cap})
  }
  if(action==='limit') {
    const person=body.person??null
    allowed(person===null ? rights.owner : rights.manage)
    if(person!==null)allowed((await managedMember(tx,person,rights.owner)).roles[0]==='employee')
    const cap=usd(body.limit)
    check((await totals(tx,month,person)).used<=cap,'limit_in_use','Already allocated this month. Choose a higher limit.')
    if(person===null) return found(await tx.one('UPDATE workspaces SET cap=$1 WHERE id=$2 RETURNING id',[cap,workspace]))
    check(cap<=tx.space.cap,'team_limit','Set a limit within the team budget.')
    return found(await tx.one("UPDATE members SET cap=$1 WHERE person=$2 AND status='active' RETURNING person AS id",[cap,person]))
  }
  if(action==='remove' || action==='role') {
    allowed(rights.manage && (action==='remove'||rights.owner))
    const member=await managedMember(tx,body.id,rights.owner)
    if(action==='role'){
      const cap=roleCap(tx,body.role,body.cap)
      check(member.roles[0]!==body.role,'same_role','Select a different role.')
      if(body.role==='employee')check((await totals(tx,month,member.id)).spent<=cap,
        'limit_in_use','Choose a limit that covers this month’s expenses.')
      await tx.run('UPDATE members SET roles=$1,cap=$2,version=version+1 WHERE person=$3',
        [[body.role],cap,member.id])
    }else{
      await tx.run("UPDATE members SET status='removed',version=version+1 WHERE person=$1",[member.id])
    }
    await tx.run("UPDATE invites SET state='withdrawn' WHERE creator=$1 AND state='open'",[member.id])
    await tx.run(`UPDATE requests r SET state='void' WHERE actor=$1 AND period=$2 AND state IN ('pending','approved')
      AND NOT EXISTS (SELECT FROM expenses e WHERE e.workspace=r.workspace AND e.request=r.id)`,[member.id,month])
    return {id:member.id}
  }
  check(body.month===month.slice(0,7),'wrong_month','Refresh to see the current month.')
  if(action==='request' || action==='expense') {
    const direct=action==='expense'
    allowed(direct ? rights.expense : rights.request)
    const amount=usd(body.amount)
    await room(tx,month,actor,amount)
    const purpose=label(body.purpose,100)
    const request=await tx.one(`INSERT INTO requests(workspace,actor,holder,kind,route,amount,fee,purpose,terms,period,expires,state)
      VALUES ($1,$2,$2,'budget','balance',$3,0,$4,'{"source":"manual"}',$5,
      ($5::date + interval '1 month') AT TIME ZONE 'UTC',$6) RETURNING id`,
      [workspace,actor,amount,purpose,month,direct?'approved':'pending'])
    if(direct) await record(tx,request.id,body.merchant,amount)
    return request
  }
  allowed(['report','cancel'].includes(action) ? rights.request : rights.review)
  const req=found(await tx.one(`SELECT r.* FROM requests r WHERE r.id=$1 AND period=$2 AND NOT EXISTS
    (SELECT FROM expenses e WHERE e.workspace=r.workspace AND e.request=r.id)`,[body.id,month]))
  if(action==='report') {
    allowed(actor===req.holder && req.state==='approved')
    const amount=usd(body.amount)
    check(amount<=req.amount,'over_budget','Report up to the approved amount.')
    return record(tx,req.id,body.merchant,amount)
  }
  if(action==='cancel') {
    allowed(actor===req.actor && ['pending','approved'].includes(req.state))
    return tx.one("UPDATE requests SET state='void' WHERE id=$1 RETURNING id",[req.id])
  }
  allowed(rights.review && req.state==='pending' && req.actor!==actor)
  check(['approve','decline'].includes(action),'invalid_action',undefined,400)
  if(action==='approve') await room(tx,month,req.actor,req.amount)
  return tx.one('UPDATE requests SET state=$1,reviewer=$2,decided=now() WHERE id=$3 RETURNING id',
    [action==='approve'?'approved':'declined',actor,req.id])
}

function record(tx,request,merchant,amount) {
  return tx.one('INSERT INTO expenses(workspace,request,merchant,amount) VALUES($1,$2,$3,$4) RETURNING id',
    [tx.workspace,request,label(merchant,100),amount])
}

export function change(db,who,key,action,body) {
  return command(db,who,key,action,body,tx=>act(tx,action,body))
}

async function ownExpense(tx,id) {
  const {rights}=access(tx)
  allowed(rights.expense || rights.request)
  return found(await tx.one(`SELECT r.id,r.terms FROM requests r JOIN expenses e
    ON (r.workspace,r.id)=(e.workspace,e.request) WHERE r.actor=$1 AND r.id=$2`,[tx.actor,id]))
}

// A verified chain reference is evidence of inclusion, not a claim about who
// paid or how much a merchant charged. Do not hold a SQL lock across Koios.
export async function attach(db,who,key,{id,hash},chain) {
  check(typeof hash==='string' && /^[a-f0-9]{64}$/.test(hash),'hash','Enter the 64-character transaction hash.',422)
  const existing=await db.transaction({...who,read:true},tx=>ownExpense(tx,id))
  if(existing.terms.inclusion?.hash===hash) return {id,replay:true}
  check(!existing.terms.inclusion,'attached','An on-chain reference is already attached.')
  const block=await chain.confirmed({id:hash})
  check(Number.isSafeInteger(block) && block>0,'unconfirmed','Check the hash or wait for five Mainnet confirmations.')
  return command(db,who,key,'attach',{id,hash},async tx=>{
    const row=await ownExpense(tx,id)
    check(!row.terms.inclusion,'attached')
    const used=await tx.one("SELECT 1 FROM requests WHERE terms->'inclusion'->>'hash'=$1",[hash])
    check(!used,'reused','This transaction is already linked in this workspace.')
    const inclusion={hash,block,checkedAt:new Date().toISOString()}
    return tx.one("UPDATE requests SET terms=jsonb_set(terms,'{inclusion}',$1::jsonb) WHERE id=$2 RETURNING id",[inclusion,id])
  })
}
