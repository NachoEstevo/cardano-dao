import { allowed, check, found } from './errors.js'
import { cardLoad, cents, decimal, tariff } from './amounts.js'
import { atomic, fromUsdcx } from './usdcx.js'
import { preview } from './near.js'
import { eligible, memberCan } from './people.js'
import { headroom } from './ledger.js'

// Independent simulator price, explicitly chosen by the user. Never used as a
// fallback when a live 1Click preview is unavailable.
function offline(gross) {
  const now = Date.now()
  const ada = decimal(gross * 80000)
  return { mode:'simulated', source:'Local model', asset:'USDT', network:'Polygon',
    issuedAt:new Date(now).toISOString(), expiresAt:new Date(now + 600000).toISOString(),
    output:decimal(gross*10000), maxAda:ada, minAda:ada, bufferAda:'0' }
}

async function authorize(tx, route, card, gross) {
  allowed(!tx.space.paused && eligible(tx.space, tx.member))
  if (route === 'deposit') {
    allowed(memberCan(tx.member,'owner','finance') && !card)
  } else {
    check(route === 'direct' && tx.space.kind === 'personal','bad_route')
    if (card === null) {
      check(!await tx.one("SELECT 1 FROM cards WHERE state<>'retired'"),'already_issued')
      return
    }
    found(await tx.one(`SELECT id FROM cards WHERE id=$1 AND holder=$2 AND state='active'
      AND desired='active' AND NOT blocked`,[card,tx.actor]))
    const {remaining}=await headroom(tx,tx.member)
    check(gross<=remaining,'funding_limit','This would exceed the monthly funding limit.')
  }
}

export async function offer(db, who, { gross, card = null, route, pricing, asset = 'ADA' },network='emulator') {
  cents(gross,500)
  check(['ADA','USDCx'].includes(asset),'bad_asset',undefined,422)
  const issuing = route==='direct' && card===null
  if (issuing) check(gross===tariff.issue,'fee_changed')
  check(pricing === 'model' || pricing === 'near','bad_price_source',undefined,422)
  await db.transaction({...who,read:true}, tx => authorize(tx,route,card,gross))
  const price = pricing === 'near' ? await preview(gross) : offline(gross)
  const quote = asset==='USDCx' ? await fromUsdcx(price,gross) : price
  // A fresh Yaci owner starts with 350 tADA plus collateral. Leave enough
  // for the treasury minimum and all three fees before reserving user funds.
  if(network==='yaci') check(atomic(quote.maxAda)<=340_000_000,'devnet_limit',
    'This order exceeds 340 tADA on Yaci. Try a smaller amount.',422)
  return db.transaction(who, async tx => {
    await authorize(tx,route,card,gross)
    const { id } = await tx.one(`INSERT INTO offers(workspace,actor,card,route,gross,quote,expires)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[tx.workspace,tx.actor,card,route,gross,quote,quote.expiresAt])
    return { id, quote, route, gross, card, load: route === 'direct' && !issuing ? cardLoad(gross) : null }
  })
}

export async function consumeOffer(tx, id, card, route, amount) {
  const offer = await tx.one(`UPDATE offers SET consumed=true WHERE id=$1 AND actor=$2 AND
    card IS NOT DISTINCT FROM $3::uuid AND route=$4 AND gross=$5 AND NOT consumed
    AND expires>clock_timestamp() RETURNING *`,[id,tx.actor,card,route,amount])
  check(offer,'quote_expired','Request a new price for this exact amount.')
  const lovelace = atomic(offer.quote.maxAda)
  const { dex } = offer.quote
  check(Number.isSafeInteger(lovelace) && lovelace>0,'invalid_price')
  return { offer:id, lovelace, priceSource:offer.quote.source, validUntil:offer.expires.toISOString(),
    digest:offer.quote.digest ?? null, ...(dex ? { usdcx:atomic(dex.input), dexOutput:atomic(dex.floor),
      dexFee:atomic(dex.aggregatorFee)+atomic(dex.dexFee), deposit:atomic(dex.deposit) } : {}) }
}
