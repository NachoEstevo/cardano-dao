import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { lab } from './harness.js'
import { server } from '../http.js'
import { processQueue } from '../worker.js'
import { issue,load } from './setup.js'

async function start(t,db,options) {
  const app=server(db,options)
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(()=>new Promise(resolve=>app.close(resolve)))
  const origin='http://localhost:'+app.address().port
  let cookie='',actor='',workspace=''
  async function send(path,body,status=200,extra={},key=randomUUID()) {
    const url=path.startsWith('/')?path:'/v1/workspaces/'+workspace+'/'+path
    const response=await fetch(origin+url,{method:body?'POST':'GET',headers:{cookie,origin,'X-Kado-Client':'cards',
      'X-Kado-Actor':actor,'Content-Type':'application/json','Idempotency-Key':key,...extra},
    body:body?JSON.stringify(body):undefined,redirect:'error'})
    assert.equal(response.headers.get('cache-control'),'no-store')
    assert.match(response.headers.get('content-security-policy'),/frame-ancestors 'none'/)
    const header=response.headers.get('set-cookie')
    if(header) {
      assert.match(header,/__Host-kado_session=.*HttpOnly; Secure; SameSite=Strict/)
      cookie=header.split(';')[0]
    }
    const result=await response.json()
    assert.equal(response.status,status,`${path} returned ${response.status} / ${result.code ?? 'ok'}`)
    return result
  }
  async function enter() {
    const me=await send('/v1/me')
    actor=me.profile.id
    workspace=me.spaces.find(s=>s.kind==='personal').id
    return me
  }
  return {send,enter,origin,scope:()=>({cookie,actor,workspace})}
}

test('K13 K30 K34 K36 K38 K51 | Enforce the Yaci funding ceiling before reservation and scope proof lookup to the owner',async t=>{
  const db=await lab()
  assert.throws(()=>server(db,{network:'mainnet'}),/Invalid test network/)
  const {send,enter}=await start(t,db,{network:'yaci'})
  assert.equal((await send('/health')).network,'yaci')
  await send('/v1/trial',{},201)
  await enter()
  const quote={route:'deposit',asset:'USDCx',pricing:'model',gross:4250}
  const open=await send('funding/quotes',quote)
  assert.equal(open.quote.maxAda,'340')
  const before=await send('overview')
  const rejected=await send('funding/quotes',{...quote,gross:4251,network:'emulator'},422)
  assert.equal(rejected.code,'devnet_limit')
  assert.deepEqual((await send('overview')).money,before.money)
  const pending=await send('requests',{kind:'fund',amount:4250,fee:0,purpose:'Test',offer:open.id},202)
  const path='funding/verify?id='+pending.id
  assert.equal((await send(path,undefined,409)).code,'not_indexed')
  await processQueue(db)
  assert.equal((await send(path,undefined,409)).code,'not_indexed')
  await send('/v1/trial',{},201)
  await enter()
  await send(path,undefined,404)
})

test('K13 K24 K38 K51 | A personal ADA deposit pays for one card and the first net load without charging ADA twice',async t=>{
  const db=await lab()
  const {send,enter}=await start(t,db)
  await send('/v1/trial',{},201)
  await enter()
  const before=await send('overview')
  const offer=await send('funding/quotes',{route:'deposit',asset:'ADA',pricing:'model',gross:2036})
  const instruction={kind:'fund',amount:2036,fee:0,purpose:'Deposit',offer:offer.id}
  const key=randomUUID()
  await send('requests',instruction,202,{},key)
  assert.equal((await send('overview')).money.free,0)
  await processQueue(db)
  await send('requests',instruction,200,{},key)
  const deposited=await send('overview')
  assert.equal(deposited.money.free,2036)
  assert.ok(deposited.money.treasury<before.money.treasury)
  assert.equal(deposited.cards.length,0)
  await send('requests',issue,202)
  await processQueue(db)
  const issued=await send('overview')
  assert.equal(issued.money.free,1036)
  await send('requests',load(issued.cards[0],1036),202)
  await processQueue(db)
  await enter()
  const loaded=await send('overview')
  assert.equal(loaded.money.free,0)
  assert.equal(loaded.money.treasury,deposited.money.treasury)
  assert.equal(loaded.cards[0].available,1000)
  assert.equal(loaded.requests.length,3)
})

test('K09 K10 K11 K13 K21 K24 K38 K39 K46 K51 | HTTP session, one masked display, one net load and one spend after reload',async t=>{
  const db=await lab()
  const {send,enter,scope,origin}=await start(t,db)
  assert.deepEqual(await send('/health'),{mode:'trial',funds:'simulated',network:'emulator'})
  for(const asset of ['/','/app.js','/dialogs.js','/style.css','/cardo.css','/home.css','/cardo-card.js',
      '/ascent.js','/media/valle.webp','/media/valle-tablet.webp','/media/valle-portrait.webp',
      '/brand/butterfly-fill.svg','/fonts/newsreader-display.woff2','/fonts/chivo-latin.woff2',
      '/symbol.svg','/passkeys.js','/balance-decoder.js','/manrope.woff2']) {
    const response=await fetch(origin+asset)
    assert.equal(response.status,200,asset)
    if(asset.endsWith('.svg')) assert.equal(response.headers.get('content-type'),'image/svg+xml')
    if(asset.endsWith('.webp')) assert.equal(response.headers.get('content-type'),'image/webp')
    await response.arrayBuffer()
  }
  await send('/v1/me',undefined,401)
  await send('/v1/trial',{},403,{origin:'https://other.invalid'})
  await send('/v1/trial',{},403,{'X-Kado-Client':'other'})
  await send('/.env.local',undefined,401)
  for(const name of ['/fonts/panchang-700.woff2','/metal.webp','/titanium.webp','/hero.webp']) {
    await send(name,undefined,401)
  }
  await send('/v1/trial',{},201)
  const me=await enter()
  const old=scope()
  const pristine=await send('overview')
  assert.equal(pristine.cards.length,0)
  assert.doesNotMatch(JSON.stringify(pristine),/card_test_|securityCode|cvv|payment_id/)
  const direct={route:'direct',asset:'USDCx',pricing:'model'}
  const open=await send('funding/quotes',{...direct,gross:1000})
  const instruction={...issue,route:'direct',offer:open.id}
  const commit=randomUUID()
  const result=await send('requests',instruction,202,{},commit)
  await send('funding/verify?id='+result.id,undefined,404)
  const replay=await send('requests',instruction,200,{},commit)
  assert.equal(result.operation,replay.operation)
  assert.equal(replay.replay,true)
  assert.equal((await send('overview')).cards.length,0)
  await processQueue(db)
  const [card]=(await send('overview')).cards
  assert.equal(card.available,0)
  const display=()=>send('cards/display',{card:card.id})
  const grant=await display()
  const proof={ticket:grant.ticket,card:card.id}
  assert.deepEqual(await send('cards/display',proof),{mode:'fictional',tail:card.tail})
  assert.match(card.tail,/^\d{4}$/)
  await send('cards/display',proof,403)
  const job=await send('funding/quotes',{...direct,gross:2062,card:card.id})
  assert.equal(job.load.net,2000)
  await send('requests',{...load(card,2062),route:'direct',offer:job.id},202)
  assert.equal((await send('overview')).cards[0].available,0)
  await processQueue(db)
  assert.equal((await send('overview')).cards[0].available,2000)
  const spend={action:'purchase',amount:899,merchant:'Spotify',card:card.id}
  const payment=randomUUID()
  await send('trial/purchases',spend,201,{},payment)
  await send('trial/purchases',spend,200,{},payment)
  await send('trial/purchases',{...spend,amount:900},409,{},payment)
  await enter()
  const after=await send('overview')
  assert.equal(after.cards[0].available,1101)
  assert.equal(after.activity.rows.length,1)
  assert.equal(after.requests.length,2)
  assert.equal(after.activity.rows[0].merchant,'Spotify')
  const check={id:after.activity.rows[0].id,amount:2000}
  assert.equal((await send('payments/check',check)).topUp,899)
  assert.equal((await send('overview')).cards[0].available,1101)
  const ticket=(await display()).ticket
  await send('/v1/trial/switch',{person:me.testers.find(q=>q.name==='Alex Morgan').id})
  await send('overview',undefined,403)
  await send('/v1/me',undefined,401,{cookie:old.cookie})
  await enter()
  await send('/v1/workspaces/'+old.workspace+'/overview',undefined,404)
  await send('payments/check',check,404)
  await send('cards/display',{card:card.id,ticket},404)
  await send('/v1/trial/switch',{person:old.actor})
  await enter()
  await send('cards/display',{card:card.id,ticket},403)
  const last=(await display()).ticket
  await send('cards/freeze',{card:card.id},202)
  await send('cards/display',{card:card.id,ticket:last},404)
  await send('trial/purchases',spend,409)
  await send('/v1/logout',{})
  await send('/v1/me',undefined,401)
})
