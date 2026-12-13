import { randomUUID } from 'node:crypto'
import { audit } from './db.js'
import { allowed, check, found, label } from './errors.js'
import { memberCan, notify } from './people.js'
import { cancelQueued, voidStale } from './requests.js'
import { toggleBudget } from './budget.js'

export async function incident(tx, topic, reason, target, author = null) {
  const record = await tx.one(`INSERT INTO cases(workspace,author,topic,reason,target)
    VALUES($1,$2,$3,$4,$5) RETURNING id`,[tx.workspace,author,topic,reason,target])
  await audit(tx,'case.'+topic,record.id)
  await notify(tx,tx.space.owner,record.id,'A case needs review')
  return record
}

export async function review(tx, op, reason) {
  if (op.state !== 'review') {
    // Preserve the last verified stage. The case owns the reason for review.
    await tx.run("UPDATE operations SET state='review',updated=now() WHERE id=$1",[op.id])
    await incident(tx,'operations',reason,op.id)
  }
  return { id:op.id,state:'review' }
}

export async function freeze(tx, id) {
  const card = found(await tx.one('SELECT * FROM cards WHERE id=$1 AND state<>$2',[id,'retired']))
  allowed(!tx.actor || card.holder===tx.actor || memberCan(tx.member,'owner','admin'))
  const pending = await tx.one(`SELECT * FROM operations WHERE card=$1 AND kind='freeze'
    AND state IN ('queued','sent','review')`,[id])
  if (pending) return { id:pending.id,state:pending.state }
  const jobs = await tx.run(`SELECT * FROM operations WHERE card=$1 AND state='queued' AND request IS NOT NULL`,[id])
  for (const op of jobs) await cancelQueued(tx,op)
  await tx.run("UPDATE requests SET state='void' WHERE card=$1 AND state='pending'",[id])
  await tx.run("UPDATE cards SET desired='frozen',version=version+1 WHERE id=$1",[id])
  const job = randomUUID()
  await tx.run(`INSERT INTO operations(workspace,id,holder,card,kind,state,ref)
    VALUES($1,$2,$3,$4,'freeze','queued',$5)`,[tx.workspace,job,card.holder,id,'lab_'+job])
  return { id:job,state:'queued' }
}

export async function suspend(tx, { person }) {
  allowed(tx.space.kind==='company' && memberCan(tx.member,'owner','admin') && tx.actor!==person)
  const target = found(await tx.one("SELECT * FROM members WHERE person=$1 AND status='active'",[person]))
  allowed(!memberCan(target,'owner') && (memberCan(tx.member,'owner') ||
    (target.roles.length===1 && memberCan(target,'employee'))))
  await tx.run("UPDATE members SET status='removed',version=version+1 WHERE person=$1",[person])
  await tx.run("UPDATE invites SET state='withdrawn' WHERE state='open' AND $1 IN (recipient,creator)",[person])
  await voidStale(tx,person)
  const cards = await tx.run("SELECT id FROM cards WHERE holder=$1 AND state<>'retired'",[person])
  for (const card of cards) {
    await freeze(tx,card.id)
    await incident(tx,'offboarding','Check pending items and recover remaining funds with the issuer.',card.id)
  }
  await audit(tx,'access.removed',person)
  return { id:person,state:'removed' }
}

export async function pause(tx, { paused }) {
  allowed(memberCan(tx.member,'owner') && typeof paused === 'boolean')
  return changeFundingState(tx,paused)
}

export async function changeFundingState(tx, paused) {
  if (paused === tx.space.paused) return { id:tx.workspace,paused }
  if (!paused) check(!await tx.one(`SELECT 1 FROM cases WHERE state<>'resolved' AND topic IN ('reconcile','operations')`),
    'unresolved','Review outstanding differences first.')
  if (paused) {
    const jobs = await tx.run("SELECT * FROM operations WHERE state='queued' AND request IS NOT NULL")
    for (const job of jobs) await cancelQueued(tx,job)
    await tx.run("UPDATE requests SET state='void' WHERE state='pending'")
  }
  await toggleBudget(tx,paused)
  await tx.run('UPDATE workspaces SET paused=$1,version=version+1',[paused])
  return {id:tx.workspace,paused}
}

export async function openCase(tx, { type, reason, purchase }) {
  check(['charge','lost','refund','verification','deposit','support'].includes(type),'invalid_case',undefined,422)
  allowed(!memberCan(tx.member,'auditor'))
  let card
  if (purchase) {
    const item = found(await tx.one(`SELECT p.id,c.id AS card,c.holder FROM purchases p
      JOIN cards c ON p.card=c.id AND p.workspace=c.workspace WHERE p.id=$1`,[purchase]))
    allowed(item.holder===tx.actor || memberCan(tx.member,'owner','finance'))
    card = item.card
  } else if (type==='lost') {
    card = found(await tx.one("SELECT id FROM cards WHERE holder=$1 AND state<>'retired'",[tx.actor])).id
  }
  if (type==='charge') check(purchase,'purchase_required',undefined,422)
  if (type==='charge' || type==='lost') await freeze({ ...tx, actor:null },card)
  return incident(tx,type,label(reason,360),purchase ?? card ?? null,tx.actor)
}
