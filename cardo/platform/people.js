import { randomUUID, randomBytes } from 'node:crypto'
import { allowed, check, found, label } from './errors.js'
import { usd } from './amounts.js'
import { audit } from './db.js'

export function memberCan(member, ...roles) {
  return member.status !== 'removed' && roles.some(role => member.roles.includes(role))
}

export async function notify(tx, person, ref, message) {
  await tx.run(`INSERT INTO notices(workspace,person,ref,message) VALUES ($1,$2,$3,$4)
    ON CONFLICT(workspace,person,ref) DO NOTHING`,[tx.workspace,person,ref,message])
}

export async function insertPerson(tx, name, family = null, id = randomUUID()) {
  const profile = await tx.one('INSERT INTO people(id,name,handle,family) VALUES ($1,$2,$3,$4) RETURNING id,name,handle',
    [id,label(name,48),randomBytes(6).toString('hex'),family])
  const space = await insertSpace(tx, id, 'personal', 'Personal')
  return { ...profile, personal: space.id }
}

export function person(db, name, family) {
  return db.transaction({}, tx => insertPerson(tx, name, family))
}

async function insertSpace(tx, actor, kind, name, initialize) {
  check(kind === 'company' || kind === 'personal', 'invalid_kind', undefined, 422)
  const workspace = randomUUID()
  const personal = kind === 'personal'
  await tx.one("SELECT set_config('kado.scope',$1,true)",[workspace])
  await tx.run('INSERT INTO workspaces(id,name,kind,owner,status) VALUES($1,$2,$3,$4,$5)',
    [workspace,label(name,60),kind,actor,personal ? 'eligible' : 'draft'])
  await tx.run('INSERT INTO members(workspace,person,roles,cap) VALUES ($1,$2,$3,$4)',
    [workspace,actor,personal ? ['owner','employee'] : ['owner','finance','employee'],personal ? 100000 : 10000])
  await audit({ ...tx,workspace,actor }, 'workspace.open',workspace)
  if (initialize) await initialize({ ...tx,workspace,actor })
  return { id:workspace }
}

export function createSpace(db, actor, kind, name, initialize) {
  return db.transaction({actor}, tx => insertSpace(tx, actor, kind, name, initialize))
}

export function inbox(db, actor) {
  return db.transaction({actor}, async tx => {
    const profile = found(await tx.one('SELECT id,name,handle,family IS NOT NULL AS demo FROM people WHERE id=$1',[actor]))
    const testers = profile.demo ? await tx.run(`SELECT id,name,handle FROM people
      WHERE family=(SELECT family FROM people WHERE id=$1) ORDER BY created,id`,[actor]) : []
    const spaces = await tx.run('SELECT * FROM memberships()')
    const invites = await tx.run('SELECT * FROM invitations()')
    return { profile, spaces, invites, testers }
  })
}

export function eligible(space, member, now = Date.now()) {
  return space.status === 'eligible' && space.eligible_until.getTime() > now &&
    member?.status === 'active' && member.eligible_until.getTime() > now
}

export async function enrollCompany(tx, action) {
  const {space,actor,member} = tx
  check(space.kind === 'company','company_only')
  if (action === 'submit') {
    allowed(memberCan(member,'owner'))
    check(space.status === 'draft','already_submitted')
  } else {
    allowed(memberCan(member,'approver') && actor !== space.owner)
    check(space.status === 'review' && ['approve','reject'].includes(action),'not_under_review')
  }
  // These decisions qualify synthetic workspaces for the isolated rehearsal only.
  const state = { submit:'review',approve:'eligible',reject:'restricted' }[action]
  if(state==='eligible') {
    const { openBudget } = await import('./budget.js')
    await openBudget(tx)
  }
  await tx.run('UPDATE workspaces SET status=$2,version=version+1 WHERE id=$1',[space.id,state])
  await notify(tx,space.owner,`application:${space.version}`,'Company status changed to ' + state)
  return { id:space.id, state }
}

export async function invite(tx, { handle, role, cap }) {
  allowed(tx.space.kind === 'company' && memberCan(tx.member,'owner','admin'))
  check(['employee','finance','approver','admin','auditor'].includes(role),'bad_role','Select a team role.',422)
  if (role !== 'employee') allowed(memberCan(tx.member,'owner'))
  const amount = role === 'employee' ? usd(cap,0) : 0
  const target = found(await tx.one(`SELECT id FROM people WHERE handle=$1
    AND family IS NOT DISTINCT FROM (SELECT family FROM people WHERE id=$2)`,
  [label(handle,12,12).toLowerCase(),tx.actor]))
  check(!(await tx.one('SELECT 1 FROM members WHERE person=$1',[target.id])), 'already_member', 'Already on this team.')
  await tx.run("UPDATE invites SET state='withdrawn' WHERE recipient=$1 AND state='open'",[target.id])
  return tx.one(`INSERT INTO invites(workspace,recipient,creator,roles,cap)
    VALUES($1,$2,$3,$4,$5) RETURNING id`,[tx.workspace,target.id,tx.actor,[role],amount])
}

export async function withdrawInvite(tx, id) {
  allowed(memberCan(tx.member,'owner','admin'))
  return found(await tx.one(`UPDATE invites SET state='withdrawn' WHERE id=$1 AND state='open'
    AND (creator=$2 OR $3) RETURNING id`,[id,tx.actor,memberCan(tx.member,'owner')]))
}

export async function accept(db, actor, workspace, inviteId, disclosure) {
  check(disclosure === true,'disclosure','Review what your employer can see.',422)
  return db.transaction({workspace}, async tx => {
    const invitation = found(await tx.one(`UPDATE invites i SET state='accepted',accepted=now(),disclosure=1
      WHERE i.id=$1 AND i.recipient=$2 AND state='open' AND expires>clock_timestamp()
        AND EXISTS (SELECT 1 FROM members m WHERE m.person=i.creator AND m.status='active'
          AND m.roles && ARRAY['owner','admin'])
      RETURNING roles,cap,creator`,[inviteId,actor]))
    await tx.run('INSERT INTO members(workspace,person,roles,cap) VALUES($1,$2,$3,$4)',
      [workspace,actor,invitation.roles,invitation.cap])
    await audit({ ...tx,actor },'invite.accept',inviteId,'Disclosure v1')
    await notify(tx,invitation.creator,inviteId,'A teammate joined')
    return { id:workspace }
  })
}
