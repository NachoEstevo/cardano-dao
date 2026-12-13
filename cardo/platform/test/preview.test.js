import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { Problem } from '../errors.js'
import { personalServer } from '../personal/http.js'
import { estimate } from '../personal/preview.js'
import { exampleStatement, records } from '../personal/receipt-example.js'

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

test('K17 K28 K51 | The offline receipt rejects a changed card, transaction, currency, merchant, amount or balance',()=>{
  const correct=exampleStatement()
  assert.equal(correct.historyMatched,true)
  assert.equal(correct.issueCents+correct.grossCents,2042)
  assert.equal(correct.creditedCents,1001)
  assert.equal(correct.spentCents,899)
  assert.equal(correct.remainingCents,102)
  for(const change of [
    s=>s.debitedCents++,
    s=>s.lookup.card_id='card_test_another',
    s=>s.lookup.topup_id='another_load',
    s=>s.lookup.transaction_id='another_credit',
    s=>s.lookup.status='pending',
    s=>s.history.transactions[0].currency='EUR',
    s=>s.history.transactions[1].merchant='Another store',
    s=>s.history.transactions[1].id='another_debit',
    s=>s.history.transactions[1].amount=-8.98,
    s=>s.history.transactions[1].status='DECLINED',
    s=>s.history.transactions.push(s.history.transactions[0]),
    s=>s.after.available++
  ]) {
    const sample=records()
    change(sample)
    assert.throws(()=>exampleStatement(sample),err=>['wrong_card','topup_mismatch','unconfirmed_load',
      'sandbox_required','review_required','statement_review'].includes(err.code))
  }
})

test('K28 K51 | The fixture is read-only, hides identifiers and needs no price or issuer request',async t=>{
  const app=personalServer(estimate(()=>assert.fail('A statement never needs a quote')),'preview')
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(()=>app.close())
  const origin='http://localhost:'+app.address().port
  const headers={'X-Kado-Client':'personal',origin}
  const url=origin+'/example'
  assert.equal((await fetch(url)).status,403)
  assert.equal((await fetch(url+'?id=second',{headers})).status,404)
  assert.equal((await fetch(url,{method:'POST',headers})).status,403)
  const result=await fetch(url,{headers})
  assert.equal(result.status,200)
  assert.equal(result.headers.get('cache-control'),'no-store')
  const data=await result.json()
  assert.deepEqual(data,exampleStatement())
  assert.equal(data.source,'fixture')
  assert.doesNotMatch(JSON.stringify(data),/card_test_|sample_|4242|merchant|tail|transaction_id|email|issued/i)
})
