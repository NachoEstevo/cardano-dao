import { memberCan } from './people.js'
import { allowed, check, found, Problem } from './errors.js'
import { balances, cardBook, headroom, integer, statement, utcPeriod } from './ledger.js'
import { tariff } from './amounts.js'
import { budgetStatus } from './budget.js'
import { matchesRelease } from '../cardano/treasury/proof.js'

function visibility(tx) {
  const finance=memberCan(tx.member,'owner','finance')
  const manage=memberCan(tx.member,'owner','admin')
  const reports=finance || memberCan(tx.member,'auditor')
  return { finance, manage, reports, holder:memberCan(tx.member,'employee'), approver:memberCan(tx.member,'approver') }
}

// Load a receipt with the same visibility as the workspace request list.
// The HTTP client supplies a request ID only, never a chain hash or URL.
async function fundingReceipt(tx,id) {
  const rights=visibility(tx)
  const r=found(await tx.one(`SELECT r.reviewer,r.amount,r.terms,f.intent_hash,f.expires,
    f.amount AS units,f.release_id AS ref,f.treasury_proof AS proof FROM requests r
    JOIN operations o ON o.workspace=r.workspace AND o.request=r.id
    JOIN funding f ON f.workspace=o.workspace AND f.operation=o.id
    WHERE r.id=$1 AND ($2 OR $3 IN (r.holder,r.actor,r.reviewer))`,
  [id,rights.manage || rights.finance,tx.actor]))
  const target={intent:r.intent_hash,units:Number(r.units),expiry:r.expires.getTime()}
  const {proof,ref,terms:{lovelace}}=r
  check(proof?.network==='yaci','not_indexed','This payment has no Yaci receipt.')
  check(matchesRelease(target,r,{proof,ref,lovelace}),'invalid_receipt','The receipt does not match this order.')
  return {proof,lovelace,deadline:target.expiry}
}

export async function verifyFunding(db,who,id) {
  // Release the read transaction before contacting the local indexer.
  const {proof,lovelace,deadline}=await db.transaction({...who,read:true},tx=>fundingReceipt(tx,id))
  const {inspectYaci}=await import('../cardano/treasury/yaci-proof.js')
  try {
    return await inspectYaci(proof,lovelace,deadline)
  } catch (err) {
    if(err.code==='ERR_ASSERTION') throw new Problem(409,'mismatch','The Yaci records do not match this payment.')
    throw new Problem(503,'unavailable','Cannot verify this payment with Yaci right now.')
  }
}

function period(input) {
  const month = input || utcPeriod().slice(0,7)
  check(typeof month==='string' && /^20\d\d-(0[1-9]|1[0-2])$/.test(month),'invalid_month',undefined,422)
  return month+'-01'
}

async function activity(tx, filter, limit=100) {
  const { reports,holder } = visibility(tx)
  if (!(reports || holder)) return []
  const values=[reports,tx.actor,period(filter.month)]
  const rules=[
    '($1 OR c.holder=$2)',
    "coalesce(p.posted,p.happened) >= $3::date AT TIME ZONE 'UTC'",
    "coalesce(p.posted,p.happened) < ($3::date+interval '1 month') AT TIME ZONE 'UTC'"
  ]
  const match = (sql, value) => {
    values.push(value)
    rules.push(sql.replace('?', '$'+values.length))
  }
  if (filter.person) match('c.holder=?',filter.person)
  if (filter.state) match('p.state=?',filter.state)
  if (filter.kind) match('p.kind=?',filter.kind)
  if (filter.merchant) match('strpos(lower(p.merchant),lower(?))>0',filter.merchant)
  if (filter.category) match("coalesce(p.category,'Unknown')=?",filter.category)
  if (filter.receipt && filter.receipt!=='missing') match('e.status=?',filter.receipt)
  if (filter.missing==='yes' || filter.receipt==='missing') rules.push("e.status IS NULL AND p.state='settled' AND p.kind='purchase'")
  if (filter.before) match('(p.happened,p.id)<(SELECT happened,id FROM purchases WHERE id=?)', filter.before)
  values.push(limit)
  return tx.run(`SELECT p.id,p.card,p.parent,p.kind,p.merchant,p.category,p.amount,p.state,
    p.happened,p.posted,c.tail,c.holder,u.name,e.status AS receipt,
    coalesce((SELECT sum(amount)::int FROM purchases WHERE parent=p.id AND state='settled'),0) AS refunded
    FROM purchases p JOIN cards c ON p.card=c.id AND p.workspace=c.workspace JOIN people u ON u.id=c.holder
    LEFT JOIN evidence e ON e.purchase=p.id AND e.workspace=p.workspace
    WHERE ${rules.join(' AND ')} ORDER BY p.happened DESC,p.id DESC LIMIT $${values.length}`,values)
}

export async function transactions(tx, filter) {
  const rows = await activity(tx,filter,51)
  return { rows:rows.slice(0,50), before:rows.length>50 ? rows[49].id : null }
}

async function totals(tx, month) {
  const { reports }=visibility(tx)
  const rows = await tx.run(`SELECT p.kind,p.state,c.holder,count(*)::int AS count,
      count(*) FILTER(WHERE e.purchase IS NULL AND p.kind='purchase' AND p.state='settled')::int AS missing,
      sum(p.amount)::bigint AS amount
    FROM purchases p JOIN cards c ON p.card=c.id AND p.workspace=c.workspace
    LEFT JOIN evidence e ON e.workspace=p.workspace AND e.purchase=p.id
    WHERE ($1 OR c.holder=$2) AND coalesce(p.posted,p.happened) >= $3::date AT TIME ZONE 'UTC'
      AND coalesce(p.posted,p.happened) < ($3::date+interval '1 month') AT TIME ZONE 'UTC'
    GROUP BY c.holder,p.kind,p.state`,[reports,tx.actor,period(month)])
  const fees = await tx.one(`SELECT coalesce(sum(r.fee),0) AS total FROM requests r JOIN operations o
    ON o.workspace=r.workspace AND o.request=r.id WHERE ($1 OR r.holder=$2) AND o.state='done'
    AND o.updated >= $3::date AT TIME ZONE 'UTC' AND o.updated < ($3::date+interval '1 month') AT TIME ZONE 'UTC'`,
    [reports,tx.actor,period(month)])
  const perPerson = {}
  const requestFees=integer(fees.total)
  const result = { spend:0, refunds:0, pending:0, requestFees, fees:requestFees, missing:0, count:0 }
  for (const row of rows) {
    const amount = integer(row.amount)
    if (row.state==='settled') {
      if (row.kind==='refund') result.refunds+=amount
      if (row.kind==='fee') result.fees+=amount
      if (row.kind==='purchase') {
        result.spend+=amount
        result.count+=row.count
        result.missing+=row.missing
        perPerson[row.holder] = { spent:amount,missing:row.missing }
      }
    } else if (row.state==='pending' && row.kind==='purchase') result.pending+=amount
  }
  return {summary:result,perPerson}
}

export async function overview(tx,month) {
  const rights=visibility(tx)
  const all = rights.manage || rights.finance
  const { space,actor } = tx
  const { summary,perPerson } = await totals(tx,month)
  const participants=await tx.run(`SELECT m.person,m.roles,m.status,m.cap,m.version,p.name
    FROM members m JOIN people p ON p.id=m.person WHERE ($1 OR m.person=$2) ORDER BY p.name`,[all,actor])
  const book = await balances(tx)
  const cards=await tx.run(`SELECT c.id,c.tail,c.holder,c.version,c.state,c.desired,c.blocked,c.created,p.name,
    coalesce((SELECT sum(amount) FROM purchases WHERE card=c.id AND state='pending' AND kind='purchase'),0) AS held
    FROM cards c JOIN people p ON p.id=c.holder WHERE ($1 OR c.holder=$2) AND c.state<>'retired'
    ORDER BY c.created DESC`,[all,actor])
  for (const card of cards) {
    card.held=integer(card.held)
    card.balance=book[cardBook(card.id)] ?? 0
    card.available=card.balance-card.held
  }
  const members=[]
  for (const m of participants) {
    const room=await headroom(tx,m)
    members.push({ ...m,...perPerson[m.person],remaining:room.remaining,used:room.used })
  }
  const requests=await tx.run(`SELECT r.id,r.actor,r.holder,r.card,r.kind,r.route,r.amount,r.fee,r.purpose,
    r.reviewer,r.expires,r.created,r.decided,r.terms->>'lovelace' AS lovelace,r.terms->>'priceSource' AS source,
    CASE WHEN r.state='pending' AND (r.expires<=now() OR r.period<>$3) THEN 'expired' ELSE r.state END AS state,
    a.name AS requester,h.name AS beneficiary,v.name AS approver,o.id AS operation,o.state AS outcome,o.stage,
    f.release_id AS release,f.dex_id AS dex,f.swap_id AS swap,f.transfer_id AS transfer,f.credit_id AS credit,
    r.terms->>'usdcx' AS usdcx,c.tail,f.treasury_proof AS proof,
    CASE WHEN o.state='done' AND o.kind='withdraw' THEN i.snapshot #>> '{payout,ref}' END AS payout,
    CASE WHEN b.hash IS NOT NULL THEN jsonb_build_object('input',b.previous||'#0','output',b.hash||'#1',
      'intent',b.intent,'block',b.height,'signatures',2,'revision',b.revision) END AS allocation
    FROM requests r JOIN people a ON a.id=r.actor JOIN people h ON h.id=r.holder LEFT JOIN people v ON v.id=r.reviewer
    LEFT JOIN operations o ON o.workspace=r.workspace AND o.request=r.id
    LEFT JOIN funding f ON f.workspace=o.workspace AND f.operation=o.id
    LEFT JOIN budget_steps b ON b.workspace=o.workspace AND b.operation=o.id
    LEFT JOIN issuer_movements i ON i.workspace=o.workspace AND i.ref=o.ref AND o.kind='withdraw'
    LEFT JOIN cards c ON c.workspace=r.workspace AND c.id=r.card
    WHERE $1 OR $2 IN (r.holder,r.actor,r.reviewer)
    ORDER BY (r.state='pending' AND r.expires>now()) DESC,r.created DESC LIMIT 100`,[all,actor,utcPeriod()])
  const cases=await tx.run(`SELECT id,topic,state,reason,target,created,due,resolution FROM cases
    WHERE author=$1 OR $2 ORDER BY created DESC LIMIT 50`,[actor,rights.finance])
  const notices=await tx.run(`SELECT id,message,seen,created FROM notices WHERE person=$1
    ORDER BY created DESC LIMIT 30`,[actor])
  const activityLog=rights.reports ? await tx.run(`SELECT a.action,a.created,a.object_id,p.name
    FROM audit a LEFT JOIN people p ON p.id=a.actor ORDER BY a.id DESC LIMIT 100`) : []
  const invitations=rights.manage ? await tx.run(`SELECT i.id,p.name,i.roles,i.expires FROM invites i JOIN people p
    ON p.id=i.recipient WHERE i.state='open' AND expires>now() ORDER BY i.expires`) : []
  const money = rights.reports || rights.manage ? await statement(tx) : null
  const budget=rights.reports && space.kind==='company' && space.status==='eligible' ? await budgetStatus(tx):null
  return { budget,space:{id:space.id,kind:space.kind,name:space.name,status:space.status,paused:space.paused,
    version:space.version,cap:money ? space.cap : undefined}, rights,actor,tariff,members,cards,requests,
    cases,notices,activityLog,invitations,money,summary,month:period(month).slice(0,7),
    activity:await transactions(tx,{month}), asOf:new Date().toISOString() }
}

export function csvCell(value) {
  let text=String(value ?? '').replace(/[\t\n\r]/g,' ')
  if (/^[\s\uFEFF]*[=+\-@]/u.test(text)) text="'"+text
  return '"'+text.replaceAll('"','""')+'"'
}

export async function exportCsv(tx, filter) {
  allowed(visibility(tx).finance)
  const rows = await activity(tx,{...filter,before:null},10001)
  check(rows.length<=10000,'narrow_filter','Choose a smaller period.')
  const table = [['Date UTC','Employee','Last four','Merchant','Category','Type','Status',
    'Gross USD','Refund USD','Receipt','Reference']]
  for (const p of rows) table.push([(p.posted ?? p.happened).toISOString(),p.name,p.tail,p.merchant,
    p.category ?? 'Unknown',p.kind,p.state,p.kind==='refund' ? '' : (p.amount/100).toFixed(2),
    p.kind==='refund' ? (p.amount/100).toFixed(2) : '',p.receipt ?? '',p.id])
  return table.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n'
}
