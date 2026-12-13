import { monthLedger } from '../cardano/treasury/month.js'
import { audit, fingerprint } from './db.js'
import { cents } from './amounts.js'
import { allowed, check } from './errors.js'
import { headroom, statement, utcPeriod } from './ledger.js'

const latest=tx=>tx.one(`SELECT cap,used,revision,paused,hash,unit,height FROM budget_steps
  WHERE period=$1 ORDER BY revision DESC LIMIT 1`,[utcPeriod()])

async function load(tx,period) {
  check(tx.space.kind==='company' && period===utcPeriod(),'wrong_budget')
  const rows=await tx.run('SELECT * FROM budget_steps WHERE period=$1 ORDER BY revision',[period])
  return monthLedger(tx.workspace,period,tx.space.cap,rows)
}

async function save(tx,period,record,operation=null,intent=null) {
  await tx.run(`INSERT INTO budget_steps(workspace,period,revision,operation,action,cap,used,
    paused,unit,hash,previous,signed_tx,height,intent) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [tx.workspace,period,record.revision,operation,record.action,tx.space.cap,record.used,record.paused,
      record.unit,record.hash,record.previous,record.cbor,record.block,intent])
  await audit(tx,'budget.'+record.action,operation??tx.workspace)
}

export async function openBudget(tx) {
  check(tx.space.kind==='company','company_only')
  if(await latest(tx)) return
  const period=utcPeriod()
  const {companyUsed}=await headroom(tx,{person:tx.space.owner},period)
  check(companyUsed===0,'missing_history','Review existing allocations before opening a new budget.')
  const vault=await load(tx,period)
  await save(tx,period,await vault.open())
}

export async function toggleBudget(tx,paused) {
  if(tx.space.kind!=='company' || tx.space.status!=='eligible') return
  const period=utcPeriod()
  await openBudget(tx)
  if((await latest(tx)).paused!==paused) {
    const vault=await load(tx,period)
    await save(tx,period,await vault.toggle())
  }
}

export async function allocate(tx,op,r) {
  const period=r.month
  check(tx.space.kind==='company' && !tx.space.paused && tx.space.status==='eligible' &&
    r.kind==='load' && r.route==='balance' && op.card===r.card && r.holder===op.holder &&
    r.state==='approved' && r.reviewer && ![r.actor,r.holder].includes(r.reviewer),'unapproved_allocation')
  const current=await latest(tx)
  check(current && !current.paused,'no_budget','Open the monthly budget before adding funds.')
  const vault=await load(tx,period)
  const intent=fingerprint(['kado-card-allocation-v1',tx.workspace,period,current.hash,op.id,r.id,
    r.actor,r.reviewer,r.holder,r.card,r.amount,r.fee,r.terms])
  const next=await vault.release(r.amount,intent)
  check(next.used===current.used+r.amount && next.previous===current.hash,'budget_mismatch')
  await save(tx,period,next,op.id,intent)
  return next.hash+'#1'
}

export async function budgetStatus(tx) {
  const current=await latest(tx)
  if(!current) return null
  const {companyUsed}=await headroom(tx,tx.member)
  check(current.cap===tx.space.cap && current.used<=companyUsed && current.paused===tx.space.paused,
    'budget_mismatch','The allocation records need review.')
  return {limit:current.cap,used:current.used,committed:companyUsed-current.used,
    remaining:Math.max(0,current.cap-companyUsed),revision:current.revision,paused:current.paused,
    input:current.hash+'#0',unit:current.unit,block:current.height,period:utcPeriod()}
}

export async function evaluateBudget(tx,amount) {
  allowed(tx.space.kind==='company' && tx.space.status==='eligible' &&
    tx.member.roles.some(role=>['owner','finance'].includes(role)))
  cents(amount,500)
  const state=await budgetStatus(tx)
  check(state,'no_budget','Open this month’s budget to check amounts.')
  check(amount<=state.limit*4,'preview_range','Try an amount closer to the monthly limit.')
  const vault=await load(tx,state.period)
  const accepted=await vault.preview(amount,fingerprint(['preview',state.input,amount]))
  const {free}=await statement(tx)
  const excess=Math.max(0,amount-state.remaining)
  const reason=!accepted ? (state.paused?'paused':'allowance') : excess?'reserved':amount>free?'balance':null
  return {...state,amount,signatures:0,accepted:!reason,validatorAccepted:accepted,reason,excess,free}
}
