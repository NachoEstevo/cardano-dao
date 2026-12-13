import { createHmac, timingSafeEqual, randomUUID } from 'node:crypto'
import { hash, audit } from './db.js'
import { allowed, check, label, found } from './errors.js'
import { cents, usd, tariff, cardLoad } from './amounts.js'
import { available, balances, cardBook, headroom, integer, move } from './ledger.js'
import { incident, changeFundingState } from './safety.js'
import { memberCan, notify } from './people.js'
import { issuerMove } from './simulator.js'

// A customer can ask whether a previous charge would fit today. Its merchant
// name alone says nothing about renewal dates or future authorization.
export async function paymentCoverage(tx,{id,amount}) {
  allowed(tx.space.kind==='personal' && tx.actor===tx.space.owner)
  const row=found(await tx.one(`SELECT p.amount,p.merchant,c.id,c.state,c.desired,c.blocked
    FROM purchases p JOIN cards c ON c.workspace=p.workspace AND c.id=p.card
    WHERE p.id=$1 AND p.kind='purchase' AND p.state IN ('settled','declined')
    AND c.holder=$2 AND c.state<>'retired'`,[id,tx.actor]))
  const charge=cents(amount===undefined?row.amount:amount)
  const funds=await available(tx,row.id)
  const short=Math.max(0,charge-funds.available)
  const reason=row.blocked?'review':row.state!=='active'||row.desired!=='active'?'frozen':short?'short':null
  let topUp=null
  if(reason==='short' && !tx.space.paused) {
    const {remaining}=await headroom(tx,tx.member)
    const target=Math.max(tariff.minimum,short)
    if(remaining>=tariff.minimum && cardLoad(remaining).net>=target) topUp=target
  }
  return {merchant:row.merchant,card:row.id,amount:charge,available:funds.available,held:funds.pending,
    short,reason,topUp,after:reason?null:funds.available-charge}
}

// The sandbox gateway only accepts transaction events. Issuance, invoice and
// top-up outcomes come from separate, operation-bound receipts. Never store raw data.
export function verifyEvent(raw, signature, secret, now = Date.now()) {
  check(Buffer.isBuffer(raw) && raw.length <= 65536, 'event_size',undefined,413)
  if (!secret || typeof signature !== 'string' || !/^[a-f0-9]{64}$/.test(signature))
    check(false,'bad_signature',undefined,401)
  const digest = createHmac('sha256',secret).update(raw).digest()
  check(timingSafeEqual(digest,Buffer.from(signature,'hex')),'bad_signature',undefined,401)
  let event
  try { event = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw)) }
  catch { check(false,'bad_event',undefined,400) }
  const d = event?.data
  check(d?.sandbox === true && event.type === 'card.transaction' &&
    typeof event.id === 'string' && /^evt_[A-Za-z0-9_-]{1,110}$/.test(event.id) &&
    Number.isSafeInteger(event.created) && event.created > 0 && event.created*1000 <= now+60000 &&
    typeof d.card_id === 'string' && /^card_test_[A-Za-z0-9_-]{1,110}$/.test(d.card_id) &&
    typeof d.transaction_id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(d.transaction_id) &&
    d.currency === 'USD' && typeof d.amount === 'number' &&
    ['purchase','refund'].includes(d.type) && d.group === d.type && d.is_credit === (d.type === 'refund') &&
    ['success','pending','failed','reversed'].includes(d.status) && d.is_final === (d.status!=='pending') &&
    typeof d.occurred_at === 'string' && d.occurred_at.endsWith('Z') &&
    Number.isFinite(Date.parse(d.occurred_at)) && Date.parse(d.occurred_at) <= now+60000,
  'bad_event',undefined,422)
  return { id:event.id, digest:hash(raw), late:event.created*1000 < now-86400000, cardRef:d.card_id,
    ref:d.transaction_id, amount:usd(String(d.amount)), kind:d.type,
    merchant:label(d.merchant?.name || 'Unknown',100), category:/^\d{4}$/.test(d.merchant?.mcc) ? d.merchant.mcc : null,
    state:({ success:'settled', pending:'pending',failed:'declined',reversed:'reversed' })[d.status],
    happened:d.occurred_at }
}

async function quarantine(tx, card, reason) {
  if (card) await tx.run('UPDATE cards SET blocked=true WHERE id=$1',[card.id])
  await incident(tx,'reconcile',reason,card?.id ?? null)
  return { state:'review' }
}

export async function recordTransaction(tx, e) {
  const card = await tx.one('SELECT * FROM cards WHERE ref=$1',[e.cardRef])
  const duplicate = await tx.one('SELECT digest,result FROM events WHERE id=$1',[e.id])
  if (duplicate) {
    if (duplicate.digest !== e.digest) return quarantine(tx,card,'Event identity conflict')
    return { state:duplicate.result,replay:true }
  }
  const result = !card || e.late ? await quarantine(tx,card,'Unmapped or delayed delivery')
    : await postPurchase(tx,card,e)
  await tx.run("INSERT INTO events(workspace,id,digest,kind,result) VALUES ($1,$2,$3,'card.transaction',$4)",
    [tx.workspace,e.id,e.digest,result.state])
  return result
}

async function postPurchase(tx,card,e) {
  const existing = await tx.one('SELECT * FROM purchases WHERE ref=$1',[e.ref])
  if (existing) {
    if (existing.card!==card.id || existing.kind!==e.kind || existing.merchant!==e.merchant)
      return quarantine(tx,card,'Transaction identity conflict')
    if (e.state==='pending' || (existing.state===e.state && existing.amount===e.amount))
      return { id:existing.id,state:existing.state,replay:true }
    if (existing.state!=='pending' && !(existing.state==='reversed' && e.state==='settled'))
      return quarantine(tx,card,'Inconsistent final transaction')
  }
  const id = existing?.id ?? randomUUID()
  const settled = e.state === 'settled'
  if (existing) {
    await tx.run(`UPDATE purchases SET amount=$2,state=$3,posted=$4 WHERE id=$1`,
      [id,e.amount,e.state,settled ? new Date() : null])
  } else {
    await tx.run(`INSERT INTO purchases(workspace,id,card,ref,kind,merchant,category,amount,state,happened,posted,parent)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [tx.workspace,id,card.id,e.ref,e.kind,e.merchant,e.category,e.amount,e.state,e.happened,
        settled ? new Date() : null,e.parent ?? null])
  }
  if (settled) {
    const refund = e.kind==='refund'
    const book = cardBook(card.id)
    await move(tx,'purchase/'+id,refund ? 'position':book,refund ? book:'position',e.amount,e.kind)
    if ((await available(tx,card.id)).available < 0)
      await quarantine(tx,card,'Settlement exceeds remaining card balance')
    if (card.state==='retired') await incident(tx,'offboarding','Review a post-retirement adjustment.',card.id)
  }
  await audit(tx,'transaction.'+e.state,id)
  await notify(tx,card.holder,id+'/'+e.state,`${e.merchant} · ${e.state}`)
  return { id,state:e.state }
}

// Trial controls. This endpoint cannot take issuer IDs, tenant IDs or states
// as authoritative observations. It originates transactions only on local cards.
export async function simulatePurchase(tx, { action, card:cardId, amount, merchant, purchase }) {
  const card = found(await tx.one('SELECT * FROM cards WHERE id=$1',[cardId]))
  const own = card.holder===tx.actor
  allowed(own || memberCan(tx.member,'finance','owner'))
  const e = { id:'evt_'+randomUUID(), cardRef:card.ref, ref:randomUUID(), kind:'purchase',
    happened:new Date().toISOString(), state:'settled' }
  if (['purchase','hold','fee'].includes(action)) {
    allowed(own)
    check(card.state==='active' && card.desired==='active' && !card.blocked,'frozen','This card is frozen.')
    e.merchant = label(merchant,70)
    e.amount = cents(amount)
    if (action==='fee') e.kind='fee'
    if (action==='hold') e.state='pending'
    if (e.kind!=='fee' && (await available(tx,card.id)).available<amount) e.state='declined'
  } else {
    const prior = found(await tx.one("SELECT * FROM purchases WHERE id=$1 AND card=$2 AND kind='purchase'",[purchase,card.id]))
    e.merchant = prior.merchant
    if (action==='refund') {
      check(prior.state==='settled','not_settled')
      const returned = await tx.one(`SELECT coalesce(sum(amount),0) AS total FROM purchases
        WHERE parent=$1 AND state='settled' AND kind='refund'`,[purchase])
      e.amount = cents(amount)
      check(e.amount <= prior.amount-integer(returned.total),'refund_excess','Refund exceeds the original purchase.')
      e.kind='refund'
      e.parent=prior.id
    } else {
      check(['capture','reverse'].includes(action) && prior.state==='pending','not_pending')
      e.ref=prior.ref
      e.happened=prior.happened
      e.amount = action==='capture' ? cents(amount) : prior.amount
      e.state = action==='capture' ? 'settled' : 'reversed'
    }
  }
  if (e.state==='settled') await issuerMove(tx,cardBook(card.id),e.kind==='refund' ? e.amount : -e.amount)
  return recordTransaction(tx,{...e,digest:hash(JSON.stringify(e))})
}

export async function reconcile(tx) {
  const posted = await balances(tx)
  const expected = { free:(posted.free ?? 0)+(posted.restricted ?? 0) }
  for (const row of await tx.run('SELECT id FROM cards')) expected[cardBook(row.id)]=posted[cardBook(row.id)] ?? 0
  const unsettled = await tx.run(`SELECT o.id,o.kind,o.state,o.card,r.amount,r.route
    FROM operations o LEFT JOIN requests r ON o.request=r.id AND o.workspace=r.workspace
    WHERE o.state IN ('queued','sent','review')`)
  for (const item of unsettled) {
    if (item.route !== 'balance') continue
    const key = item.kind==='return' ? cardBook(item.card) : 'free'
    expected[key] += posted['reserve/'+item.id] ?? 0
  }
  const processor = await tx.run('SELECT account,amount FROM issuer_accounts')
  const actual = Object.fromEntries(processor.map(row=>[row.account,integer(row.amount)]))
  const differences = []
  for (const account of new Set([...Object.keys(actual),...Object.keys(expected)])) {
    const variance = (actual[account] ?? 0)-(expected[account] ?? 0)
    if (variance) differences.push({account,variance})
  }
  if (differences.length && !tx.space.paused) {
    await incident(tx,'reconcile','The processor and the ledger disagree.',tx.workspace)
    await changeFundingState(tx,true)
  }
  if (!differences.length && !unsettled.length) {
    // A clean statement after a recovered receipt clears only the aggregate
    // discrepancy. Individual card incidents and the funding pause stay put.
    const resolved=await tx.run(`UPDATE cases SET state='resolved',resolution='Balances reconciled'
      WHERE state='open' AND target=$1 AND topic='reconcile'
      AND reason='The processor and the ledger disagree.' RETURNING id`,[tx.workspace])
    for(const c of resolved) await audit(tx,'reconcile.resolved',c.id)
  }
  return { id:tx.workspace,differences,pending:unsettled.length }
}
