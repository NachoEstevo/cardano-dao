import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID,webcrypto } from 'node:crypto'
import { createIssuer } from './issuer.js'

const ref=randomUUID(),cardId='card_fixture',email='owner@example.org',loadId='load_fixture'
const auth=()=>({company:'Example',key:'izpk_live_'+randomUUID(),secret:'izps_'+randomUUID()})
const balance={company_name:'Example',limits:{cards_remaining_today:50},cards_stats:{total:1},
  account_balance:{balance_usd:0},pricing:{visa_issue_usd:10,visa_us_issue_usd:10,visa_topup_commission_pct:2.5,
    topup_network_fee_usd:1.5,topup_network_fee_by_network:{polygon:0.1}}}
const recipient='0x'+'ab'.repeat(20),expires=Date.now()+3600000
const payment={provider:'izipay_gateway',payment_id:'pay_123',deposit_address:'0x'+'AB'.repeat(20),
  pay_amount:'10.000123',pay_currency:'usdtpoly',network:'polygon',amount_usd:10,
  expires_at:new Date(expires).toISOString(),qr_data:'private'}
const invoice={paymentId:'pay_123',recipient,units:10000123,expires}
const issue={client_card_ref:ref,card_id:cardId,cardholder_email:email,issue_status:'pending_payment',payment}
const load={card_id:cardId,topup_id:loadId,amount_on_card:9.65,amount_usd:10,fee_pct:2.5,
  fees:{sent_usd:10,commission_pct:2.5,commission_usd:0.25,network_fee_usd:0.1,total_fees_usd:0.35,amount_on_card:9.65}}
const holder={cardId,email,ref}
const credit={loadId,cardId,gross:1000}
function mock(responses,account=balance,onReceipt) {
  const called=[]
  const api=createIssuer({...auth(),onReceipt},async(url,opts)=>{
    assert.equal(new URL(url).origin,'https://izipay.me')
    assert.equal(opts.redirect,'error')
    const path=new URL(url).pathname.slice(8)
    called.push({path,body:opts.body && JSON.parse(opts.body),ref:opts.headers['X-Idempotency-Key']})
    const data=path==='balance'?account:responses[path]
    assert.ok(data,'Unexpected request')
    return Response.json({success:true,data})
  })
  return {api,called}
}

test('Live account binds company, rate and network and does not use legacy totals',async()=>{
  assert.deepEqual(await mock({}).api.account(),{issue:1000,available:0,canIssue:true,rateBps:250,polygon:10})
  assert.throws(()=>createIssuer({...auth(),key:'izpk_test_'+randomUUID()}))
  assert.throws(()=>createIssuer({...auth(),company:''}))
  for(const invalid of [{sandbox:true},{company_name:'Wrong'},{account_balance:{balance_usd:111,sandbox:true}},
    {pricing:{...balance.pricing,visa_us_issue_usd:11}},{pricing:{...balance.pricing,visa_topup_commission_pct:3}},
    {pricing:{...balance.pricing,topup_network_fee_by_network:{polygon:1.5}}},{limits:{cards_remaining_today:0}}]){
    const {api,called}=mock({},{...balance,...invalid})
    await assert.rejects(api.issue({ref,email,route:'direct'}))
    assert.deepEqual(called.map(c=>c.path),['balance'])
  }
})

test('Explicit Polygon invoice issue and load keep exact token precision and discard all opaque fields',async()=>{
  const {api,called}=mock({'cards/issue':issue})
  assert.deepEqual(await api.issue({ref,email,route:'direct'}),{cardId,invoice})
  assert.deepEqual(called[1],{path:'cards/issue',ref,body:{client_card_ref:ref,cardholder_email:email,
    card_type:'visa_online',pay_currency:'usdtpoly'}})
  const next=mock({['cards/'+cardId+'/topup']:{...load,payment,status:'pending_payment'}})
  assert.deepEqual(await next.api.load({cardId,ref,gross:1000,route:'direct'}),{loadId,net:965,invoice})
  assert.deepEqual(next.called[1].body,{amount:10,pay_currency:'usdtpoly'})
})

test('Invoice refuses another network, unknown recipients, stale or inconsistent amounts and sandbox data',async()=>{
  const invalid=[
    {pay_currency:'usdttrc20'},{network:'bsc'},{deposit_address:'0x'+'0'.repeat(40)},{deposit_address:'invalid'},
    {amount_usd:11},{pay_amount:'10.0000001'},{pay_amount:10.11},{pay_amount:9.89},{pay_amount:'10e0'},
    {expires_at:Date.now()-100},{sandbox:true},{payment_id:'gwtest_fixture'}]
  for(const change of invalid){
    const {api}=mock({'cards/issue':{...issue,payment:{...payment,...change}}})
    await assert.rejects(api.issue({ref,email,route:'direct'}))
  }
  for(const change of [{card_id:'card_test_fake'},{client_card_ref:'different'},{cardholder_email:'other@example.org'},
    {brand:'mastercard'},{duplicate:true},{funded_from:'balance'}]){
    const {api}=mock({'cards/issue':{...issue,...change}})
    await assert.rejects(api.issue({ref,email,route:'direct'}))
  }
})

test('Even an unrecognized invoice is recoverable without persisting card details or holder data',async()=>{
  const saved=[]
  const data={...issue,payment:{...payment,pay_amount:'10.50',secret:'private'},card:{cvv:'private'},
    message:'private',issue_status:'unexpected'}
  const {api}=mock({'cards/issue':data},balance,record=>saved.push(record))
  await assert.rejects(api.issue({ref,email,route:'direct'}))
  const {qr_data,secret,...expected}=data.payment
  assert.deepEqual(saved,[{card_id:cardId,client_card_ref:ref,issue_status:'unexpected',payment:expected}])
  assert.doesNotMatch(JSON.stringify(saved),/private|@|cvv/)
})

test('Explicit business balance writes require sufficient funds and choose Polygon on load',async()=>{
  const low=mock({})
  await assert.rejects(low.api.issue({ref,email,route:'balance'}),{code:'insufficient_balance'})
  assert.equal(low.called.length,1)
  const funded={...balance,account_balance:{balance_usd:20}}
  const order=mock({'cards/issue':{...issue,payment:undefined,issue_status:'paid_pending_issue',funded_from:'balance',
    brand:'visa',number_prefix:'4746',card_type:'visa_us',price_paid_usd:10}},funded)
  assert.deepEqual(await order.api.issue({ref,email,route:'balance'}),{cardId})
  assert.equal(order.called[1].body.pay_currency,'balance')
  const topup=mock({['cards/'+cardId+'/topup']:{...load,status:'credited',funded_from:'balance'}},funded)
  assert.deepEqual(await topup.api.load({ref,cardId,gross:1000,route:'balance'}),{loadId,net:965})
  assert.deepEqual(topup.called[1].body,{amount:10,pay_currency:'balance',network:'polygon'})
})

test('Masked reads enforce holder, stable ID, reference, no ambiguous list or sensitive fields',async()=>{
  const card={...issue,issue_status:'issued',payment_status:'paid',balance:9.65,last4:'0007',is_frozen:true,brand:'visa'}
  const read=cards=>mock({cards:{cards,total:cards.length}}).api.card(holder)
  assert.equal(await read([issue]),null)
  assert.deepEqual(await read([card]),{cardId,tail:'0007',available:965,frozen:true})
  for(const rows of [[card,card],[{...card,card_id:'card_other'}],[{...card,client_card_ref:'different'}],
    [{...card,cardholder_email:'someone@example.org'}],[{...card,sandbox:true}]]){
    await assert.rejects(read(rows),{code:'wrong_card'})
  }
})

test('Only a matched unpaid order with a known payment status is safe to fund',async()=>{
  const state=rows=>mock({cards:{cards:rows,total:rows.length}}).api.issueState(holder)
  assert.deepEqual(await state([]),{status:'unknown'})
  assert.deepEqual(await state([issue]),{status:'unknown'})
  assert.deepEqual(await state([{...issue,payment_status:'expired'}]),{status:'expired'})
  assert.deepEqual(await state([{...issue,payment_status:'paid'}]),{status:'paid_pending_issue'})
  assert.deepEqual(await state([{...issue,issue_status:'paid_pending_issue'}]),{status:'paid_pending_issue'})
  assert.deepEqual(await state([{...issue,payment_status:'pending'}]),{status:'pending_payment'})
  await assert.rejects(state([{...issue,payment_status:'pending',brand:'mastercard'}]),{code:'wrong_card'})
  assert.deepEqual(await state([{...issue,payment_status:'pending',issue_status:'failed'}]),{status:'unknown'})
})

test('Credit verified only by matching load, card, fees and state',async()=>{
  const read=changes=>mock({['topups/'+loadId]:{...load,...changes}}).api.credit(credit)
  assert.deepEqual(await read({status:'credited'}),{credited:true,status:'credited',net:965})
  for(const fee_usd of [0.25,0.35])
    assert.equal((await read({status:'credited',fee_usd,network_fee_usd:0.1})).net,965)
  for(const status of ['pending','expired','failed','underpaid'])assert.equal((await read({status})).credited,false)
  for(const changes of [{card_id:'card_other'},{topup_id:'other'},{amount_usd:11},{amount_on_card:9.64},
    {network_fee_usd:1.5},{fee_usd:0.36},{fee_pct:3},{pay_currency:'usdttrc20'}])
    await assert.rejects(read({status:'credited',...changes}),{code:'topup_mismatch'})
})

test('History projects transaction metadata only and redacts account-like merchant descriptions',async()=>{
  const t={type:'purchase',currency:'USD',amount:-2,status:'SUCCESS',is_credit:false,date:'2026-12-13 06:00:00',
    merchant:'Shop',id:'private'}
  const {api,called}=mock({['cards/'+cardId+'/transactions']:{card_id:cardId,
    transactions:[t,{...t,merchant:'0000 0000 0000 0000'}]}})
  const rows=await api.history(cardId)
  assert.deepEqual(rows[0],{kind:'purchase',amount:200,merchant:'Shop',date:t.date,status:t.status})
  assert.equal(rows[1].merchant,'')
  assert.deepEqual(called.map(c=>c.path),['cards/'+cardId+'/transactions'])
})

test('Only a browser with the ephemeral private key can read a verified holder’s card',async()=>{
  const subtle=webcrypto.subtle
  const {privateKey,publicKey}=await subtle.generateKey({name:'RSA-OAEP',hash:'SHA-256',
    modulusLength:3072,publicExponent:new Uint8Array([1,0,1])},false,['encrypt','decrypt'])
  const spki=Buffer.from(await subtle.exportKey('spki',publicKey)).toString('base64')
  const year=new Date().getUTCFullYear()+2
  const fixture={number:'4'+'1'.repeat(15),exp:'07/'+String(year).slice(-2),cvv:'012'}
  const card={...fixture,last4:fixture.number.slice(-4),exp_month:'07',exp_year:String(year),
    balance_source:'live',brand:'visa',is_frozen:false,additional:'excluded'}
  const data={card,card_id:cardId,client_card_ref:ref,cardholder_email:email,issue_status:'issued',payment_status:'paid'}
  const masked={...holder,card:{cardId,tail:card.last4,frozen:false}}
  const path='cards/'+cardId
  const receipts=[]
  const {api,called}=mock({[path]:data},balance,item=>receipts.push(item))
  const wrongExponent=Buffer.from(spki,'base64')
  wrongExponent[wrongExponent.length-1]=3
  for(const invalid of [undefined,'',spki+' ',spki.slice(0,-1),spki.slice(0,-4)+'AAAA',
    'A'.repeat(spki.length),wrongExponent.toString('base64')])
    await assert.rejects(api.details(masked,invalid),{code:'invalid_public_key'})
  for(const change of [{frozen:true},{cardId:'card_other'},{tail:'123'}])
    await assert.rejects(api.details({...masked,card:{...masked.card,...change}},spki),{code:'card_unavailable'})
  assert.deepEqual(called,[])
  const result=await api.details(masked,spki)
  assert.deepEqual(Object.keys(result),['ciphertext'])
  assert.match(result.ciphertext,/^[a-zA-Z0-9+/]{512}$/)
  const plain=await subtle.decrypt({name:'RSA-OAEP'},privateKey,Buffer.from(result.ciphertext,'base64'))
  assert.deepEqual(JSON.parse(Buffer.from(plain).toString()),fixture)
  assert.deepEqual(called,[{path,body:undefined,ref:undefined}])
  assert.deepEqual(receipts,[])

  for(const change of [{card_id:'card_other'},{client_card_ref:'other'},{cardholder_email:'other@example.org'},
    {payment_status:'pending'},{issue_status:'pending_payment'},{sandbox:true},...[
      {last4:'9999'},{brand:'mastercard'},{is_frozen:true},{balance_source:'sandbox'},
      {number:'4'+'2'+fixture.number.slice(2)},{number:'4'+'1'.repeat(14)+'2'},{number:'masked'},
      {exp:'00/35'},{exp:'07/01'},{exp_year:'2001'},{cvv:''},{cvv:123},{cvv:'abc'}].map(c=>({card:{...card,...c}}))]){
    const invalid=mock({[path]:{...data,...change}},balance,item=>receipts.push(item))
    await assert.rejects(invalid.api.details(masked,spki),error=>{
      assert.ok(['card_unavailable','issuer_review'].includes(error.code))
      assert.ok(!error.message.includes(fixture.number) && !error.message.includes(fixture.cvv) &&
        !error.message.includes(fixture.exp) && !error.message.includes(email))
      return true
    })
  }
  assert.deepEqual(receipts,[])
})
