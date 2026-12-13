import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { CML } from '@lucid-evolution/lucid'
import { ledger } from './test-ledger.js'
import { floor } from './protocol.js'

// One test ADA represents one dollar of gross allocation. This test policy is
// independent of the live ADA price and is never used to transfer a real asset.
const units=cents=>BigInt(cents)*10_000n

// Public, reproducible emulator identities. No external account or wallet
// accepts these fixtures. Treat these keys as known to every participant.
function identity(id) {
  const seed=createHash('sha256').update('kado-local-emulator-only/v1/'+id).digest()
  const key=CML.PrivateKey.from_normal_bytes(seed)
  const credential=CML.Credential.new_pub_key(key.to_public().hash())
  return {address:CML.EnterpriseAddress.new(0,credential).to_address().to_bech32(),
    privateKey:key.to_bech32(),assets:{lovelace:150_000_000_000n}}
}

export async function monthLedger(workspace,month,limit,history) {
  const start=Date.parse(month+'T00:00:00Z')
  const next=new Date(start)
  next.setUTCMonth(next.getUTCMonth()+1)
  const id=workspace+'/'+month+'/'
  const fixture={start,accounts:[0,1,2].map(i=>identity(id+i)),payee:identity(id+'allocation').address}
  const vault=await ledger({company:true,allowance:units(limit),period:next.getTime()-start,fixture})
  // Keep a balance above the allowance so an over-budget preview fails
  // because of the spending rule, not the output minimum or insufficient ADA.
  const principal=units(5*limit)+floor
  let previous=null,used=0
  for (const [index,row] of history.entries()) {
    assert.ok(row.revision===index && row.previous===previous && row.unit===vault.unit && row.cap===limit,
      'Wrong company budget lineage')
    const step=row.action==='release' ? vault.release(units(row.used-used),row.intent) : {kind:row.action}
    const receipt=await vault.restore(step,row.signed_tx,row.hash)
    const state=vault.snapshot()
    assert.equal(receipt.block,row.height)
    assert.equal(state.revision,BigInt(index))
    assert.equal(state.used,units(row.used))
    assert.equal(state.principal,principal-units(row.used))
    assert.equal(state.paused,row.paused)
    previous=row.hash
    used=row.used
  }

  async function apply(step) {
    const receipt=await vault.apply(step)
    const s=vault.snapshot()
    assert.equal(receipt.signatures,2)
    assert.equal(s.principal,principal-s.used)
    assert.equal(s.window,0n)
    return {action:step.kind,hash:receipt.hash,previous,cbor:receipt.cbor,unit:vault.unit,block:receipt.block,
      used:Number(s.used/10_000n),revision:Number(s.revision),paused:s.paused}
  }
  return {
    open:()=>apply({kind:'open',principal}),
    toggle:()=>apply({kind:'toggle'}),
    release:(amount,intent)=>apply(vault.release(units(amount),intent)),
    async preview(amount,intent) {
      const current=vault.snapshot()
      assert.ok(current)
      const within=!current.paused && current.used+units(amount)<=units(limit)
      try {
        const result=await vault.evaluate(vault.release(units(amount),intent))
        assert.equal(result.signatures,0)
        assert.ok(within,'Validator accepted a request outside the recorded allowance')
        return true
      } catch(error) {
        if(!within && /failed script execution Spend/i.test(String(error))) return false
        throw error
      }
    }
  }
}
