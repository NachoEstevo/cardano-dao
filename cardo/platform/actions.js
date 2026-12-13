import { check, allowed, found } from './errors.js'
import { audit, command, hash, token } from './db.js'
import { enrollCompany, invite, withdrawInvite, memberCan } from './people.js'
import { request, decide } from './requests.js'
import { freeze, openCase, pause, suspend } from './safety.js'
import { reconcile, simulatePurchase } from './transactions.js'
import { attach, reviewExpense } from './expenses.js'
import { displayOptions,verifyHolder } from './auth.js'
import { openBudget } from './budget.js'
import { checkRequest } from './settlement.js'

const commands = new Map([
  ['budget/open',async tx=>{
    allowed(memberCan(tx.member,'owner') && tx.space.status==='eligible' && !tx.space.paused)
    await openBudget(tx)
    return {id:tx.workspace,state:'open'}
  }],
  ['applications',(tx,b)=>enrollCompany(tx,b.action)],
  ['invites',invite],
  ['invites/withdraw',(tx,b)=>withdrawInvite(tx,b.id)],
  ['members/suspend',suspend],
  ['requests',request],
  ['requests/status',checkRequest],
  ['decisions',decide],
  ['cards/freeze',(tx,b)=>freeze(tx,b.card)],
  ['trial/purchases',simulatePurchase],
  ['cases',openCase],
  ['pause',pause],
  ['receipts',attach],
  ['expenses/review',reviewExpense],
  ['reconcile',async tx=>{
    allowed(memberCan(tx.member,'owner','finance'))
    return reconcile(tx)
  }],
  ['notices/read',async tx=>{
    await tx.run('UPDATE notices SET seen=true WHERE person=$1 AND NOT seen',[tx.actor])
    return {id:tx.actor}
  }]
])

export function execute(db, who, action, body, key) {
  const handle = found(commands.get(action))
  return command(db,who,key,action,body,tx=>handle(tx,body))
}

// A one-use grant bound to session, workspace, member and card.
// Return only the last four digits, even in a trial.
export async function reveal(tx, card, ticket, sessionKey, origin, assertion) {
  const row = found(await tx.one(`SELECT tail,version FROM cards WHERE id=$1 AND holder=$2
    AND state='active' AND desired='active' AND NOT blocked`,[card,tx.actor]))
  const scope = hash([tx.actor,tx.workspace,tx.member.version,card,row.version,sessionKey].join('/'))
  if (!ticket) {
    const key=token()
    const options=await displayOptions(tx,origin)
    await tx.run(`INSERT INTO challenges(digest,ceremony,challenge,identity,expires)
      VALUES($1,'display',$2,$3,now()+interval '30 seconds')`,[hash(key),scope,{challenge:options?.challenge}])
    return {ticket:key,options}
  }
  const proof=typeof ticket==='string' && await tx.one(`DELETE FROM challenges WHERE digest=$1 AND challenge=$2
    AND ceremony='display' AND expires>clock_timestamp() RETURNING identity`,[hash(ticket),scope])
  check(proof,
    'reveal_expired','Confirm again to view test details.',403)
  if(proof.identity.challenge) await verifyHolder(tx,origin,proof.identity.challenge,assertion,tx.actor)
  await audit(tx,'trial.details',card)
  return { mode:'fictional', tail:row.tail }
}
