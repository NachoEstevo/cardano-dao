import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { sandboxClient } from '../izipay.js'
import { mkdtemp, readFile, readdir, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { rehearse } from '../issuer-rehearsal.js'
import { issuerRequest } from '../issuer-http.js'

test('K16 K28 | Repeated reads have distinct timestamped signatures across clients',async()=>{
  const auth={key:'izpk_test_'+randomUUID(),secret:'izps_'+randomUUID()}
  const observed=new Set()
  const transport=async(url,options)=>{
    observed.add(options.headers['X-Signature'])
    return Response.json({success:true,data:{}})
  }
  await Promise.all([1,2].map(()=>issuerRequest(auth,transport)('GET','/api/v1/webhooks')))
  assert.equal(observed.size,2)
})

test('K24 K28 | A sandbox card and history may omit the marker only for the exact bound test card',async()=>{
  const auth={key:'izpk_test_'+randomUUID(),secret:'izps_'+randomUUID()}
  const id='card_test_fixture'
  let data={card_id:id,issue_status:'issued',card:{balance_source:'sandbox',last4:'1111',
    number:'400000'.padEnd(16,'1'),balance:20.01}}
  const api=sandboxClient(auth,async()=>Response.json({success:true,data}))
  assert.equal((await api.card(id)).available,2001)
  data.card.balance_source='live'
  await assert.rejects(api.card(id),{code:'sandbox_required'})
  data={card_id:id,transactions:[{id:'SBX-test',type:'topup',amount:20.01,
    status:'SUCCESS',currency:'USD',is_credit:true}]}
  assert.deepEqual(await api.history(id),[{id:'SBX-test',kind:'topup',amount:2001}])
  await assert.rejects(api.history('card_test_other'),{code:'sandbox_required'})
  data.sandbox=false
  await assert.rejects(api.history(id),{code:'sandbox_required'})
  data={card_id:id,status:'credited',amount_usd:20.73,amount_on_card:18.11,
    funded_from:'balance',sandbox:true,topup_id:'BAL_test'}
  await assert.rejects(api.topup(id,2073,'direct',randomUUID()),{code:'unexpected_funding'})
})

test('K28 K54 | The sandbox identifies its balance inside account_balance, never infer test mode from pricing',async()=>{
  const credentials={key:'izpk_test_'+randomUUID(),secret:'izps_'+randomUUID()}
  const response={account_balance:{balance_usd:100,sandbox:true},pricing:{
    visa_issue_usd:10,visa_topup_commission_pct:3,topup_network_fee_by_network:{polygon:0.1}}}
  const api=sandboxClient(credentials,async()=>Response.json({success:true,data:response}))
  assert.deepEqual(await api.account(),{available:10000,pricing:{issue:1000,rateBps:300,polygon:10}})
  response.sandbox=false
  await assert.rejects(api.pricing(),{code:'sandbox_required'})
  response.sandbox=true
  response.account_balance.sandbox=false
  await assert.rejects(api.pricing(),{code:'sandbox_required'})
  await assert.rejects(api.fund(10000,randomUUID()),{code:'sandbox_required'})
})

async function disposable(t) {
  const root=await realpath(tmpdir())
  const base=await mkdtemp(join(root,'kado-issuer-'))
  t.after(async()=>{
    const path=await realpath(base)
    assert.equal(dirname(path),root)
    assert.match(basename(path),/^kado-issuer-[a-z0-9]{6}$/i)
    await rm(path,{recursive:true})
  })
  return base
}

function fakeIssuer(lost=false,rate=2.5,gross=20.62,net=20) {
  const auth={key:'izpk_test_'+randomUUID(),secret:'izps_'+randomUUID()}
  const card='card_test_redacted'
  const writes=[]
  let available=0,creditId
  const api=sandboxClient(auth,async(url,options)=>{
    const path=new URL(url).pathname.slice(7)
    const fields=options.body?JSON.parse(options.body):{}
    const ok=data=>Response.json({success:true,data:{sandbox:true,...data}})
    if(options.method==='POST') writes.push(path)
    if(path==='/balance') return ok({pricing:{visa_issue_usd:10,visa_topup_commission_pct:rate,
      topup_network_fee_by_network:{polygon:0.1}}})
    if(path==='/cards/issue'||path==='/cards/'+card)
      return ok({issue_status:'issued',card_id:card,card:{last4:'1111',number:'400000'.padEnd(16,'1'),
        exp:'11/30',cvv:'synthetic-cvv',balance:available}})
    const direct=fields.pay_currency==='usdtpoly'
    if(path==='/cards/'+card+'/topup') {
      creditId=direct?'topup-key':'SBX-credit'
      if(!direct) available=20
      if(fields.amount!==gross) throw Error('Unexpected gross amount')
      return ok({card_id:card,topup_id:'topup-key',transaction_id:direct?null:'SBX-credit',amount_usd:gross,amount_on_card:net,
        status:direct?'pending_payment':'credited',payment:{payment_id:'gwtest_stub',
          pay_amount:gross,pay_currency:'usdtpoly',network:'polygon',deposit_address:'never-store'}})
    }
    if(path==='/sandbox/confirm') { available=20;return ok({}) }
    if(path==='/topups/topup-key')
      return ok({status:'credited',topup_id:'topup-key',card_id:card,amount_usd:gross,amount_on_card:net})
    if(path==='/sandbox/transaction') {
      available=11.01
      if(lost) throw Error('Timeout after commit')
      return ok({transaction_id:'SBX-id',amount:8.99,balance:available,status:'success'})
    }
    if(path==='/cards/'+card+'/transactions') return ok({card_id:card,transactions:[
      {id:'SBX-id',amount:-8.99,currency:'USD',status:'SUCCESS',type:'purchase',is_credit:false,merchant:'OpenAI'},
      {id:creditId,amount:20,currency:'USD',status:'SUCCESS',type:'topup',is_credit:true}
    ]})
    throw Error('Unexpected request')
  })
  return {api,writes}
}

test('K18 K20 K23 K24 K25 K28 | Reopen the test issuer proof without posting again or recording card details',async t=>{
  const base=await disposable(t)
  for(const route of ['direct','balance']) {
    const {api,writes}=fakeIssuer()
    const check=()=>rehearse(api,base,'twelve_'+route,route)
    const result=await check()
    assert.equal(result.remainingCents,1101)
    assert.equal(result.historyMatched,true)
    assert.deepEqual(await check(),result)
    assert.equal(writes.length,route==='direct'?4:3)
  }
  for(const dir of await readdir(base)) for(const f of await readdir(join(base,dir))) {
    const value=await readFile(join(base,dir,f),'utf8')
    assert.doesNotMatch(value,/izps_|izpk_|40000000|11\/30|cvv|never-store|@example/i)
  }
})

test('K18 K24 K54 | Sandbox pricing sets the required gross. A short invoice cannot be confirmed.',async t=>{
  const base=await disposable(t)
  const other=fakeIssuer(false,3,20.73)
  const result=await rehearse(other.api,base,'tariff3')
  assert.equal(result.grossCents,2073)
  assert.equal(result.creditedCents,2000)
  const changed=fakeIssuer()
  await assert.rejects(rehearse(changed.api,base,'tariff3'),{code:'review_required'})
  assert.deepEqual(changed.writes,[])
  const short=fakeIssuer(false,2.5,20.62,19.99)
  await assert.rejects(rehearse(short.api,base,'tariff4'),{code:'review_required'})
  assert.deepEqual(short.writes,['/cards/issue','/cards/card_test_redacted/topup'])
})

test('K17 K18 | An uncertain test purchase survives a restart with no second purchase',async t=>{
  const base=await disposable(t)
  const {api,writes}=fakeIssuer(true)
  for(let i=0;i<2;i++) await assert.rejects(rehearse(api,base,'ambiguous'),{code:'issuer_uncertain'})
  assert.equal(writes.filter(v=>v==='/sandbox/transaction').length,1)
  await assert.rejects(rehearse(api,base,'ambiguous','balance'),{code:'review_required'})
})

test('K18 K28 | A different top-up for the same amount cannot complete a rehearsal',async t=>{
  const base=await disposable(t)
  const {api}=fakeIssuer()
  const history=api.history
  api.history=async card=>(await history(card)).map(t=>t.kind==='topup'?{...t,id:'unrelated'}:t)
  await assert.rejects(rehearse(api,base,'same_value','direct'),{code:'review_required'})
})

test('K09 K18 K28 | Signed IZIPAY sandbox interface rejects live keys, other hosts and environment mismatches', async () => {
  const auth={key:'izpk_test_'+randomUUID(),secret:'izps_'+randomUUID()}
  assert.throws(()=>sandboxClient({...auth,key:auth.key.replace('test','live')}),{code:'sandbox_required'})
  const captured=[]
  const api=sandboxClient(auth,async(url,options)=>{
    captured.push({url,...options})
    const destination=new URL(url)
    const h=options.headers
    assert.equal(destination.origin,'https://izipay.me')
    assert.equal(options.redirect,'error')
    assert.equal(h['X-Signature'],createHmac('sha256',auth.secret).update(
      [h['X-Timestamp'],options.method,destination.pathname,options.body ?? ''].join('\n')).digest('hex'))
    return Response.json({success:true,data:{ sandbox:true,card_id:'card_test_100',topup_id:'demo42',
      amount_usd:20.62,amount_on_card:20,status:'pending_payment',
      payment:{payment_id:'gwtest_lab',deposit_address:'never-return',pay_amount:'20.62',
        pay_currency:'usdtpoly',network:'polygon'} }})
  })
  await assert.rejects(api.topup('card_live',2062,'direct',randomUUID()),{code:'sandbox_required'})
  const ref=randomUUID()
  const item=await api.topup('card_test_100',2062,'direct',ref)
  assert.deepEqual(item,{id:'demo42',state:'pending_payment',gross:2062,net:2000,payment:'gwtest_lab'})
  assert.equal(captured.length,1)
  assert.equal(captured[0].headers['X-Idempotency-Key'],ref)
  assert.deepEqual(JSON.parse(captured[0].body),{amount:20.62,pay_currency:'usdtpoly'})
  assert.deepEqual(await api.lookup('demo42','card_test_100'),{id:'demo42',state:'pending_payment',gross:2062,net:2000})
  await assert.rejects(api.lookup('demo42','card_test_other'),{code:'sandbox_required'})
  const unsafe=sandboxClient(auth,async()=>Response.json({success:true,data:{}}))
  await assert.rejects(unsafe.pricing(),{code:'sandbox_required'})
  let attempts=0
  const lost=sandboxClient(auth,async()=>{attempts++; throw Error()})
  await assert.rejects(lost.topup('card_test_100',2062,'balance',ref),{code:'issuer_uncertain'})
  assert.equal(attempts,1)
})
