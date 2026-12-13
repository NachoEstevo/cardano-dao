import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { test } from 'node:test'
import { server } from '../http.js'

const host='cards.example.org:8443'
const hostedOrigin='https://'+host

test('a hosted trial requires a single canonical HTTPS origin and the emulator', () => {
  for (const bad of ['', 'null', 'http://'+host, 'https://localhost', 'https://127.0.0.1',
    'https://*.example.org', 'https://a@'+host, hostedOrigin+'/', hostedOrigin+'?query', hostedOrigin+'#fragment']) {
    assert.throws(()=>server(null,{hostedOrigin:bad}))
  }
  assert.throws(()=>server(null,{hostedOrigin,network:'yaci'}))
})

async function start(t) {
  const app=server(null,{hostedOrigin})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(()=>app.close())
  function get(path, headers={}, method='GET') {
    return new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port:app.address().port,path,method,headers:{host,...headers}},res=>{
        let body=''
        res.setEncoding('utf8').on('data',chunk=>body+=chunk)
        res.once('end',()=>resolve({status:res.statusCode,body,headers:res.headers}))
      })
      req.once('error',reject)
      req.end()
    })
  }
  return get
}

test('a fresh Preprod read recovers without replaying the price request or contacting the issuer',async t=>{
  const get=await start(t)
  const client={'x-kado-client':'personal'}
  const tip={block_time:1797169052,block_height:5524500,abs_slot:141485852}
  t.mock.method(Date,'now',()=>tip.block_time*1000+30000)
  let checks=0
  const calls=[]
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push([url,options.method??'GET',options.body && JSON.parse(options.body).dry])
    if (url!=='https://preprod.koios.rest/api/v1/tip') return new Response(null,{status:503})
    checks++
    if (checks===1) return Response.json([{...tip,block_time:tip.block_time-300,abs_slot:tip.abs_slot-300}])
    if (checks===2) return new Response(null,{status:503})
    return Response.json([tip])
  })
  const quote=JSON.parse((await get('/preview/session?amount=10',client)).body)
  assert.equal(quote.quote,null)
  assert.equal(quote.error,'price_unavailable')
  const read=async()=>JSON.parse((await get('/preview/preprod',client)).body)
  assert.equal((await read()).code,'stale_chain')
  assert.equal((await read()).code,'chain_unavailable')
  assert.equal((await get('/preview/example',client)).status,200)
  assert.deepEqual(await read(),{block:tip.block_height,time:tip.block_time,slot:tip.abs_slot})
  assert.deepEqual(calls,[
    ['https://1click.chaindefuser.com/v0/quote','POST',true],
    ...Array(3).fill(['https://preprod.koios.rest/api/v1/tip','GET',undefined])
  ])
})

test('only the configured host serves the landing and the app, with same-origin writes', async t => {
  const get=await start(t)
  const site=await get('/')
  assert.equal(site.status,200)
  assert.match(site.body,/data-open-app/)
  assert.doesNotMatch(site.body,/\sstyle="/)
  assert.match(site.headers['content-security-policy'],/frame-ancestors 'none'/)
  assert.doesNotMatch(site.headers['content-security-policy'],/unsafe-inline/)
  for (const [,asset] of site.body.matchAll(/(?:src|href)="\.\/([^"]+)"/g)) {
    const {status,body}=await get('/'+asset)
    assert.equal(status,200,asset)
    if (asset.startsWith('assets/') && asset.endsWith('.js')) {
      assert.match(body,/\/app/)
      assert.doesNotMatch(body,/localhost|127\.0\.0\.1/)
    }
  }
  assert.match((await get('/app')).body,/src="\/app.js"/)
  assert.equal((await get('/app.js')).status,200)
  assert.equal((await get('/routes.js')).status,200)
  assert.equal((await get('/app/')).headers.location,'/app')
  assert.equal((await get('/preview')).headers.location,'/preview/')
  const preview=await get('/preview/')
  assert.equal(preview.status,200)
  assert.match(preview.body,/id="personal-estimate"/)
  assert.doesNotMatch(preview.body,/localhost|127\.0\.0\.1/)
  assert.equal((await get('/personal.css')).status,200)
  assert.equal((await get('/preview.js')).status,200)
  const capabilities=JSON.parse((await get('/preview/health')).body)
  assert.deepEqual(capabilities,{mode:'preview',preprod:true,home:'/',wallet:false})
  const client={'x-kado-client':'personal'}
  assert.equal((await get('/preview/example')).status,403)
  assert.equal((await get('/preview/example?order=other',client)).status,400)
  const statement=JSON.parse((await get('/preview/example',client)).body)
  assert.equal(statement.source,'fixture')
  assert.equal(statement.historyMatched,true)
  assert.equal((await get('/preview/session?amount=20&amount=21',client)).status,400)
  assert.equal((await get('/preview/session?recipient=other',client)).status,400)
  assert.equal((await get('/preview/example',{...client,'sec-fetch-site':'cross-site'})).status,403)
  for (const name of ['session','preprod','example']) {
    assert.equal((await get('/preview/'+name,{...client,origin:hostedOrigin},'POST')).status,403)
  }
  assert.equal((await get('/',{host:'wrong.example.org','x-forwarded-host':host})).status,403)
  assert.equal((await get('/.env')).status,403)
  assert.equal((await get('/health')).status,503,'without a database the service is unavailable')
  for (const origin of [undefined, 'http://'+host, 'https://other.example.org']) {
    const headers={'x-kado-client':'cards','content-type':'application/json'}
    if(origin) headers.origin=origin
    assert.equal((await get('/v1/trial',headers,'POST')).status,403)
  }
})
