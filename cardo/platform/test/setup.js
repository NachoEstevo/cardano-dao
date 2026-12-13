import { randomUUID } from 'node:crypto'
import { command } from '../db.js'
import { person, createSpace, accept, invite, enrollCompany } from '../people.js'
import { decide, request } from '../requests.js'
import { move } from '../ledger.js'

export const act = (db, who, fn, body, key = randomUUID()) =>
  command(db,who,key,fn.name,body,tx=>fn(tx,body))

export async function team(db, funds = 10000) {
  const [boss,second,staff] = await Promise.all(['Oak','Jo','Lee'].map(name=>person(db,name)))
  const {id:workspace} = await createSpace(db,boss.id,'company','Oak')
  const owner = {workspace,actor:boss.id}, reviewer = {workspace,actor:second.id}, employee = {workspace,actor:staff.id}
  for (const [target,role] of [[second,'approver'],[staff,'employee']]) {
    const invitation = await act(db,owner,invite,{handle:target.handle,role,cap:'100'})
    await accept(db,target.id,workspace,invitation.id,true)
  }
  await db.transaction(owner,tx=>enrollCompany(tx,'submit'))
  await db.transaction(reviewer,tx=>enrollCompany(tx,'approve'))
  await db.transaction(owner,async tx => {
    if (funds) {
      await move(tx,'deposit','position','free',funds,'Test deposit')
      await tx.run("INSERT INTO issuer_accounts VALUES($1,'free',$2)",[workspace,funds])
    }
    await move(tx,'initial','position','treasury',5000000000,'Test ADA','LOVELACE')
  })
  const approve = async data => act(db,reviewer,decide,{id:data.id,decision:'approve'})
  const submit = async (who,body) => approve(await act(db,who,request,body))
  return {owner,reviewer,employee,approve,submit,staff}
}

export const issue = {kind:'issue',fee:1000,acceptFee:true,product:'online',purpose:'Design tools'}
export const load = (card,amount=6000) => ({kind:'load',card:card.id,version:card.version,amount,
  fee:amount === 6000 ? 160 : Math.ceil(amount*0.025)+10, purpose:'Software'})
