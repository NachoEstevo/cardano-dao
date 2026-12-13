import test from 'node:test'
import assert from 'node:assert/strict'
import { journal } from '../personal/journal.js'
import { purchase } from './purchase.js'

const email='owner@example.org'
const issue={route:'direct',email}
const load={route:'direct',amount:'20.00'}
const wallet={owner:'wallet-address-hex',utxos:['wallet-input'],networkId:1}

function checkout(t){
  const store=journal(':memory:',{owner:'test'})
  t.after(()=>store.close())
  const writes=[],signatures=[],orders=[]
  const card={cardId:'card_private',tail:'1234',available:0,frozen:false}
  const pricing={available:0,issue:1000,rateBps:250,polygon:10,canIssue:true}
  const state={time:1_800_000_000_000,issue:'pending_payment',load:'pending_payment',
    progress:{state:'pending'},net:1940}
  const invoice=units=>({units,paymentId:'private-payment',recipient:'0x'+'ab'.repeat(20),expires:state.time+86400000})
  const issuer={
    account:async()=>pricing,
    async issue(request){
      writes.push(request)
      return {cardId:card.cardId,...(request.route==='direct'?{invoice:invoice(10000000)}:{})}
    },
    async load(request){
      writes.push(request)
      return {loadId:'private-load',net:1940,...(request.route==='direct'?{invoice:invoice(20000000)}:{})}
    },
    issueState:async()=>({status:state.issue,card:state.issue==='issued'?card:null}),
    credit:async()=>({credited:state.load==='credited',status:state.load,net:state.net}),
    card:async()=>card,
    history:async()=>[]
  }
  const rail={
    async prepare(request){
      orders.push(request)
      return {payment:{id:'payment-'+orders.length,cbor:'unsigned-transaction',ownerHex:wallet.owner,
        to:'destination',amount:100000000,fee:200000,expires:state.time+120000,signUntil:state.time+105000}}
    },
    async seal(prepared,witness){
      if(witness!=='valid-witness')throw Object.assign(Error(),{code:'bad_signature'})
      signatures.push(prepared.payment.id)
      return 'signed-transaction'
    },
    inspect:async()=>state.progress
  }
  const open=()=>purchase({store,issuer,rail,clock:()=>state.time})
  const app=open()
  const call=(action,body={},revision=store.current().revision)=>app(action,{...body,revision})
  const sign=(review,witness='valid-witness')=>call('seal',{id:review.payment.id,witness},review.revision)
  return {state,pricing,card,store,writes,signatures,orders,issuer,open,call,sign}
}

test('Lace issue and load each need one signature, verified delivery and issuer confirmation',async t=>{
  const {call,sign,store,state,writes,orders,signatures,card}=checkout(t)
  const invoice=await call('issue',issue)
  assert.equal(invoice.phase,'invoice')
  assert.equal(invoice.gross,1000)
  assert.equal(invoice.invoice.units,10000000)
  assert.doesNotMatch(JSON.stringify(invoice),/private|owner@example|cardo_/)
  const first=await call('prepare',wallet)
  assert.equal(first.phase,'review')
  assert.equal(first.payment.cbor,'unsigned-transaction')
  assert.deepEqual(orders[0],{...wallet,invoice:store.current().invoice})
  await assert.rejects(call('seal',{id:'different',witness:'valid-witness'}),{code:'order_open'})
  await assert.rejects(sign(first,'invalid'),{code:'bad_signature'})
  assert.equal((await call('view')).phase,'review')
  const signed=await sign(first)
  assert.equal(signed.phase,'submitted')
  assert.equal(signed.signed,'signed-transaction')
  assert.equal(signed.invoice,undefined)
  assert.doesNotMatch(JSON.stringify(store.current()),/"signed-transaction"|valid-witness/)
  await assert.rejects(sign(first),{code:'stale_view'})
  state.issue='issued'
  const pending=await call('view')
  assert.equal(pending.phase,'submitted')
  assert.equal(pending.card,undefined)
  assert.doesNotMatch(JSON.stringify(pending),/signed-transaction|wallet-address-hex|valid-witness/)
  state.progress={state:'delivered',block:1234,polygonTx:'polygon-issue'}
  const active=await call('view')
  assert.deepEqual(active.card,{tail:'1234',available:0,frozen:false})
  assert.equal(active.phase,'active')
  assert.equal(active.polygonTx,'polygon-issue')
  const topup=await call('load',load)
  assert.equal(topup.phase,'invoice')
  assert.equal(topup.invoice.units,20000000)
  assert.equal(topup.net,1940)
  assert.notEqual(writes[0].ref,writes[1].ref)
  assert.equal(writes[1].gross,2000)
  assert.equal(writes[1].cardId,card.cardId)
  const second=await call('prepare',wallet)
  await sign(second)
  state.progress={state:'delivered',block:5678,polygonTx:'polygon-load'}
  assert.equal((await call('view')).phase,'processing')
  state.load='credited'
  state.net=1939
  await assert.rejects(call('view'),{code:'credit_changed'})
  state.net=1940
  card.available=1940
  const loaded=await call('view')
  assert.equal(loaded.phase,'active')
  assert.equal(loaded.card.available,1940)
  assert.equal(loaded.polygonTx,'polygon-load')
  assert.deepEqual(signatures,['payment-1','payment-2'])
  assert.equal(writes.length,2)
})

test('Manual Polygon invoices stay on one rail even during ambiguous pending states',async t=>{
  const {call,state,orders,open}=checkout(t)
  const issued=await call('issue',{...issue,route:'polygon'})
  assert.equal(issued.invoice.method,'polygon')
  assert.match(issued.invoice.recipient,/^0x/)
  await assert.rejects(call('prepare',wallet),{code:'order_open'})
  state.issue='issued'
  await call('view')
  const invoice=await call('load',{...load,route:'polygon'})
  state.load='pending'
  assert.deepEqual((await open()('view')).invoice,invoice.invoice)
  await assert.rejects(call('prepare',wallet),{code:'order_open'})
  assert.equal(orders.length,0)
})

test('An issuer payment before preparing or signing prevents another payment in Lace',async t=>{
  const {call,sign,state,orders,signatures}=checkout(t)
  await call('issue',issue)
  state.issue='paid_pending_issue'
  await assert.rejects(call('prepare',wallet),{code:'stale_view'})
  assert.equal(orders.length,0)
  const paid=await call('view')
  assert.equal(paid.phase,'processing')
  assert.equal(paid.invoice,undefined)
  state.issue='issued'
  assert.equal((await call('view')).phase,'active')
  await call('load',load)
  const review=await call('prepare',wallet)
  state.load='paid_pending_credit'
  await assert.rejects(sign(review),{code:'stale_view'})
  assert.equal(signatures.length,0)
  assert.equal((await call('view')).payment?.cbor,undefined)
  state.load='credited'
  assert.equal((await call('view')).phase,'active')
})

test('Balance route validates funds, limits and card availability before either debit',async t=>{
  const {call,state,card,pricing,writes,orders}=checkout(t)
  await assert.rejects(call('issue',{...issue,route:'balance'}),{code:'insufficient'})
  await assert.rejects(call('issue',{...issue,email:'invalid'}),{code:'invalid_email'})
  pricing.canIssue=false
  await assert.rejects(call('issue',issue),{code:'issue_limit'})
  assert.equal(writes.length,0)
  pricing.canIssue=true
  pricing.available=1000
  assert.equal((await call('issue',{...issue,route:'balance'})).phase,'processing')
  state.issue='issued'
  await call('view')
  await assert.rejects(call('load',{...load,route:'balance'}),{code:'insufficient'})
  await assert.rejects(call('load',{...load,amount:'4.99'}),{code:'bad_amount'})
  await assert.rejects(call('load',{...load,amount:'100.01'}),{code:'limit'})
  card.frozen=true
  await assert.rejects(call('load',load),{code:'card_unavailable'})
  assert.equal(writes.length,1)
  card.frozen=false
  pricing.available=2000
  assert.equal((await call('load',{...load,route:'balance'})).phase,'processing')
  state.load='credited'
  card.available=1940
  assert.equal((await call('view')).card.available,1940)
  assert.equal(writes.length,2)
  assert.equal(orders.length,0)
})

test('Interruption after dispatch locks the original order, including concurrent calls and restart',async t=>{
  const {issuer,open,call,writes}=checkout(t)
  const entered=Promise.withResolvers(),finish=Promise.withResolvers()
  issuer.issue=async body=>{writes.push(body);entered.resolve();return finish.promise}
  const dispatch=call('issue',issue)
  await entered.promise
  await assert.rejects(call('issue',issue,0),{code:'busy'})
  const restarted=open()
  const locked=await restarted('view')
  assert.equal(locked.phase,'support')
  await assert.rejects(restarted('issue',{...issue,revision:0}),{code:'stale_view'})
  await assert.rejects(restarted('issue',{...issue,revision:locked.revision}),{code:'order_open'})
  finish.reject(Object.assign(Error(),{code:'issuer_uncertain'}))
  await assert.rejects(dispatch,{code:'issuer_uncertain'})
  await assert.rejects(call('reset'),{code:'hold'})
  assert.equal((await open()('view')).phase,'support')
  assert.equal(writes.length,1)
})

test('An elapsed signature window discards only the quote. Reset requires an expired unpaid issuer invoice',async t=>{
  const {state,call,sign,writes}=checkout(t)
  const invoice=await call('issue',issue)
  const old=await call('prepare',wallet)
  state.time=old.payment.signUntil
  await assert.rejects(sign(old),{code:'stale_view'})
  const unpaid=await call('view')
  assert.equal(unpaid.phase,'invoice')
  assert.equal(unpaid.payment,undefined)
  assert.deepEqual(unpaid.invoice,invoice.invoice)
  const fresh=await call('prepare',wallet)
  assert.notEqual(fresh.payment.id,old.payment.id)
  assert.equal(writes.length,1)
  state.time=invoice.invoice.expires
  await assert.rejects(call('reset'),{code:'stale_view'})
  assert.ok(!(await call('view')).canReset)
  state.issue='expired'
  const expired=await call('view')
  assert.equal(expired.canReset,true)
  assert.equal((await call('reset')).phase,'start')
  await assert.rejects(call('issue',issue,expired.revision),{code:'stale_view'})
  await call('issue',issue)
  assert.notEqual(writes[0].ref,writes[1].ref)
})

test('An unconfirmed issuer status invalidates a previously allowed reset',async t=>{
  const {state,call,writes}=checkout(t)
  const invoice=await call('issue',issue)
  state.time=invoice.invoice.expires
  state.issue='expired'
  const expired=await call('view')
  assert.equal(expired.canReset,true)
  state.issue='unknown'
  await assert.rejects(call('reset',{},expired.revision),{code:'stale_view'})
  const pending=await call('view')
  assert.equal(pending.phase,'support')
  assert.ok(!pending.canReset)
  assert.equal(writes.length,1)
})

test('The issuer must identify the invoice before Cardano preparation, even if a refresh fails',async t=>{
  const {state,call,writes,orders}=checkout(t)
  await call('issue',issue)
  state.issue='unknown'
  await assert.rejects(call('prepare',wallet),{code:'issuer_sync'})
  assert.equal(orders.length,0)
  state.issue='pending_payment'
  assert.equal((await call('view')).phase,'invoice')
  assert.equal(writes.length,1)
})

test('An expired top-up can return to the issued card, but an underpayment cannot be retried',async t=>{
  const {state,call,writes,card}=checkout(t)
  await call('issue',issue)
  state.issue='issued'
  await call('view')
  const first=await call('load',load)
  state.time=first.invoice.expires
  state.load='expired'
  assert.equal((await call('view')).canReset,true)
  const active=await call('reset')
  assert.equal(active.phase,'active')
  assert.equal(active.card.tail,card.tail)
  state.load='pending_payment'
  const second=await call('load',load)
  state.time=second.invoice.expires
  state.load='underpaid'
  const held=await call('view')
  assert.equal(held.phase,'support')
  assert.ok(!held.canReset)
  await assert.rejects(call('reset'),{code:'hold'})
  await assert.rejects(call('load',load),{code:'order_open'})
  assert.equal(writes.length,3)
  assert.notEqual(writes[1].ref,writes[2].ref)
})

test('A submitted payment cannot be reset even after expiry or bridge review',async t=>{
  const {state,call,sign,writes}=checkout(t)
  const invoice=await call('issue',issue)
  await sign(await call('prepare',wallet))
  state.time=invoice.invoice.expires+1
  state.issue='expired'
  state.progress={state:'review'}
  const held=await call('view')
  assert.equal(held.phase,'support')
  assert.ok(!held.canReset)
  assert.equal(held.invoice,undefined)
  await assert.rejects(call('reset'),{code:'hold'})
  await assert.rejects(call('issue',issue),{code:'order_open'})
  assert.equal(writes.length,1)
})
