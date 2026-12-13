import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { commitment } from './proof.js'
import { floor } from './protocol.js'
import { ledger } from './test-ledger.js'

// An isolated escrow per funding order, created with ephemeral test signers.
// It does not escrow future card spending or debit a connected wallet.
export async function releaseTestFunds(request,target,network='emulator') {
  assert.equal(request.terms.validUntil,new Date(target.expiry).toISOString())
  assert.ok(/^[0-9a-f]{64}$/.test(target.intent) && target.units===request.amount*10000)
  const amount=BigInt(request.terms.lovelace)
  const company=!!request.reviewer
  const net=await ledger({network,company,ceiling:amount,allowance:amount})
  const open=await net.apply({kind:'open',principal:amount+floor})
  const proof={network,unit:net.unit,open:open.hash,payee:net.payee,salt:randomBytes(32).toString('hex')}
  const intent=commitment(target,proof,Number(amount))
  assert.ok(target.expiry>net.now() && target.expiry>Date.now(),'Expired test order')
  const release=await net.apply(net.release(amount,intent,target.expiry))
  assert.equal(net.snapshot().principal,floor)
  assert.equal(net.snapshot().used,amount)
  assert.equal(release.signatures,company?2:1)
  const close=await net.apply({kind:'close'})
  assert.equal(net.snapshot(),null)
  return {ref:release.ref,lovelace:release.lovelace,proof:{...proof,intent,close:close.hash,
    block:release.block,signatures:release.signatures,release:release.hash,
    fees:open.fee+release.fee+close.fee}}
}
