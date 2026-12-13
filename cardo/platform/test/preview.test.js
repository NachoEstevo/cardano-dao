import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { Problem } from '../errors.js'
import { personalServer } from '../personal/http.js'
import { estimate } from '../personal/preview.js'

test('K33 K51 | Preview computes fees in cents and withholds unavailable or untrusted ADA prices', async () => {
  for (const code of ['untrusted_quote','price_unavailable']) {
    const flow=estimate(async () => { throw new Problem(503,code) })
    const result=await flow.view('20.00')
    assert.equal(result.error,code)
    assert.equal(result.quote,null)
    assert.deepEqual(result.terms,{issue:1000,gross:2062,deposit:3062,net:2000})
  }
  const flow=estimate(async () => ({mode:'execution'}))
  assert.equal((await flow.view(null)).quote,null)
  await assert.rejects(flow.view('1e2'),{code:'bad_amount'})
})

test('K09 K33 K51 | Local price preview accepts only the target amount and never submits a payment',async t=>{
  const requests=[]
  const app=personalServer(estimate(async amount=>{
    requests.push(amount)
    return {mode:'preview',source:'test',maxAda:'50'}
  }), 'preview')
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(()=>app.close())
  const url='http://localhost:'+app.address().port
  const headers={'X-Kado-Client':'personal'}
  const get=path=>fetch(url+path,{headers})
  const result=await get('/session?amount=20')
  assert.equal(result.status,200)
  assert.equal((await result.json()).quote.maxAda,'50')
  assert.equal((await fetch(url+'/session')).status,403)
  assert.equal((await get('/session?amount=20&amount=21')).status,400)
  assert.equal((await get('/session?recipient=other')).status,400)
  assert.equal((await get('/.env')).status,404)
  const post=await fetch(url+'/session',{method:'POST',headers:{...headers,origin:url}})
  assert.ok([403,405].includes(post.status))
  assert.deepEqual(requests,[3062])
})
