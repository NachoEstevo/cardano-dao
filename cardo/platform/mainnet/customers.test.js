import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,readdirSync,rmdirSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {customerOrders} from './customers.js'

const id=()=>randomBytes(32).toString('hex')
const request=email=>({email,route:'polygon',revision:0,termsAccepted:true})
const rates={available:12500,issue:1000,canIssue:true,rateBps:250,polygon:10}

test('An inactive customer service rejects reads and writes before calling the issuer',async()=>{
  const cfg={dir:tmpdir(),owner:id(),company:'Fixture',key:id(),limit:0}
  for(const limit of [undefined,NaN,1.2,6,-1])assert.throws(()=>customerOrders({...cfg,limit}))
  const {execute}=customerOrders(cfg)
  for(const action of ['view','issue','details','reset','load','prepare','seal'])
    await assert.rejects(execute(id(),action,request('a@example.org')),{code:'forbidden'})
})

test('Customer slots and receipts are isolated across concurrent issuance, restart and quota exhaustion',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'cardo-customer-'))
  const owner=id(),a=id(),b=id(),third=id()
  const emails=['a@example.org','b@example.org']
  const files=()=>readdirSync(dir)
  const calls=[]
  const setup=()=>customerOrders({dir,limit:2,owner,company:'Fixture',key,pricing:async()=>rates,
    create:store=>({
      account:async()=>rates,
      async issue({email,route}){
        assert.equal(route,'direct')
        calls.push(email)
        await new Promise(resolve=>setImmediate(resolve))
        const index=emails.indexOf(email)
        const s=store.current()
        assert.equal(s.email,email)
        assert.ok(s.acceptedAt)
        const cardId='card_private_'+index
        store.save(s,{receipt:{card_id:cardId}})
        return {cardId,invoice:{units:10000000,recipient:'0x'+String(index+1).repeat(40),expires:Date.now()+3600000}}
      },
      issueState:async s=>{
        assert.equal(s.receipt.card_id,s.cardId)
        const index=emails.indexOf(s.email)
        assert.equal(s.cardId,'card_private_'+index)
        return {status:'issued',card:{cardId:s.cardId,tail:String(1000+index),available:index+1,frozen:false}}
      },
      details:async s=>({ciphertext:'encrypted-for-'+s.card.tail}),
      history:async()=>[],card:async s=>s.card
    })})
  const key=id()
  let service=setup()
  t.after(()=>{
    service.close()
    for(const subject of [a,b]){
      const file='customer-'+subject+'.sqlite'
      if(files().includes(file))unlinkSync(join(dir,file))
    }
    rmdirSync(dir)
  })
  const call=(...args)=>service.execute(...args)
  assert.equal(service.accepting(),true)
  for(const subject of [owner,'../../operator','','z'.repeat(64)])await assert.rejects(call(subject,'view',{}))
  const start=await call(a,'view',{})
  assert.equal(start.pricing.available,0)
  assert.equal(start.pricing.canIssue,true)
  assert.equal(rates.available,12500)
  for(const change of [{route:'balance'},{termsAccepted:false},{email:'a/@example.org'},{revision:1}])
    await assert.rejects(call(a,'issue',{...request(emails[0]),...change}))
  assert.deepEqual(files(),[])
  const result=await Promise.all([call(a,'issue',request(emails[0])),call(b,'issue',request(emails[1])),
    assert.rejects(call(third,'issue',request('third@example.org')),{code:'issue_limit'})])
  assert.equal(files().length,2)
  assert.equal(service.accepting(),false)
  assert.notEqual(result[0].invoice.recipient,result[1].invoice.recipient)
  assert.deepEqual(calls.sort(),emails)
  service.close()
  service=setup()
  assert.equal(service.accepting(),false)
  assert.equal((await call(third,'view',{})).pricing.canIssue,false)
  for(const [i,subject] of [a,b].entries()){
    const view=await call(subject,'view',{})
    assert.equal(view.pricing.available,0)
    assert.equal(view.card.available,i+1)
    assert.equal(view.card.tail,String(1000+i))
    assert.doesNotMatch(JSON.stringify(view),/example.org|private_|12500/)
    const revision=view.revision
    await assert.rejects(call(subject,'load',{amount:'10',route:'balance',revision}),{code:'forbidden'})
    assert.deepEqual(await call(subject,'details',{publicKey:'example',revision}),{ciphertext:'encrypted-for-'+view.card.tail})
  }
})
