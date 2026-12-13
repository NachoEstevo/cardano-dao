import { CML, credentialToAddress } from '@lucid-evolution/lucid'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { included, attachWitness, checkInputs, selectInputs, walletOwner } from '../lace-payment.js'
import { personalFlow } from '../../platform/personal/flow.js'
import { personalServer } from '../../platform/personal/http.js'
import { inspectPreprod } from '../../platform/personal/preprod.js'
import { terms } from '../../platform/personal/terms.js'
import { journal } from '../../platform/personal/journal.js'

const polygonTx='0x'+'b'.repeat(64)
const recipient='0x'+'ab'.repeat(20)
const params={min_fee_a:44,min_fee_b:155381,coins_per_utxo_size:'4310'}
function wallet(network='Preprod') {
  const sk=CML.PrivateKey.generate_ed25519()
  const address=credentialToAddress(network,{type:'Key',hash:sk.to_public().hash().to_hex()})
  const owner=CML.Address.from_bech32(address)
  const utxo=CML.TransactionUnspentOutput.new(
    CML.TransactionInput.new(CML.TransactionHash.from_hex('a'.repeat(64)),0n),
    CML.TransactionOutput.new(owner,CML.Value.from_coin(190000000n))).to_cbor_hex()
  function witness(id) {
    const keys=CML.VkeywitnessList.new(),set=CML.TransactionWitnessSet.new()
    keys.add(CML.make_vkey_witness(CML.TransactionHash.from_hex(id),sk))
    set.set_vkeywitnesses(keys)
    return set.to_cbor_hex()
  }
  return {address,witness,info:{networkId:network==='Preprod'?0:1,owner:owner.to_hex(),utxos:[utxo]}}
}

function fixture(t,live=false) {
  const w=wallet(live?'Mainnet':'Preprod')
  const mode=live?'live':'sandbox'
  const policy=live?{mode,owner:w.address,recipient,minimumDeposit:500,depositFee:15,maxDeposit:2100,
    maxLovelace:125000000,account:'Fixture',email:'me@example.org',agreementRef:'fixture-1',fundingRef:'fixture-2',
    rail:'USDT_POLYGON_ISSUING_BALANCE',acceptsNearSolver:true,exclusiveAccount:true}:{mode}
  const ledger=journal(':memory:',policy)
  t.after(()=>ledger.close())
  const data={now:Date.now(),block:null,available:live?0:10000,price:1000,card:null,rows:[],writes:[],
    verified:false,receipt:null,swap:{state:'pending'}}
  const chain={parameters:async()=>params,unspent:async()=>{},confirmed:async()=>data.block}
  const api={mode,account:async()=>({available:data.available,pricing:{issue:data.price,rateBps:300,polygon:10},
    cards:data.card?1:0,canIssue:true}),
    issue:async ref=>{
      data.writes.push('issue')
      data.ref=ref
      data.available-=1000
      data.card={card:'test-id',tail:'0000',available:0}
      if(data.fail==='issue') throw Error('Disconnected')
      return {...data.card}
    },
    findCard:async ref=>{assert.equal(ref,data.ref);return {...data.card}},
    topup:async(id,gross,route)=>{
      data.writes.push('load')
      assert.equal(id,data.card.card)
      assert.equal(route,'balance')
      assert.equal(gross,1042)
      data.available-=gross
      data.card.available=1001
      data.rows.push({id:'row1',kind:'topup',amount:1001})
      if(data.fail==='load') throw Error('Disconnected')
      return {gross,id:'load1',transaction:data.omitId?undefined:'row1',net:1001}
    },
    lookup:async()=>({state:'credited',gross:1042,id:'load1',transaction:data.lookupId,net:1001}),
    history:async()=>data.rows,
    purchase:async(id,amount)=>{
      data.writes.push('purchase')
      data.card.available-=amount
      data.rows.push({id:'row2',kind:'purchase',merchant:data.merchant??'OpenAI',amount})
      if(data.fail==='purchase') throw Error('Disconnected')
      return {id:'row2',balance:data.card.available}
    }}
  const swap={ready:async()=>{},status:async()=>data.swap,delivered:async()=>data.verified,
    create:async(deposit,owner,recipient)=>({mode:'execution',address:wallet('Mainnet').address,
      lovelace:120000000,expires:data.now+600000,units:deposit*10000,
      request:{refundTo:owner,recipient},digest:'a'.repeat(64)})}
  const open=()=>personalFlow({policy,api,chain,ledger,swap:live?swap:null,receipt:async()=>data.receipt,clock:()=>data.now})
  const act=(op,extra={})=>open().act({op,revision:ledger.current().revision,...extra})
  const review=()=>act('review',w.info)
  const sign=async()=>{
    const {payment}=await review()
    return act('sign',{id:payment.id,witness:w.witness(payment.id)})
  }
  return {data,policy,w,open,ledger,act,review,sign}
}

test('K28 K33 K34 K51 | A single Preprod witness covers two owner outputs and a bounded fee, never a live recipient',async t=>{
  const {w,ledger,review,act,data}=fixture(t)
  const other=wallet()
  const {payment}=await review()
  assert.equal(payment.ownerHex,w.info.owner)
  assert.equal(payment.owner,w.address)
  const p=ledger.current().payment
  const tx=CML.Transaction.from_cbor_hex(payment.cbor)
  const outputs=tx.body().outputs()
  assert.equal(outputs.len(),2)
  assert.equal(outputs.get(0).amount().coin(),2000000n)
  for(const i of [0,1]) assert.equal(outputs.get(i).address().to_bech32(),w.address)
  assert.equal(Number(outputs.get(1).amount().coin())+p.fee,188000000)
  assert.ok(p.fee>150000 && p.fee<500000)
  const witness=w.witness(p.id)
  assert.throws(()=>attachWitness(p,other.witness(p.id),data.now),{code:'bad_signature'})
  assert.throws(()=>attachWitness(p,witness,p.expires-999),{code:'expired'})
  await assert.rejects(act('sign',{id:'b'.repeat(64),witness}),{code:'wrong_step'})
  const signed=await act('sign',{id:p.id,witness})
  const parsed=CML.Transaction.from_cbor_hex(signed.signed)
  assert.equal(parsed.witness_set().vkeywitnesses().len(),1)
  assert.equal(CML.hash_transaction(parsed.body()).to_hex(),p.id)
  assert.equal(signed.payment.cbor,undefined)
  assert.ok(!JSON.stringify(ledger.current()).includes(witness))
  assert.ok(!JSON.stringify(ledger.current()).includes(signed.signed))
  await assert.rejects(act('sign',{id:p.id,witness}),{code:'wrong_step'})
  const row={tx_hash:p.id,block_height:100,block_hash:'a'.repeat(64),cbor:signed.signed}
  assert.equal(included(p,row,{block_height:100},2),false)
  assert.equal(included(p,row,{block_height:101},2),true)
  assert.throws(()=>included(p,{...row,valid_contract:false},{block_height:101},2),{code:'wrong_payment'})
})

test('K33 K34 | Refuse duplicate inputs, wrong network, unconfirmed funds and alternate payment keys',()=>{
  const {info,address}=wallet()
  assert.throws(()=>walletOwner(info.owner,'Mainnet'),{code:'invalid_wallet'})
  assert.throws(()=>selectInputs([...info.utxos,...info.utxos],address,'Preprod',2000000),{code:'duplicate_input'})
  assert.throws(()=>selectInputs(info.utxos,wallet().address,'Preprod',2000000),{code:'ada_short'})
  const input=selectInputs(info.utxos,address,'Preprod',2000000)
  const row={tx_hash:'a'.repeat(64),tx_index:0,is_spent:false,address,value:'190000000',
    datum_hash:null,inline_datum:null,reference_script:null,asset_list:[]}
  checkInputs(input,[row])
  for(const diff of [{is_spent:true},{value:'190000001'},{address:'other'},{asset_list:[{}]},{datum_hash:'x'}])
    assert.throws(()=>checkInputs(input,[{...row,...diff}]),{code:'stale_input'})
})

test('K16 K17 K28 K51 | Reopen after a lost issue or purchase reply, never post twice or expose private records',async t=>{
  const {act,data,sign,open}=fixture(t)
  await sign()
  assert.equal((await act('check')).phase,'submitted')
  await assert.rejects(act('issue'),{code:'wrong_step'})
  data.block=89
  const funded=await act('check')
  assert.equal(funded.phase,'funded')
  assert.equal(funded.terms.credit,2042)
  data.price=1001
  await assert.rejects(act('issue'),{code:'pricing_changed'})
  data.price=1000
  data.fail='issue'
  await assert.rejects(act('issue'),/Disconnected/)
  assert.equal((await open().view()).phase,'issuing')
  await assert.rejects(act('issue'),{code:'wrong_step'})
  assert.equal((await act('check')).phase,'issued')
  const race=await Promise.allSettled([act('load'),act('load')])
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
  data.fail='purchase'
  await assert.rejects(act('purchase'),/Disconnected/)
  const spent=await act('check')
  assert.equal(spent.phase,'spent')
  assert.deepEqual(spent.card,{tail:'0000',available:102})
  await assert.rejects(act('purchase'),{code:'wrong_step'})
  assert.deepEqual(data.writes,['issue','load','purchase'])
  assert.doesNotMatch(JSON.stringify(spent),/test-id|row1|row2|load1|example\.org|baseline|reference|witness/)
})

test('K17 K28 | A lost load with no provider ID cannot be inferred from a balance or repeated',async t=>{
  const {act,data,sign}=fixture(t)
  await sign()
  data.block=33
  await act('check')
  await act('issue')
  data.fail='load'
  await assert.rejects(act('load'),/Disconnected/)
  await assert.rejects(act('check'),{code:'unconfirmed_load'})
  await assert.rejects(act('load'),{code:'wrong_step'})
  assert.deepEqual(data.writes,['issue','load'])
  data.receipt={topupId:'load1',card:data.card.card,order:'another_order'}
  await assert.rejects(act('check'),{code:'topup_mismatch'})
  data.receipt.order=data.ref+'_load'
  data.lookupId='row1'
  assert.equal((await act('check')).phase,'active')
  assert.equal((await act('check')).phase,'active')
  assert.deepEqual(data.writes,['issue','load'])
})

test('K17 K28 | A matching debit at another merchant cannot replace a lost sandbox purchase',async t=>{
  const {act,sign,data}=fixture(t)
  await sign()
  data.block=12
  await act('check')
  await act('issue')
  await act('load')
  data.merchant='Another store'
  data.fail='purchase'
  await assert.rejects(act('purchase'),/Disconnected/)
  await assert.rejects(act('check'),{code:'statement_review'})
  assert.deepEqual(data.writes,['issue','load','purchase'])
})

test('K28 K34 | Refresh is available exactly when the signing cutoff passes, never while still signable',async t=>{
  const {review,data}=fixture(t)
  const first=await review()
  data.now=first.payment.expires-15001
  await assert.rejects(review(),{code:'wrong_step'})
  data.now+=1
  const next=await review()
  assert.notEqual(first.payment.id,next.payment.id)
  assert.equal(next.payment.signUntil,next.payment.expires-15000)
})

test('K17 K28 | Expired uncertain submissions require review and can recover only from the original chain evidence',async t=>{
  const {act,sign,review,data}=fixture(t)
  const original=await sign()
  data.now+=86400000
  const stopped=await act('check')
  assert.equal(stopped.phase,'submission_review')
  assert.equal(stopped.payment.id,original.payment.id)
  await assert.rejects(review(),{code:'wrong_step'})
  await assert.rejects(act('issue'),{code:'wrong_step'})
  data.block=111
  assert.equal((await act('check')).phase,'funded')
  assert.deepEqual(data.writes,[])
})

test('K17 K28 | Reconcile the lookup transaction if absent from the load and pin that ID across refreshes',async t=>{
  const {act,sign,data}=fixture(t)
  data.omitId=true
  data.lookupId='row1'
  await sign()
  data.block=222
  await act('check')
  await act('issue')
  assert.equal((await act('load')).phase,'active')
  data.lookupId='other'
  data.rows[0].id='other'
  await assert.rejects(act('check'),{code:'topup_mismatch'})
})

test('K17 K28 | Contradictory transaction IDs on the top-up and receipt block a purchase',async t=>{
  const {act,sign,data}=fixture(t)
  await sign()
  data.block=123
  await act('check')
  await act('issue')
  data.lookupId='different'
  await assert.rejects(act('load'),{code:'topup_mismatch'})
  await assert.rejects(act('purchase'),{code:'wrong_step'})
  assert.deepEqual(data.writes,['issue','load'])
})

test('K17 K28 | A lost live issue response requires an independently confirmed card before allowing a load',async t=>{
  const {act,sign,data,policy}=fixture(t,true)
  await sign()
  Object.assign(data,{block:321,available:2042,verified:true,swap:{state:'sent',hash:polygonTx},
    receipt:{polygonTx,rail:policy.rail,recipient,paidCents:2057,creditedCents:2042,issuerReference:'fixture-045'}})
  await act('check')
  data.fail='issue'
  await assert.rejects(act('issue'),/Disconnected/)
  assert.equal((await act('check')).phase,'issue_review')
  await assert.rejects(act('load'),{code:'wrong_step'})
  data.receipt.confirmedCardId='not-mine'
  await assert.rejects(act('check'),{code:'issue_review'})
  data.receipt.confirmedCardId=data.card.card
  assert.equal((await act('check')).phase,'issued')
  assert.deepEqual(data.writes,['issue'])
})

test('K28 K33 K34 K51 | Mainnet fixtures require final USDT, the exact receipt and the dedicated balance independently',async t=>{
  const {act,data,sign,policy,open}=fixture(t,true)
  const {payment,terms}=await sign()
  assert.equal(terms.deposit,2057)
  assert.equal(payment.amount,120000000)
  assert.notEqual(payment.to,payment.owner)
  data.block=101
  data.available=2042
  assert.equal((await act('check')).phase,'submitted')
  data.swap={state:'sent',hash:polygonTx}
  assert.equal((await act('check')).phase,'submitted')
  data.verified=true
  assert.equal((await act('check')).phase,'credit')
  await assert.rejects(act('issue'),{code:'wrong_step'})
  data.receipt={polygonTx:'wrong',rail:policy.rail,recipient,paidCents:2057,creditedCents:2042,
    issuerReference:'fixture-042'}
  await assert.rejects(act('check'),{code:'credit_mismatch'})
  data.receipt.polygonTx=polygonTx
  data.available=2041
  await assert.rejects(act('check'),{code:'balance_mismatch'})
  data.available=2042
  assert.equal((await act('check')).phase,'funded')
  data.verified=false
  await assert.rejects(act('issue'),{code:'credit_mismatch'})
  data.verified=true
  await act('issue')
  assert.equal((await act('load')).phase,'active')
  await assert.rejects(act('purchase'),{code:'wrong_step'})
  data.card.available=0
  assert.equal((await act('check')).statementDifference,1001)
  data.rows.push({id:'p2',status:'SUCCESS',amount:1001,kind:'purchase'})
  assert.equal((await act('check')).statementDifference,0)
  assert.deepEqual(data.writes,['issue','load'])
  assert.doesNotMatch(JSON.stringify(await open().view()),/fixture-042|example\.org|issuerReference|policy/)
})

test('K28 K34 | Mainnet cannot use sandbox UTxOs or exceed the approved ADA cap including fees',async t=>{
  const {review,act,policy,data,open}=fixture(t,true)
  await assert.rejects(act('review',wallet().info),{code:'wrong_network'})
  await assert.rejects(act('review',wallet('Mainnet').info),{code:'wrong_wallet'})
  policy.maxLovelace=120000000
  await assert.rejects(review(),{code:'payment_limit'})
  policy.acceptsNearSolver=false
  assert.throws(open,{code:'live_policy'})
  assert.deepEqual(data.writes,[])
})

test('K09 K28 K51 | Personal HTTP isolates the local capability and rejects foreign origins and client-supplied terms',async t=>{
  const {open,w}=fixture(t)
  const token=randomBytes(32).toString('hex')
  const app=personalServer(open(),'sandbox',token)
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(()=>app.close())
  const origin='http://localhost:'+app.address().port
  const send=(body,extra={})=>fetch(origin+'/session',{method:body?'POST':'GET',
    headers:{'X-Kado-Client':'personal',Authorization:'Bearer '+token,origin,'Content-Type':'application/json',...extra},
    body:body?JSON.stringify(body):undefined})
  assert.equal((await fetch(origin+'/approval.json')).status,404)
  assert.equal((await send(null,{authorization:'wrong',Authorization:'wrong'})).status,401)
  assert.equal((await send({}, {origin:'https://invalid.example'})).status,403)
  const input={op:'review',revision:0,...w.info}
  assert.equal((await send({...input,recipient})).status,400)
  const r=await send(input)
  assert.equal(r.status,200)
  assert.equal(r.headers.get('cache-control'),'no-store')
  const state=await r.json()
  assert.equal(state.phase,'review')
  assert.equal((await send(input)).status,409)
  const signResponse=await send({op:'sign',revision:1,id:state.payment.id,witness:w.witness(state.payment.id)})
  assert.equal(signResponse.status,200)
  assert.ok((await signResponse.json()).signed)
  const next=await (await send()).json()
  assert.equal(next.phase,'submitted')
  assert.ok(!next.signed)
})

test('K28 K51 | Read-only Preprod confirms the selected inputs and returns a fee without CBOR',async()=>{
  const w=wallet()
  let reads=0
  const inspect=inspectPreprod({
    unspent:async inputs=>{
      reads++
      assert.equal(inputs[0].address,w.address)
      assert.equal(inputs[0].ref,'a'.repeat(64)+'#0')
    },
    parameters:async()=>params
  })
  const result=await inspect({op:'review',...w.info})
  assert.deepEqual(Object.keys(result).sort(),['fee','lovelace'])
  assert.equal(result.lovelace,2_000_000)
  assert.ok(result.fee>0 && result.fee<=500000)
  await assert.rejects(inspect({op:'review',...w.info,networkId:1}),{code:'wrong_network'})
  await assert.rejects(inspect({op:'sign',...w.info}),{code:'wrong_network'})
  assert.equal(reads,1)
})

test('K28 K33 | Account pricing and the operator scenario set the test charge',()=>{
  const t=terms({issue:850,polygon:15,rateBps:200},{mode:'sandbox',target:1500,purchase:320})
  assert.equal(t.gross,1546)
  assert.equal(t.credit,2396)
  assert.equal(t.purchase,320)
  assert.throws(()=>terms({issue:850,polygon:15,rateBps:200},{mode:'sandbox',target:500,purchase:501}),{code:'bad_amount'})
})
