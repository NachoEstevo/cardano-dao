import { randomUUID, randomInt } from 'node:crypto'
import { check, found } from './errors.js'
import { cardBook, move, testPayout } from './ledger.js'
import { destination, observe } from './funding.js'
import { allocate } from './budget.js'

// This is a test processor with its own account records and receipts. A crash
// after it commits must be resolved by reading its statement, never by charging again.
export async function issuerMove(tx, account, delta) {
  check(Number.isSafeInteger(delta),'bad_posting')
  await tx.run(`INSERT INTO issuer_accounts(workspace,account,amount) VALUES($1,$2,$3)
    ON CONFLICT(workspace,account) DO UPDATE SET amount=issuer_accounts.amount+EXCLUDED.amount`,
    [tx.workspace,account,delta])
}

export async function provisionTestFunds(tx, cents = 0) {
  check(!await tx.one("SELECT 1 FROM entries WHERE ref='faucet'"),'already_funded')
  await move(tx,'faucet','position','treasury',5000000000,'Trial treasury','LOVELACE')
  await move(tx,'test-usdcx','position','treasury',1000000000,'Trial stablecoin','USDCX')
  if (cents) {
    await move(tx,'opening','position','free',cents,'Trial balance')
    await issuerMove(tx,'free',cents)
  }
}

export async function simulatedConversion(db, workspace, op, request, treasury) {
  const run = fn => db.transaction({ workspace },fn)
  const target = await run(tx => destination(tx,op.id))
  const common = { ...target, confirmed:true }
  if (request.terms.usdcx) {
    const step = await run(tx=>observe(tx,op.id,{ ...common,stage:'dex',ref:'dex:'+randomUUID(),
      usdcx:request.terms.usdcx,lovelace:request.terms.dexOutput,receiver:workspace }))
    if (step.state==='review') return false
  }
  // In the app, a confirmed local Plutus payment is required before the
  // simulated bridge can proceed. Unit tests can use a synthetic reference.
  const origin = treasury ? await treasury(request,target) :
    {ref:'model:'+randomUUID(),lovelace:request.terms.lovelace}
  check(origin?.ref && origin?.lovelace && (!treasury || origin.proof),'missing_release')
  for (const stage of ['release','swap','transfer']) {
    const result = await run(tx => observe(tx,op.id, { ...common, stage, ref:stage+':'+randomUUID(),
      ...(stage==='release' ? {ref:origin.ref,lovelace:origin.lovelace,proof:origin.proof} : {}) }))
    if (result.state==='review') return false
  }
  return true
}

export async function simulateDispatch(tx, id) {
  const op = found(await tx.one('SELECT * FROM operations WHERE id=$1',[id]))
  const previous = await tx.one('SELECT snapshot FROM issuer_movements WHERE ref=$1',[op.ref])
  if (previous) return previous.snapshot
  check(op.state==='sent','not_dispatched')
  const r = op.request ? found(await tx.one("SELECT *,to_char(period,'YYYY-MM-DD') AS month FROM requests WHERE id=$1",[op.request])) : null
  const amount = r?.amount ?? 0
  const receipt = { ref:op.ref, workspace:tx.workspace, card:op.card, kind:op.kind, amount, fee:r?.fee ?? 0,
    result:'confirmed', evidence:'lab:'+randomUUID(), net:amount-(r?.fee ?? 0) }
  if (r && r.route!=='balance') {
    check(op.stage==='transfer','missing_transfer')
    receipt.deposit = await destination(tx,id)
  }
  switch(op.kind) {
    case 'issue':
      if (r.route==='balance') await issuerMove(tx,'free',-amount)
      receipt.cardRef = 'card_test_'+id
      receipt.tail = String(randomInt(1000,10000))
      await issuerMove(tx,cardBook(id),0)
      break
    case 'load':
      if(tx.space.kind==='company') receipt.allocation=await allocate(tx,op,r)
      if (r.route==='balance') await issuerMove(tx,'free',-amount)
      await issuerMove(tx,cardBook(op.card),receipt.net)
      break
    case 'fund': await issuerMove(tx,'free',amount); break
    case 'return':
      await issuerMove(tx,cardBook(op.card),-amount)
      await issuerMove(tx,'free',amount)
      break
    case 'withdraw':
      await issuerMove(tx,'free',-amount)
      receipt.payout=testPayout(tx.workspace,id,amount)
      break
    case 'freeze':
    case 'unfreeze':
    case 'retire': break
    default: throw Error('Unexpected processor command')
  }
  await tx.run('INSERT INTO issuer_movements(workspace,ref,kind,snapshot) VALUES ($1,$2,$3,$4)',
    [tx.workspace,op.ref,op.kind,receipt])
  return receipt
}
