import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import { mkdtempSync,readFileSync,rmdirSync,unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { privateStore } from './private-store.js'
import { privateServer } from './private-http.js'
import { purchase } from './purchase.js'

const secret=()=>randomBytes(32).toString('hex')

test('Encrypted order survives restart, enforces revision and fails closed on tampering',t=>{
  const dir=mkdtempSync(join(tmpdir(),'cardo-journal-'))
  const file=join(dir,'orders.sqlite')
  t.after(()=>{unlinkSync(file);rmdirSync(dir)})
  const scope={owner:secret(),company:'Test',network:'Mainnet'}
  const key=secret()
  function withStore(fn,password=key) {
    const store=privateStore(file,scope,password)
    try{return fn(store)}finally{store.close()}
  }
  const order=withStore(store=>{
    const initial=store.current()
    assert.deepEqual(initial,{phase:'start',revision:0})
    const result=store.save(initial,{phase:'invoice',email:'holder@example.org',invoice:{paymentId:secret()}})
    assert.throws(()=>store.save(initial,{phase:'start'}),{code:'stale_view'})
    return result
  })
  const raw=readFileSync(file)
  for(const field of [key,order.email,order.invoice.paymentId])assert.equal(raw.includes(field),false)
  assert.throws(()=>privateStore(file,{...scope,owner:secret()},key))
  assert.throws(()=>withStore(store=>store.current(),secret()))
  withStore(store=>{
    assert.deepEqual(store.current(),order)
    assert.equal(store.save(order,{phase:'submitted'}).revision,2)
  })
  assert.deepEqual(withStore(store=>store.current()),{...order,phase:'submitted',revision:2})

  // Change only this disposable file. A valid ciphertext cannot authorize
  // a different revision, including an apparent empty initial journal.
  function replace(revision,mutate=false){
    const sqlite=new DatabaseSync(file)
    try{
      const row=sqlite.prepare('SELECT body FROM personal_order WHERE id=1').get()
      const {box}=JSON.parse(row.body)
      const encrypted=Buffer.from(box,'base64')
      if(mutate)encrypted[encrypted.length-1]^=1
      sqlite.prepare('UPDATE personal_order SET revision=?,body=? WHERE id=1')
        .run(revision,JSON.stringify({box:encrypted.toString('base64')}))
    }finally{sqlite.close()}
  }
  for(const revision of [1,0]){
    replace(revision)
    assert.throws(()=>withStore(store=>store.current()))
  }
  replace(2,true)
  assert.throws(()=>withStore(store=>store.current()))
})

test('Private HTTP gates checkout by method, path, service token and operator binding',async t=>{
  const owner=secret(),token=secret()
  const calls=[]
  const card={cardId:'private-id',tail:'1234',available:600,frozen:false}
  const store=privateStore(':memory:',{owner},secret())
  t.after(()=>store.close())
  store.save(store.current(),{phase:'active',cardId:card.cardId,card,receipt:{value:'private-receipt'},
    email:'holder@example.org',ref:'private-ref'})
  const issuer={
    account:async()=>({issue:1000,available:0}),
    details:async(s,key)=>{
      assert.equal(s.cardId,card.cardId)
      assert.equal(key,'browser')
      return {ciphertext:'A'.repeat(512),extra:'private-invalid'}
    },
    card:async()=>card,
    history:async()=>[]
  }
  const checkout=purchase({store,issuer})
  const execute=async(action,body)=>{
    calls.push({action,body})
    if(!['view','details'].includes(action))throw Error('private-failure')
    return checkout(action,body)
  }
  assert.throws(()=>privateServer({execute,token:'',owner}))
  const server=privateServer({token,owner,execute,revision:'local'})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const origin='http://127.0.0.1:'+server.address().port
  const headers={Authorization:'Bearer '+token,'X-Owner-Hash':owner,'Content-Type':'application/json'}
  async function call(path,status,method='POST',fields=headers,body='{}'){
    const response=await fetch(origin+path,{method,headers:fields,body:method==='GET'?undefined:body})
    assert.equal(response.status,status,path)
    assert.equal(response.headers.get('cache-control'),'no-store')
    const raw=await response.text()
    for(const value of [owner,token,'private-','holder@example.org'])assert.equal(raw.includes(value),false)
    return JSON.parse(raw)
  }
  assert.deepEqual(await call('/health',200,'GET',{}),{status:'ok',revision:'local'})
  await call('/capacity',403,'GET',{})
  assert.deepEqual(await call('/capacity',200,'GET'),{accepting:false})
  await call('/view',403,'POST',{})
  await call('/customer/view',403,'POST',headers)
  await call('/customer/view',403,'POST',{...headers,'X-Cardo-Subject':secret()})
  await call('/view',403,'POST',{...headers,'X-Cardo-Subject':secret()})
  await call('/issue',403,'POST',{...headers,Authorization:'Bearer '+secret()})
  await call('/load',403,'POST',{...headers,'X-Owner-Hash':secret()})
  await call('/view',404,'GET')
  await call('/issue',404,'PUT')
  await call('/view?card=1',404)
  await call('/unknown',404)
  await call('/issue',415,'POST',{...headers,'Content-Type':'text/plain'})
  await call('/issue',400,'POST',headers,'[]')
  assert.equal(calls.length,0)
  const result=await call('/view',200)
  assert.deepEqual(result.card,{tail:card.tail,available:600,frozen:false})
  assert.deepEqual(calls,[{action:'view',body:{}}])
  const body={revision:1,publicKey:'browser'}
  await call('/details',403,'POST',{},JSON.stringify(body))
  await call('/details',409,'POST',headers,JSON.stringify({...body,revision:0}))
  await call('/details',409,'POST',headers,JSON.stringify({...body,cardId:'other'}))
  assert.deepEqual(await call('/details',200,'POST',headers,JSON.stringify(body)),{ciphertext:'A'.repeat(512)})
  assert.equal(store.current().revision,1)
  assert.equal((await call('/reset',503)).code,'internal')
})
