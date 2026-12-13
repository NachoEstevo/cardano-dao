import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { dirname, join, basename } from 'node:path'
import { realpath, rm, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { liveIssuer, validatePolicy } from '../personal/issuer.js'
import { journal } from '../personal/journal.js'

const policy={mode:'live',account:'Private fixture',email:'user@example.org',agreementRef:'ref-123',
  fundingRef:'ref-456',owner:'addr1v8wfpcg4qfhmnzprzysj6j9c53u5j56j8rvhyjp08s53s6g07rfjm',
  recipient:'0x'+'ab'.repeat(20),minimumDeposit:500,depositFee:10,maxDeposit:2100,maxLovelace:250000000,
  acceptsNearSolver:true,exclusiveAccount:true,rail:'USDT_POLYGON_ISSUING_BALANCE'}
const auth=()=>({key:'izpk_live_'+randomUUID(),secret:'izps_'+randomUUID()})
const price={visa_us_issue_usd:10,visa_issue_usd:10,visa_topup_commission_pct:3,
  topup_network_fee_by_network:{polygon:0.10}}
const account={company_name:policy.account,account_balance:{balance_usd:0},cards_stats:{total:0},
  limits:{cards_remaining_today:1},pricing:price}

test('K09 K28 K54 | Only a dedicated account with explicit funding terms and consistent prices can start',async()=>{
  for(const changes of [{mode:'sandbox'},{rail:'GATEWAY'},{acceptsNearSolver:false},{exclusiveAccount:false},
    {agreementRef:''},{fundingRef:null},{recipient:'0x'+'0'.repeat(40)},{owner:'other'},{maxLovelace:0}])
    assert.throws(()=>validatePolicy({...policy,...changes}))
  const credentials=auth()
  assert.throws(()=>liveIssuer({...credentials,key:credentials.key.replace('live','test')},policy),{code:'live_key'})
  for(const changes of [{sandbox:true},{account_balance:{sandbox:true,balance_usd:0}},{company_name:'other'},
    {cards_stats:{total:3}},{pricing:{...price,visa_us_issue_usd:13}}]) {
    const api=liveIssuer(auth(),policy,async()=>Response.json({success:true,data:{...account,...changes}}))
    await assert.rejects(api.account())
  }
})

test('K09 K28 | The operator adapter uses masked lists, ties charges to one ref and never fetches card details or OTP',async()=>{
  const ref=randomUUID()
  const id='card_fixture'
  const seen=[]
  const approved={card_id:id,client_card_ref:ref,cardholder_email:policy.email,
    issue_status:'paid_pending_issue',brand:'visa',number_prefix:'4746',card_type:'visa_us',
    price_paid_usd:10,funded_from:'balance'}
  const item={...approved,payment_status:'paid',issue_status:'issued',last4:'4567',is_frozen:false,
    pending_topup:0,balance:0}
  const receipt={card_id:id,topup_id:'BAL_fixture',status:'credited',amount_usd:10.42,
    amount_on_card:10.01,funded_from:'balance'}
  const api=liveIssuer(auth(),policy,async(url,options)=>{
    assert.equal(new URL(url).origin,'https://izipay.me')
    const path=new URL(url).pathname.slice(8)
    seen.push(path)
    const ok=data=>Response.json({success:true,data})
    if(path==='balance') return ok(account)
    if(path==='cards/issue') {
      assert.deepEqual(JSON.parse(options.body),{cardholder_email:policy.email,card_type:'visa_online',
        client_card_ref:ref,pay_currency:'balance'})
      return ok(approved)
    }
    if(path==='cards') return ok({cards:[item],total:1})
    if(path==='cards/'+id+'/topup') {
      assert.deepEqual(JSON.parse(options.body),{amount:10.42,pay_currency:'balance',network:'polygon'})
      return ok(receipt)
    }
    if(path==='topups/BAL_fixture') return ok(receipt)
    if(path==='cards/'+id+'/transactions') return ok({card_id:id,pagination:{total:2},transactions:[
      {id:'charge',type:'purchase',status:'PENDING',currency:'USD',amount:-6.50,is_credit:false,merchant:'Shop'},
      {id:'BAL_fixture',type:'topup',status:'SUCCESS',currency:'USD',amount:10.01,is_credit:true}
    ]})
    throw Error('Forbidden path')
  })
  assert.equal((await api.account()).available,0)
  assert.deepEqual(await api.issue(ref,1000),{card:id})
  assert.deepEqual(await api.findCard(ref),{card:id,available:0,tail:'4567'})
  await assert.rejects(api.topup(id,1042,'direct',ref),{code:'unsupported_route'})
  await assert.rejects(api.topup('card_test_any',1042,'balance',ref),{code:'wrong_card'})
  const topup=await api.topup(id,1042,'balance',ref+'_t')
  assert.deepEqual(await api.lookup(topup.id,id),topup)
  const [purchase]=await api.history(id)
  assert.equal(purchase.amount,650)
  assert.equal(purchase.status,'PENDING')
  assert.equal(api.purchase,undefined)
  assert.deepEqual(seen,['balance','cards/issue','cards','cards/card_fixture/topup','topups/BAL_fixture',
    'cards/card_fixture/transactions'])
})

test('K17 K28 | A second process cannot overwrite an earlier intent or reopen the same journal in another mode',async t=>{
  const base=await realpath(tmpdir())
  const dir=await mkdtemp(join(base,'kado-personal-'))
  const file=join(dir,'journal.sqlite')
  t.after(async()=>{
    const path=await realpath(dir)
    assert.equal(dirname(path),base)
    assert.match(basename(path),/^kado-personal-[a-z0-9]{6}$/i)
    await rm(path,{recursive:true})
  })
  const first=journal(file,policy)
  const second=journal(file,policy)
  try {
    const before=second.current()
    first.save(first.current(),{phase:'loading'})
    assert.throws(()=>second.save(before,{phase:'issued'}),{code:'stale_view'})
    assert.equal(second.current().phase,'loading')
  } finally { first.close();second.close() }
  assert.throws(()=>journal(file,{...policy,mode:'sandbox'}),/Account or environment changed/)
  const recovered=journal(file,policy)
  try { assert.equal(recovered.current().phase,'loading') } finally { recovered.close() }
})
