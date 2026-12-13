import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { eventInbox, eventServer, notification } from '../issuer-events.js'

const secret=randomBytes(32).toString('hex')
const event={id:'evt_kado',created:Math.floor(Date.now()/1000),type:'card.transaction',
  data:{sandbox:true,card_id:'card_test_fixture',cardholder_email:'do-not-store@example.com',status:'pending'}}
function signed(e=event) {
  const raw=Buffer.from(JSON.stringify(e,null,2))
  return [raw,{'x-izipay-signature':createHmac('sha256',secret).update(raw).digest('hex'),
    'x-izipay-timestamp':String(e.created),'x-izipay-event':e.type},secret]
}
test('K16 K28 | A signed event cannot cross environments, change body, extend its age or include an OTP',()=>{
  const [raw,headers]=signed()
  const check=notification(...signed(),true)
  assert.doesNotMatch(JSON.stringify(check),/fixture|example|pending/)
  assert.throws(()=>notification(...signed(),false),{code:'wrong_issuer_environment'})
  assert.throws(()=>notification(Buffer.from(JSON.stringify(event)),headers,secret,true),{code:'invalid_signature'})
  assert.throws(()=>notification(raw,{...headers,'x-izipay-timestamp':'1'},secret,true))
  assert.throws(()=>notification(...signed(),true,Date.now()+14401000))
  assert.throws(()=>notification(...signed({...event,type:'card.otp'}),true))
  assert.throws(()=>notification(...signed({...event,data:{sandbox:true,card_id:'card_real'}}),true))
})
test('K16 K28 | Reject unsigned traffic and deduplicate by signed event ID before acknowledging delivery',async t=>{
  const db=new DatabaseSync(':memory:')
  const accept=eventInbox(db)
  const path='/hooks/izipay/'+randomBytes(16).toString('hex')
  let registered=false
  const server=eventServer({path,secret:()=>registered?secret:null,sandbox:true,accept})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close();db.close()})
  const origin='http://127.0.0.1:'+server.address().port
  const post=async e=>{
    const [body,headers]=signed(e)
    return (await fetch(origin+path,{method:'POST',body,headers})).status
  }
  assert.equal((await fetch(origin+'/')).status,404)
  assert.equal((await fetch(origin+path,{method:'POST'})).status,401)
  assert.equal(await post(event),503)
  registered=true
  assert.deepEqual(await Promise.all([post(event),post(event)]),[204,204])
  assert.equal(await post({...event,data:{...event.data,status:'success'}}),400)
  assert.equal(db.prepare('SELECT count(*) AS n FROM issuer_events').get().n,1)
})
