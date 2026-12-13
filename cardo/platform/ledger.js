import { check } from './errors.js'

export const cardBook = id => 'card/' + id
export const reserved = id => 'reserve/' + id
export const utcPeriod = (ms = Date.now()) => new Date(ms).toISOString().slice(0,7) + '-01'

// Local fixture only. The simulated payout is a separate exchange after the
// card return. The browser can supply neither a rate nor a destination.
export function testPayout(workspace,operation,cents) {
  return {ref:'test-payout:'+operation,wallet:'test:'+workspace,asset:'USDCX',units:cents*10000}
}

export function integer(value) {
  const n = Number(value)
  check(value !== null && value !== '' && Number.isSafeInteger(n),'invalid_units')
  return n
}

// One balanced movement, always in the unit named by asset. Decreasing the
// customer's position to pay a fee is a debit to the credit-normal position.
export async function move(tx, ref, from, to, units, memo, asset='USD') {
  check(Number.isSafeInteger(units) && units > 0 && from !== to,'invalid_movement')
  await tx.run(`INSERT INTO entries(workspace,ref,asset,debit,credit,units,memo)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`,[tx.workspace,ref,asset,to,from,units,memo])
}

export async function balances(tx, asset='USD') {
  const entries = await tx.run(`SELECT account,sum(value) AS balance FROM (
    SELECT debit AS account, units AS value FROM entries WHERE asset=$1
    UNION ALL SELECT credit AS account, -units AS value FROM entries WHERE asset=$1
  ) legs GROUP BY account`,[asset])
  return Object.fromEntries(entries.map(row => [row.account,integer(row.balance)]))
}

export async function available(tx, card) {
  const held = await tx.one(`SELECT coalesce(sum(amount),0) AS units FROM purchases
    WHERE card=$1 AND state='pending' AND kind='purchase'`,[card])
  const book = (await balances(tx))[cardBook(card)] ?? 0
  return { book, pending:integer(held.units), available:book-integer(held.units) }
}

export async function headroom(tx, member, period = utcPeriod()) {
  const result = await tx.one(`SELECT
    coalesce(sum(amount) FILTER (WHERE r.holder=$1),0) AS personal,
    coalesce(sum(amount),0) AS total
    FROM requests r JOIN operations o ON o.workspace=r.workspace AND o.request=r.id
    WHERE r.kind='load' AND r.period=$2 AND o.state IN ('queued','sent','review','done')`,
    [member.person,period])
  const used = integer(result.personal)
  const companyUsed = integer(result.total)
  return { used, companyUsed, remaining:Math.max(0,Math.min(member.cap-used,tx.space.cap-companyUsed)) }
}

export async function reserve(tx, op, request) {
  const {kind,amount,card,route,terms} = request
  if (route !== 'balance') {
    const treasury = (await balances(tx,'LOVELACE')).treasury ?? 0
    const required = terms.usdcx ? terms.dexFee+terms.deposit : terms.lovelace
    check(treasury >= required, 'treasury_low', 'Not enough test ADA available.')
    if (terms.usdcx) {
      check(((await balances(tx,'USDCX')).treasury ?? 0)>=terms.usdcx,'stablecoin_low','Not enough test USDCx.')
      await move(tx,op+'/usdcx','treasury',reserved(op),terms.usdcx,'USDCx reserve','USDCX')
    }
    if (required) await move(tx,op+'/reserve','treasury',reserved(op),required,'Treasury reserve','LOVELACE')
  } else if (['issue','load','withdraw'].includes(kind)) {
    check(((await balances(tx)).free ?? 0) >= amount,'funds_low','Fund this workspace first.')
    await move(tx,op+'/reserve','free',reserved(op),amount,kind+' reserve')
  } else if (kind === 'return') {
    check((await available(tx,card)).available >= amount, 'card_low','Insufficient available card funds.')
    await move(tx,op+'/reserve',cardBook(card),reserved(op),amount,'Return reserve')
  }
}

export async function releaseReservation(tx, op, request) {
  if (request.route !== 'balance') {
    const { usdcx,dexFee,deposit,lovelace }=request.terms
    if (usdcx) await move(tx,op+'/release-usdcx',reserved(op),'treasury',usdcx,'Unused reserve','USDCX')
    const required = usdcx ? dexFee+deposit : lovelace
    if (required) await move(tx,op+'/release',reserved(op),'treasury',required,'Unused reserve','LOVELACE')
  } else if (['issue','load','withdraw','return'].includes(request.kind)) {
    const to = request.kind === 'return' ? cardBook(request.card) : 'free'
    await move(tx,op+'/release',reserved(op),to,request.amount,'Unused reserve')
  }
}

export async function recordLoad(tx, op, request) {
  const source = request.route === 'direct' ? 'position' : reserved(op.id)
  await move(tx,op.id+'/net',source,cardBook(op.card),request.amount-request.fee,'Load')
  if (request.route === 'balance') await move(tx,op.id+'/fee',source,'position',request.fee,'Load fee')
  // On direct payment the processor takes the fee before USD enters the
  // workspace. The gross receipt and fee are visible on the conversion leg.
}

export async function statement(tx) {
  const funds = await balances(tx)
  const ada = await balances(tx,'LOVELACE')
  const stable = await balances(tx,'USDCX')
  const pending = await tx.one(`SELECT coalesce(sum(amount),0) AS total FROM purchases
    WHERE state='pending' AND kind='purchase'`)
  const sum = (positions, prefix) => Object.entries(positions).reduce(
    (total,[name,amount]) => name.startsWith(prefix) ? total + amount : total, 0)
  return {
    free:funds.free ?? 0, restricted:funds.restricted ?? 0,
    cards:sum(funds,'card/'), reserved:sum(funds,'reserve/'),
    position:0 - (funds.position ?? 0), holds:integer(pending.total),
    treasury:ada.treasury ?? 0, committedAda:sum(ada,'reserve/'), transitAda:sum(ada,'transit/'),
    usdcx:stable.treasury ?? 0, committedUsdcx:sum(stable,'reserve/')
  }
}
