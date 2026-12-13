import { randomUUID } from 'node:crypto'
import { hash, audit } from './db.js'
import { allowed, check, found, label } from './errors.js'
import { cardLoad, cents, tariff } from './amounts.js'
import { available, headroom, releaseReservation, reserve, utcPeriod } from './ledger.js'
import { eligible, memberCan, notify } from './people.js'
import { consumeOffer } from './offers.js'
import { polygon } from './near.js'

async function currentMember(tx, id) {
  const person = found(await tx.one('SELECT * FROM members WHERE person=$1',[id]))
  check(eligible(tx.space,person),'not_eligible','Eligibility needs review.')
  return person
}

function independent(reviewer, r) {
  return memberCan(reviewer,'approver') && ![r.actor,r.holder].includes(reviewer.person)
}

async function checkPolicy(tx, r, dispatch = false) {
  check(!tx.space.paused,'paused','New funding is paused.')
  const actor = await currentMember(tx,r.actor)
  const person = await currentMember(tx,r.holder)
  const { terms, kind, holder } = r
  check(terms.space === tx.space.version && terms.member === person.version &&
    terms.actor === actor.version && terms.tariff === tariff.revision, 'policy_changed','Review the new terms.')
  if (tx.space.kind === 'company') {
    const reviewer = await currentMember(tx,r.reviewer)
    allowed(independent(reviewer,r) && reviewer.version === terms.reviewer)
  } else allowed(tx.space.owner === holder && holder === r.actor)
  check(new Date(r.expires).getTime() > Date.now() && r.month === utcPeriod(),
    'expired','This request expired. Review it again.')
  if (kind === 'fund' || kind === 'withdraw') return
  allowed(memberCan(person,'employee'))
  const card = await tx.one("SELECT * FROM cards WHERE holder=$1 AND state<>'retired'", [holder])
  const competing = await tx.one(`SELECT 1 FROM operations WHERE holder=$1 AND kind IN ('issue','load','return','retire','unfreeze')
    AND state IN ('queued','sent','review') AND request IS DISTINCT FROM $2`,[holder,r.id])
  if (kind === 'budget') return
  check(!competing,'in_progress','A previous card action is still pending.')
  if (kind === 'issue') {
    check(!card,'already_issued','This person already has a card.')
    return
  }
  check(card && card.id === r.card && card.version === terms.card && !card.blocked,
    'card_changed','The card changed. Review the request.')
  if (kind === 'unfreeze' || kind === 'retire') {
    check(card.state==='frozen' && card.desired==='frozen','not_frozen','Freeze the card first.')
    if (kind === 'retire') {
      const state = await available(tx,card.id)
      check(!state.pending && !state.book,'unresolved','Resolve outstanding funds and purchases first.')
    }
  } else {
    check(card.state==='active' && card.desired==='active','frozen','This card is frozen.')
  }
  if (kind === 'load') {
    if(tx.space.kind==='company') check(await tx.one(
      'SELECT 1 FROM budget_steps WHERE period=$1 AND revision=0',[r.month]),'no_budget',
      'Ask the owner to open this month’s budget.')
    const { used,companyUsed } = await headroom(tx,person,r.month)
    const extra = dispatch ? 0 : r.amount
    check(used+extra <= person.cap && companyUsed+extra <= tx.space.cap,
      'funding_limit','This would exceed the monthly funding limit.')
  }
}

export async function request(tx, data) {
  const { kind, purpose, card = null } = data
  const holder = data.holder ?? tx.actor
  const route = data.route ?? (kind === 'fund' ? 'deposit' : 'balance')
  check(['load','issue','budget','fund','return','unfreeze','retire','withdraw'].includes(kind),'bad_kind',undefined,422)
  const personal = tx.space.kind === 'personal'
  const amount = kind === 'issue' ? tariff.issue : ['unfreeze','retire'].includes(kind) ? 0
    : cents(data.amount,kind === 'budget' ? 0 : ['load','fund'].includes(kind) ? 500 : 1)
  const fee = kind === 'issue' ? tariff.issue : kind === 'load' ? amount-cardLoad(amount).net : 0
  check(data.fee === fee,'fee_changed','Check the fee and confirm again.',422)
  const actor = await currentMember(tx,tx.actor)
  const target = await currentMember(tx,holder)
  const owner = memberCan(actor,'owner','admin')
  const finance = memberCan(actor,'owner','finance')
  const self = holder === tx.actor
  const ownCard = self && memberCan(actor,'employee')
  if (personal) allowed(self && kind !== 'budget')
  if (kind === 'fund' || kind === 'withdraw') allowed(finance && self)
  if (kind === 'budget') allowed(owner)
  if (kind === 'load') allowed(ownCard || finance)
  if (kind === 'issue') {
    allowed(ownCard || owner)
    check(data.product === 'online' && data.acceptFee === true,'issue_terms','Confirm the online card and fee.',422)
  }
  if (kind === 'return' || kind === 'retire') allowed(ownCard || finance)
  if (kind === 'unfreeze') allowed(personal ? self : owner)
  check(kind === 'fund' ? route === 'deposit' :
    (route === 'balance' || (route === 'direct' && ['issue','load'].includes(kind) && personal)), 'bad_route')
  const r = { id:randomUUID(), actor:tx.actor, holder, reviewer:null, card, kind, route, amount, fee,
    purpose:label(purpose,120), month:utcPeriod() }
  const terms = { member:target.version, actor:actor.version, space:tx.space.version, tariff:tariff.revision }
  if (data.scenario!==undefined) {
    allowed(personal && kind==='load' && route==='direct' && data.scenario==='lost-reply' &&
      await tx.one('SELECT 1 FROM people WHERE id=$1 AND family IS NOT NULL',[tx.actor]))
    terms.scenario=data.scenario
  }
  if (kind === 'issue') terms.product = 'online'
  if (['load','return','unfreeze','retire'].includes(kind)) {
    const existing = found(await tx.one('SELECT version FROM cards WHERE id=$1 AND holder=$2',[card,holder]))
    check(data.version === existing.version,'card_changed','Refresh this card.')
    terms.card = existing.version
  } else check(card === null,'unexpected_card')
  if (!personal) {
    const reviewer = await tx.one(`SELECT * FROM members WHERE status='active' AND 'approver'=ANY(roles)
      AND eligible_until>now() AND person NOT IN ($1,$2) ORDER BY person LIMIT 1`,[tx.actor,holder])
    check(reviewer,'no_reviewer','Invite an independent approver first.')
    r.reviewer = reviewer.person
    terms.reviewer = reviewer.version
  }
  if (route !== 'balance') Object.assign(terms, await consumeOffer(tx,data.offer,card,route,amount))
  r.terms = terms
  r.expires = new Date(terms.validUntil ?? Date.now()+86400000)
  await checkPolicy(tx,r)
  await tx.run(`INSERT INTO requests(workspace,id,actor,holder,reviewer,card,kind,route,amount,fee,
    purpose,terms,period,expires,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'pending')`,
    [tx.workspace,r.id,r.actor,holder,r.reviewer,card,kind,route,amount,fee,r.purpose,terms,r.month,r.expires])
  if (personal) return approve(tx,r)
  await notify(tx,r.reviewer,r.id,'New request for review')
  return { id:r.id, state:'pending' }
}

export async function readRequest(tx, id) {
  return found(await tx.one("SELECT *,to_char(period,'YYYY-MM-DD') AS month FROM requests WHERE id=$1",[id]))
}

export async function decide(tx, { id, decision, reason }) {
  const r = await readRequest(tx,id)
  allowed(tx.actor === r.reviewer && independent(tx.member,r))
  check(r.state==='pending','already_decided','This request is no longer pending.')
  if (decision === 'decline') {
    await tx.run("UPDATE requests SET state='declined',decided=now() WHERE id=$1",[id])
    await audit(tx,'declined',id,label(reason,150))
    await notify(tx,r.actor,id+'/declined','Request declined')
    return { id,state:'declined' }
  }
  check(decision==='approve','invalid_decision',undefined,422)
  await checkPolicy(tx,r)
  return approve(tx,r)
}

async function approve(tx,r) {
  await tx.run("UPDATE requests SET state='approved',decided=now() WHERE id=$1",[r.id])
  await notify(tx,r.actor,r.id+'/approved','Request approved')
  if (r.kind === 'budget') {
    await tx.run('UPDATE members SET cap=$2,version=version+1 WHERE person=$1',[r.holder,r.amount])
    await voidStale(tx,r.holder)
    return { id:r.id, state:'approved' }
  }
  const id = randomUUID()
  await reserve(tx,id,r)
  await tx.run(`INSERT INTO operations(workspace,id,request,holder,card,kind,state,ref)
    VALUES($1,$2,$3,$4,$5,$6,'queued',$7)`,[tx.workspace,id,r.id,r.holder,r.card,r.kind,'lab_'+id])
  if (r.route !== 'balance') {
    const destination = 'test-invoice-' + randomUUID()
    const digest = hash(JSON.stringify([tx.workspace,id,r.terms,r.amount,destination,polygon]))
    await tx.run(`INSERT INTO funding(workspace,operation,intent_hash,destination,amount,token,expires)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[tx.workspace,id,digest,destination,r.amount*10000,polygon,r.expires])
  }
  return { id:r.id, operation:id, state:'queued' }
}

export async function cancelQueued(tx, op) {
  const r = await readRequest(tx,op.request)
  check(op.state === 'queued','already_dispatched')
  await releaseReservation(tx,op.id,r)
  await tx.run("UPDATE operations SET state='void',stage='cancelled',updated=now() WHERE id=$1",[op.id])
  await tx.run("UPDATE requests SET state='void' WHERE id=$1",[r.id])
  await audit(tx,'reservation.cancelled',op.id)
}

export async function voidStale(tx, person) {
  await tx.run(`UPDATE requests SET state='void' WHERE state='pending' AND $1 IN (actor,holder,reviewer)`,[person])
  const queued = await tx.run(`SELECT o.* FROM operations o JOIN requests r ON r.id=o.request
    AND r.workspace=o.workspace WHERE o.state='queued' AND $1 IN (r.actor,r.holder,r.reviewer)`,[person])
  for (const op of queued) await cancelQueued(tx,op)
}

export async function claim(tx, id) {
  const op = found(await tx.one('SELECT * FROM operations WHERE id=$1',[id]))
  if (op.state !== 'queued') return null
  let r
  if (op.request) {
    r = await readRequest(tx,op.request)
    try { await checkPolicy(tx,r,true) }
    catch (err) {
      if (![403,404,409].includes(err.status)) throw err
      await cancelQueued(tx,op)
      return null
    }
  }
  await tx.run("UPDATE operations SET state='sent',stage='dispatch',updated=now() WHERE id=$1",[id])
  await audit(tx,'dispatch',op.id)
  return { op, request:r }
}
