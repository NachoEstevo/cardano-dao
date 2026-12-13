import test from 'node:test'
import assert from 'node:assert/strict'
import { lab } from './harness.js'
import { act, issue, load } from './setup.js'
import { person } from '../people.js'
import { processOne } from '../worker.js'
import { provisionTestFunds } from '../simulator.js'
import { offer } from '../offers.js'
import { request } from '../requests.js'
import { overview } from '../views.js'
import { readPool, usdcx, fromUsdcx, atomic } from '../usdcx.js'
import { simulatePurchase, reconcile } from '../transactions.js'

test('K20 K23 K24 K25 K33 K34 K35 K39 K46 K51 | USDCx pays for one personal card and a net $20 load, then a purchase spends $12', async () => {
  const db=await lab()
  const user=await person(db,'Personal')
  const who={actor:user.id,workspace:user.personal}
  await db.transaction(who,tx=>provisionTestFunds(tx))
  const direct={route:'direct',pricing:'model',asset:'USDCx'}
  const open=await offer(db,who,{...direct,gross:1000})
  assert.equal(open.load,null)
  const order=await act(db,who,request,{...issue,route:'direct',offer:open.id})
  await processOne(db,who.workspace,order.operation)
  const read=()=>db.transaction(who,tx=>overview(tx))
  const initial=await read()
  assert.equal(initial.cards.length,1)
  assert.equal(initial.money.free,0)
  assert.equal(initial.money.usdcx,990000000)
  const [card]=initial.cards
  const topup=await offer(db,who,{...direct,gross:2062,card:card.id})
  assert.equal(topup.load.net,2000)
  const second=await act(db,who,request,{...load(card,2062),route:'direct',offer:topup.id})
  await processOne(db,who.workspace,second.operation)
  assert.equal((await read()).cards[0].available,2000)
  await act(db,who,simulatePurchase,{action:'purchase',merchant:'Figma',amount:1200,card:card.id})
  const final=await read()
  assert.equal(final.cards[0].available,800)
  assert.equal(final.money.free,0)
  assert.equal(final.money.usdcx,969380000)
  assert.equal(final.money.committedUsdcx,0)
  assert.equal(final.summary.fees,1062)
  assert.equal(final.summary.requestFees,1062)
  assert.equal(final.summary.spend,1200)
  assert.deepEqual((await db.transaction(who,reconcile)).differences,[])
})

test('K22 K33 K41 | Check the exact gross boundary before a price request, without creating any payment', async()=>{
  const db=await lab()
  const user=await person(db,'Budget')
  const who={actor:user.id,workspace:user.personal}
  await db.transaction(who,tx=>provisionTestFunds(tx,100000))
  const first=await act(db,who,request,issue)
  const {card}=await processOne(db,who.workspace,first.operation)
  const second=await act(db,who,request,load({id:card,version:1},30000))
  await processOne(db,who.workspace,second.operation)
  const snapshot=()=>db.transaction(who,async tx=>({
    rows:await tx.one('SELECT count(*) AS n FROM issuer_movements'),
    entries:await tx.one('SELECT count(*) AS n FROM entries'),
    requests:await tx.one('SELECT count(*) AS n FROM requests'),
    available:(await overview(tx)).members[0].remaining
  }))
  const before=await snapshot()
  assert.equal(before.available,70000)
  const price=gross=>offer(db,who,{route:'direct',pricing:'model',asset:'USDCx',card,gross})
  await price(69999)
  await price(70000)
  for (const amount of [70001,70100,90000]) await assert.rejects(price(amount),{code:'funding_limit'})
  assert.deepEqual(await snapshot(),before)
  // Raising the holder cap alone cannot override the workspace cap.
  await db.transaction(who,tx=>tx.run('UPDATE members SET cap=120000 WHERE person=$1',[who.actor]))
  await assert.rejects(price(90000),{code:'funding_limit'})
  assert.deepEqual(await snapshot(),before)
  await db.transaction(who,tx=>tx.run('UPDATE workspaces SET cap=120000 WHERE id=$1',[who.workspace]))
  await price(90000)
  assert.deepEqual(await snapshot(),{...before,available:90000})
})

test('K33 | USDCx refuses a namesake token, unsafe price impact, missing liquidity and stale second leg', async () => {
  const pool={ token_in:usdcx,token_out:'lovelace',amount_in_decimal:false,
    tokens:{[usdcx]:{decimals:6,token_id:usdcx,is_verified:true},lovelace:{decimals:6}},
    amount_in:'20000000',amount_out:'160000000',min_amount_out:'159200000',total_dex_fee:'0',
    aggregator_fee:'850000',deposits:'0',avg_price_impact:0.35 }
  const parsed=readPool(pool,20000000)
  assert.equal(parsed.aggregatorFee,'0.85')
  for(const bad of [{token_in:'USDCx'},{amount_in_decimal:true},{avg_price_impact:7},{min_amount_out:'100000'}])
    assert.throws(()=>readPool({...pool,...bad},20000000))
  assert.throws(()=>atomic('1.0000009'))
  const price={maxAda:'165',expiresAt:new Date(Date.now()+60000).toISOString()}
  await assert.rejects(fromUsdcx(price,2000,async()=>parsed),{code:'quote_moved'})
  await assert.rejects(fromUsdcx({...price,maxAda:'159',expiresAt:'2001-01-01'},2000,async()=>parsed),{code:'quote_moved'})
})
