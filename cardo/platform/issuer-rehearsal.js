import { open, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { check } from './errors.js'
import { cents, grossForNet } from './amounts.js'
import { topupTransaction } from './issuer-records.js'
import { example } from './sandbox-example.js'
import { testMerchant } from './izipay.js'

// Commit a local intent BEFORE each external write. A second invocation may
// read confirmed results. It must never infer failure from a missing receipt.
async function once(dir,step,fn) {
  const intent=join(dir,step+'.intent')
  const proof=join(dir,step+'.json')
  let handle
  try {
    handle=await open(intent,'wx',0o600)
  } catch(err) {
    if(err.code!=='EEXIST') throw err
    const saved=await readFile(proof,'utf8').catch(()=>null)
    check(saved,'issuer_uncertain','Review this operation in the test account. Do not resend.')
    return JSON.parse(saved)
  }
  try {
    await handle.writeFile(new Date().toISOString())
    await handle.sync()
  } finally { await handle.close() }
  const result=await fn()
  const confirmation=await open(proof,'wx',0o600)
  try {
    await confirmation.writeFile(JSON.stringify(result))
    await confirmation.sync()
  } finally { await confirmation.close() }
  return result
}

function required(value) { check(value,'review_required','Check the original sandbox records.') }

// Deliberately fixed personal scenario. The test account needs enough
// existing fictitious balance for issuance. Never purchases or funds live.
export async function rehearse(api,base,run,route='direct',purchase=example.purchase) {
  cents(purchase)
  check(typeof run==='string' && /^[a-z0-9][a-z0-9_-]{5,40}$/.test(run) &&
    ['balance','direct'].includes(route),'invalid_run')
  const ref='kado_'+createHash('sha256').update(run).digest('hex').slice(0,32)
  const dir=join(base,ref)
  await mkdir(dir,{recursive:true,mode:0o700})
  const {issue:fee,rateBps,polygon}=await api.pricing()
  const target=2000
  required(purchase<=target)
  const gross=grossForNet(target,polygon,rateBps)
  const recorded=await once(dir,'terms',async()=>({route,version:2,fee,rateBps,polygon,target,gross,purchase}))
  required(recorded.route===route && recorded.version===2 && recorded.target===target &&
    (recorded.purchase??example.purchase)===purchase && recorded.gross===gross && recorded.fee===fee && recorded.rateBps===rateBps && recorded.polygon===polygon)
  const issue=await once(dir,'issue',()=>api.issue(ref+'_issue'))
  required(issue.available===0)
  const {card}=issue
  const load=await once(dir,'load',()=>api.topup(card,gross,route,ref+'_load'))
  // A provider that rounds commission to nearest can credit one extra cent.
  required(load.gross===gross && load.net>=target && load.net<=target+1)
  if(route==='direct') await once(dir,'confirm',()=>api.confirm(load.payment,ref+'_confirm'))
  const credit=await api.lookup(load.id,card)
  required(credit.state==='credited')
  const entry=topupTransaction(load,credit)
  const paid=await once(dir,'purchase',async()=>{
    const ready=await api.card(card)
    required(ready.tail===issue.tail && ready.available===credit.net)
    return api.purchase(card,purchase,ref+'_purchase')
  })
  const history=await api.history(card)
  const after=await api.card(card)
  return reconcile({route,issue,load,credit,entry,paid,purchase,history,after})
}

// Only return the amounts and the outcome. A display never needs issuer IDs.
export function reconcile({route,issue,load,credit,entry,paid,purchase,history,after}) {
  required(history.length===2 && load.id!==paid.id &&
    history.some(t=>t.id===paid.id && t.kind==='purchase' && t.merchant===testMerchant && t.amount===purchase) &&
    history.some(t=>t.id!==paid.id && t.id===entry &&
      t.kind==='topup' && t.amount===credit.net) &&
    after.tail===issue.tail && paid.balance===credit.net-purchase && after.available===paid.balance)
  return {mode:'IZIPAY sandbox',route,issued:true,historyMatched:true,
    grossCents:credit.gross,creditedCents:credit.net,spentCents:purchase,remainingCents:after.available}
}
