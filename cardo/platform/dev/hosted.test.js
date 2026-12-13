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

test('only the configured host serves the landing and the app, with same-origin writes', async t => {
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
  assert.equal((await get('/',{host:'wrong.example.org','x-forwarded-host':host})).status,403)
  assert.equal((await get('/.env')).status,403)
  assert.equal((await get('/health')).status,503,'without a database the service is unavailable')
  for (const origin of [undefined, 'http://'+host, 'https://other.example.org']) {
    const headers={'x-kado-client':'cards','content-type':'application/json'}
    if(origin) headers.origin=origin
    assert.equal((await get('/v1/trial',headers,'POST')).status,403)
  }
})
