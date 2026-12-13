import { move, reserved } from './ledger.js'
import { check, found } from './errors.js'
import { review } from './safety.js'
import { audit, fingerprint } from './db.js'
import { matchesRelease } from '../cardano/treasury/proof.js'

// Evidence from separate, test-only verifiers. No user endpoint can provide
// these fields or authorize a credit. Each leg is committed separately.
export async function observe(tx, opId, evidence) {
  const op = found(await tx.one('SELECT * FROM operations WHERE id=$1',[opId]))
  const f = found(await tx.one('SELECT * FROM funding WHERE operation=$1',[opId]))
  const { stage, ref } = evidence
  check(['dex','release','swap','transfer','refund'].includes(stage) &&
    typeof ref==='string' && ref.length>=16 && ref.length<160,'bad_evidence')
  const digest=fingerprint(evidence)
  if (f[stage+'_id'] === ref) {
    check(f.evidence_hashes[stage]===digest,'evidence_conflict','The same reference now has different details.')
    return { state:op.state, replay:true }
  }
  check(op.state==='sent','observation_closed')
  const r = await tx.one('SELECT * FROM requests WHERE id=$1',[op.request])
  const stale = evidence.intent !== f.intent_hash || evidence.confirmed!==true
  const source = 'transit/'+opId
  if (stale) return review(tx,op,'unconfirmed_evidence')
  if (stage==='dex') {
    const { usdcx,lovelace,dexFee,deposit,dexOutput }=r.terms
    if (!usdcx || op.stage!=='dispatch' || evidence.usdcx!==usdcx || evidence.receiver!==tx.workspace ||
        evidence.lovelace!==dexOutput || dexOutput<lovelace) return review(tx,op,'dex_mismatch')
    await move(tx,opId+'/dex-input',reserved(opId),'position',usdcx,'USDCx swapped','USDCX')
    if (dexFee) await move(tx,opId+'/dex-fees',reserved(opId),'position',dexFee,'DEX costs','LOVELACE')
    if (deposit) await move(tx,opId+'/deposit-return',reserved(opId),'treasury',deposit,'Returned deposit','LOVELACE')
    await move(tx,opId+'/dex-output','position',reserved(opId),lovelace,'ADA received','LOVELACE')
    if (dexOutput>lovelace) await move(tx,opId+'/dex-change','position','treasury',dexOutput-lovelace,'ADA change','LOVELACE')
  } else if (stage==='release') {
    if ((evidence.proof || /^(?:emulator|yaci):/.test(ref)) &&
        !matchesRelease({intent:f.intent_hash,units:Number(f.amount),expiry:f.expires.getTime()},r,evidence))
      return review(tx,op,'release_mismatch')
    if (op.stage!==(r.terms.usdcx ? 'dex' : 'dispatch') || evidence.lovelace!==r.terms.lovelace ||
      evidence.expiry!==f.expires.getTime() || !Number.isSafeInteger(evidence.expiry) || evidence.expiry<=Date.now()) {
      return review(tx,op,'invalid_release')
    }
    await move(tx,opId+'/release-input',reserved(opId),source,evidence.lovelace,'ADA sent','LOVELACE')
    if (evidence.proof)
      await tx.run('UPDATE funding SET treasury_proof=$2 WHERE operation=$1',[opId,evidence.proof])
  } else if (stage==='refund') {
    if (op.stage!=='release' || evidence.lovelace!==r.terms.lovelace || evidence.recipient!==tx.workspace)
      return review(tx,op,'refund_mismatch')
    await move(tx,opId+'/refund',source,'treasury',evidence.lovelace,'ADA returned','LOVELACE')
    await tx.run("UPDATE operations SET state='failed' WHERE id=$1",[opId])
  } else {
    const preceding = stage==='swap' ? 'release' : 'swap'
    if (op.stage!==preceding || evidence.token!==f.token || evidence.recipient!==f.destination ||
        evidence.units!==Number(f.amount) || evidence.chain!==137) return review(tx,op,'transfer_mismatch')
    if (stage==='transfer') {
      await move(tx,opId+'/ada',source,'position',r.terms.lovelace,'Converted ADA','LOVELACE')
      await move(tx,opId+'/usdt','position',source,evidence.units,'USDT delivery','USDT_POL')
    }
  }
  // stage passed a fixed whitelist above. Each reference is globally unique.
  await tx.run(`UPDATE funding SET ${stage}_id=$2,evidence_hashes=evidence_hashes || $3::jsonb WHERE operation=$1`,
    [opId,ref,{[stage]:digest}])
  await tx.run('UPDATE operations SET stage=$2,updated=now() WHERE id=$1',[opId,stage])
  await audit(tx,'funding.'+stage,opId)
  return { state:stage }
}

export async function destination(tx,id) {
  const f = found(await tx.one('SELECT * FROM funding WHERE operation=$1',[id]))
  return { intent:f.intent_hash, recipient:f.destination, units:Number(f.amount), token:f.token,
    chain:137, expiry:f.expires.getTime() }
}

export async function settleDelivery(tx, op, ref) {
  const f = found(await tx.one('SELECT * FROM funding WHERE operation=$1',[op.id]))
  check(op.stage==='transfer' && f.release_id && f.swap_id && f.transfer_id && !f.credit_id,'missing_transfer')
  await tx.run('UPDATE funding SET credit_id=$2 WHERE operation=$1',[op.id,ref])
  await move(tx,op.id+'/accepted','transit/'+op.id,'position',Number(f.amount),'Provider receipt','USDT_POL')
}
