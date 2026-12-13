import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
import { test } from 'node:test'

// Deliberately target an isolated local Compose project, never a remote service.
const origin='https://cards.test'
const port=Number(process.env.CARDO_PORT || 4192)
function call(path,{user,body,host='cards.test',from=origin}={}) {
  const headers={host,'X-Kado-Client':'cards'}
  if (body) Object.assign(headers,{'Content-Type':'application/json',Origin:from,'Idempotency-Key':randomUUID()})
  if (user) Object.assign(headers,{Cookie:user.cookie,'X-Kado-Actor':user.actor})
  return new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port,path,method:body?'POST':'GET',headers,
      signal:AbortSignal.timeout(30000)},res=>{
      let data=''
      res.setEncoding('utf8').on('data',s=>data+=s)
      res.on('error',reject)
      res.on('end',()=>resolve({data,status:res.statusCode,headers:res.headers}))
    })
    req.on('error',reject)
    req.end(body && JSON.stringify(body))
  })
}

async function visitor() {
  const res=await call('/v1/trial',{body:{}})
  assert.equal(res.status,201)
  const session=res.headers['set-cookie'][0]
  assert.ok(session.startsWith('__Host-kado_session='))
  for (const option of ['Secure','HttpOnly','SameSite=Strict','Path=/']) assert.ok(session.includes(option))
  const user={cookie:session.split(';')[0],actor:''}
  const me=await call('/v1/me',{user})
  assert.equal(me.status,200)
  const {profile,spaces}=JSON.parse(me.data)
  assert.equal(profile.demo,true)
  assert.deepEqual([...new Set(spaces.map(s=>s.kind))].sort(),['company','personal'])
  return {...user,actor:profile.id,company:spaces.find(s=>s.kind==='company').id}
}

test('the hosted trial starts with isolated sessions, workspace checks and working logout',async()=>{
  const health=await call('/health')
  assert.equal(health.status,200)
  assert.deepEqual(JSON.parse(health.data),{mode:'trial',network:'emulator',funds:'simulated'})
  assert.equal((await call('/',{host:'other.test'})).status,403)
  assert.equal((await call('/v1/trial',{body:{},from:'https://other.test'})).status,403)
  assert.match((await call('/')).data,/data-open-app/)
  assert.match((await call('/app')).data,/src="\/app.js"/)
  assert.equal((await call('/routes.js')).status,200)
  assert.match((await call('/preview/')).data,/id="personal-estimate"/)
  assert.equal(JSON.parse((await call('/preview/health')).data).wallet,false)
  const a=await visitor(), b=await visitor()
  assert.notEqual(a.company,b.company)
  const path='/v1/workspaces/'+a.company+'/overview'
  const overview=await call(path,{user:a})
  assert.equal(overview.status,200)
  assert.equal(JSON.parse(overview.data).space.id,a.company)
  assert.equal((await call(path,{user:b})).status,404)
  for (const user of [a,b]) {
    assert.equal((await call('/v1/logout',{user,body:{}})).status,200)
    assert.equal((await call('/v1/me',{user})).status,401)
  }
})
