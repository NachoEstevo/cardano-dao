import { audit } from './db.js'
import { allowed, found, check } from './errors.js'
import { move, reserved, recordLoad, testPayout } from './ledger.js'
import { destination, settleDelivery } from './funding.js'
import { eligible, memberCan, notify } from './people.js'
import { freeze, incident, review } from './safety.js'
import { isDeepStrictEqual } from 'node:util'

// Apply only a normalized and independently matched result. Balance changes
// alone are never a receipt. Completion and posting commit together.
export async function settle(tx, id, receipt) {
  const op = found(await tx.one('SELECT * FROM operations WHERE id=$1',[id]))
  if (op.state==='done') return { id,state:'done',replay:true }
  check(['sent','review'].includes(op.state),'not_dispatched')
  const r = op.request ? found(await tx.one('SELECT * FROM requests WHERE id=$1',[op.request])) : null
  const amount = r?.amount ?? 0
  if (receipt.workspace!==tx.workspace || receipt.ref!==op.ref || receipt.result!=='confirmed' ||
      receipt.kind!==op.kind || receipt.card!==op.card || receipt.amount!==amount ||
      receipt.fee!==(r?.fee ?? 0) || receipt.net!==amount-receipt.fee || !receipt.evidence)
    return review(tx,op,'receipt_mismatch')
  const person = await tx.one('SELECT * FROM members WHERE person=$1',[op.holder])
  const active = eligible(tx.space,person)
  if (op.kind==='issue' && (receipt.cardRef!=='card_test_'+op.id || !/^\d{4}$/.test(receipt.tail)))
    return review(tx,op,'issue_mismatch')
  if(op.kind==='load' && tx.space.kind==='company') {
    const step=await tx.one('SELECT hash FROM budget_steps WHERE operation=$1',[op.id])
    if(!step || receipt.allocation!==step.hash+'#1') return review(tx,op,'allocation_mismatch')
  }
  if (r && r.route!=='balance') {
    if (op.stage!=='transfer' || !isDeepStrictEqual(receipt.deposit,await destination(tx,id)))
      return review(tx,op,'deposit_mismatch')
    await settleDelivery(tx,op,receipt.evidence)
  }
  let card = op.card
  switch(op.kind) {
    case 'issue': {
      card = id
      await tx.run(`INSERT INTO cards(workspace,id,holder,ref,tail,state,desired)
        VALUES($1,$2,$3,$4,$5,'active','active')`,[tx.workspace,card,op.holder,receipt.cardRef,receipt.tail])
      await tx.run('UPDATE operations SET card=$2 WHERE id=$1',[id,card])
      if (r.route==='balance') await move(tx,id+'/issue',reserved(id),'position',amount,'Issuance fee')
      break
    }
    case 'load': await recordLoad(tx,op,r); break
    case 'fund': {
      const affected = await tx.one(`SELECT 1 FROM members WHERE person IN ($1,$2)
        AND (status<>'active' OR eligible_until<=now())`,[r.actor,r.reviewer])
      const restricted = !active || affected || tx.space.paused || r.terms.space!==tx.space.version
      await move(tx,id+'/deposit','position',restricted ? 'restricted' : 'free',amount,'Funding receipt')
      if (restricted) await incident(tx,'funding','Review a late treasury credit.',id)
      break
    }
    case 'return': await move(tx,id+'/return',reserved(id),'free',amount,'Card return'); break
    case 'withdraw': {
      const payout=testPayout(tx.workspace,id,amount)
      if(!isDeepStrictEqual(receipt.payout,payout)) return review(tx,op,'payout_mismatch')
      await move(tx,id+'/withdraw',reserved(id),'position',amount,'Test withdrawal')
      await move(tx,payout.ref,'position','treasury',payout.units,'Test wallet payout',payout.asset)
      break
    }
    case 'freeze':
      await tx.run("UPDATE cards SET state='frozen',desired='frozen',version=version+1 WHERE id=$1",[card])
      break
    case 'unfreeze': {
      const current = await tx.one('SELECT * FROM cards WHERE id=$1',[card])
      const stale = !active || current.version!==r.terms.card || current.blocked
      await tx.run("UPDATE cards SET state='active',desired=$2,version=version+1 WHERE id=$1",
        [card,stale ? 'frozen':'active'])
      if (stale) {
        await incident(tx,'operations','Late unfreeze. Confirm emergency freeze.',card)
        await freeze(tx,card)
      }
      break
    }
    case 'retire':
      await tx.run("UPDATE cards SET state='retired',desired='retired',version=version+1 WHERE id=$1",[card])
      break
    default: throw Error('Unknown operation')
  }
  await tx.run("UPDATE operations SET state='done',stage='confirmed',updated=now() WHERE id=$1",[id])
  if(op.state==='review') {
    await tx.run(`UPDATE cases SET state='resolved',resolution='Verified processor receipt'
      WHERE target=$1 AND topic='operations' AND state='open' AND
      reason IN ('receipt_mismatch','issue_mismatch','deposit_mismatch','allocation_mismatch','payout_mismatch','confirmation_missing')`,[id])
    await audit(tx,'reconciled.'+op.kind,id)
  }
  if (['issue','load'].includes(op.kind) && !active) {
    await freeze(tx,card)
    await incident(tx,'offboarding','Verify residual funds after access ended.',card)
  }
  if (active) await notify(tx,op.holder,id,`${op.kind[0].toUpperCase()+op.kind.slice(1)} confirmed`)
  await audit(tx,'confirmed.'+op.kind,id)
  return { id,state:'done',card }
}

export async function recover(tx, id) {
  const op = found(await tx.one('SELECT * FROM operations WHERE id=$1',[id]))
  if (!['sent','review'].includes(op.state)) return { id,state:op.state }
  const evidence = await tx.one('SELECT snapshot FROM issuer_movements WHERE ref=$1',[op.ref])
  return evidence ? settle(tx,id,evidence.snapshot) : review(tx,op,'confirmation_missing')
}

// Use only the original processor reference and the locally saved statement.
// An active worker owns "sent" until it finishes or the observer takes over.
export async function checkRequest(tx,{id}) {
  const r=found(await tx.one(`SELECT r.actor,r.holder,r.reviewer,o.state,o.id AS operation
    FROM requests r JOIN operations o ON o.workspace=r.workspace AND o.request=r.id WHERE r.id=$1`,[id]))
  allowed([r.actor,r.holder,r.reviewer].includes(tx.actor) || memberCan(tx.member,'owner','finance'))
  if(r.state!=='review') return {id,state:r.state}
  const result=await recover(tx,r.operation)
  return {id,state:result.state}
}
