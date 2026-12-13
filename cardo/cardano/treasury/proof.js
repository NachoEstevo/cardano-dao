import { createHash } from 'node:crypto'

// This links a ledger observer's result to a private funding instruction.
// It checks consistency only. The observer must still read the confirmed outputs.
export function commitment(target,proof,lovelace) {
  const fields=['kado-rehearsal-v1',proof.network,proof.unit,proof.open,0,proof.salt,
    target.intent,proof.payee,1,lovelace,target.expiry,2_000_000]
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

const hash=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)

export function matchesRelease(target,request,{ref,lovelace,proof}) {
  if (!proof || !['emulator','yaci'].includes(proof.network)) return false
  const {network,unit,open,release,close,salt,payee,intent,block,fees,signatures}=proof
  return [open,release,close,salt,intent,target.intent].every(hash) &&
    new Set([open,release,close]).size===3 && ref===network+':'+release+'#1' &&
    typeof unit==='string' && /^[a-f0-9]{56}4b61646f5472656173757279$/.test(unit) &&
    typeof payee==='string' && payee.startsWith('addr_test1') &&
    Number.isSafeInteger(block) && block>=0 && Number.isSafeInteger(fees) && fees>0 && fees<=6_000_000 &&
    signatures===(request.reviewer?2:1) && request.terms.lovelace===lovelace &&
    target.units===request.amount*10000 && target.expiry===Date.parse(request.terms.validUntil) &&
    intent===commitment(target,proof,lovelace)
}
