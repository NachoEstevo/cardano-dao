import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { createHash,generateKeyPairSync,privateDecrypt,publicEncrypt,randomBytes,sign } from 'node:crypto'
import { isoCBOR } from '@simplewebauthn/server/helpers'
import { server } from './server.js'
import { cardAccess } from './card-access.js'
import { planningDatabase } from '../db.js'

const host='cardo.example.org',origin='https://'+host

async function client(t,options={}) {
  const app=server({origin,...options})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(()=>app.close())
  const jar=new Map()
  return (path,data,extra={})=>new Promise((resolve,reject)=>{
    const headers={host,origin,'Content-Type':'application/json','X-Cardo-Client':'web',
      Cookie:[...jar].map(([k,v])=>k+'='+v).join('; '),...extra}
    const req=request({hostname:'127.0.0.1',port:app.address().port,path,headers,method:data?'POST':'GET'},res=>{
      let result=''
      for(const cookie of res.headers['set-cookie']??[]) {
        assert.match(cookie,/Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Strict/)
        const [key,value]=cookie.split(';')[0].split('=')
        jar.set(key,value)
      }
      res.setEncoding('utf8').on('data',chunk=>result+=chunk)
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,
        body:res.headers['content-type']?.includes('json')?JSON.parse(result):result}))
    })
    req.on('error',reject)
    req.end(data?JSON.stringify(data):undefined)
  })
}

test('Mainnet only, explicit public assets and redacted quote results',async t=>{
  const send=await client(t,{price:async amount=>{
    assert.equal(amount,2000)
    return {mode:'preview',asset:'USDT',network:'Polygon',output:'20',expiresAt:new Date(Date.now()+30000).toISOString(),
      maxAda:'45',minAda:'44',address:'must not escape'}
  }})
  for(const path of ['/','/app','/account.js','/app.js','/brand/cardo-symbol.svg','/media/valle.webp',
    '/tour.js','/home-tour.js','/screens/business-overview.jpg','/screens/personal-cards-mobile.jpg',
    '/passkeys.js','/decoder.js','/receive.js','/bech32.js','/bech32-license.txt','/checkout.css','/checkout.js','/team.css','/details.js']){
    const result=await send(path)
    assert.equal(result.status,200,path)
    assert.match(result.headers['content-security-policy'],/frame-ancestors 'none'/)
    if(path==='/'||path==='/app')assert.doesNotMatch(result.body,/preprod|testnet|sandbox|demo|localhost/i)
  }
  for(const path of ['/v1/trial','/api/../.env','/preview/preprod','/server.js','/payment','/platform/auth.js','/v1/passkey/start']){
    assert.equal((await send(path)).status,404,path)
  }
  assert.equal((await send('/',null,{host:'healthcheck.railway.app'})).status,403)
  assert.equal((await send('/api/price',{amount:'20'},{origin:'https://other.test'})).status,403)
  assert.equal((await send('/api/price',{amount:'1.005'})).status,422)
  const q=await send('/api/price',{amount:'20'})
  assert.equal(q.status,200)
  assert.equal(q.body.maxAda,'45')
  assert.equal(q.body.address,undefined)
  assert.equal((await send('/api/team',{name:'Other'})).status,401)
  assert.equal((await send('/api/card/view',{})).status,401)
  assert.equal((await send('/api/card/details',{})).status,401)
  assert.throws(()=>server({origin:'http://'+host}))
})

const sha=bytes=>createHash('sha256').update(bytes).digest()
const enc=bytes=>Buffer.from(bytes).toString('base64url')
const spki=key=>key.export({type:'spki',format:'der'}).toString('base64')

test('Only explicit owner access crosses the private card boundary',async t=>{
  const config={ownerHash:sha('owner').toString('hex'),internal:randomBytes(32).toString('hex')}
  assert.equal(cardAccess({}),undefined)
  assert.throws(()=>cardAccess({ownerHash:config.ownerHash}))
  const requests=[]
  let handle='stranger'
  const db={transaction:(_,fn)=>fn({one:async sql=>{
    if(sql.includes('FROM sessions'))return {person:'person'}
    if(sql.includes('FROM people'))return {handle}
    if(sql.includes('current_database'))return {ok:true}
    assert.fail(sql)
  }})}
  const cards=cardAccess(config,async(url,options)=>{
    requests.push({url,options})
    if(url.endsWith('/health'))return Response.json({status:'ok'})
    if(url.endsWith('/reset'))return Response.json({code:'hold',message:'Bearer '+config.internal},{status:409})
    return Response.json({revision:0,phase:'start',pricing:{issue:1000,secret:'omit'},signed:'omit',
      card:{tail:'1234',number:'omit'},secret:'omit',ciphertext:'omit'})
  })
  const send=await client(t,{db,cards})
  const headers={'X-Cardo-Person':'person',Cookie:'__Host-cardo=sample'}
  assert.equal((await send('/api/card/view',{},headers)).status,403)
  const reveal={publicKey:spki(generateKeyPairSync('rsa',{modulusLength:3072}).publicKey),revision:1}
  assert.equal((await send('/api/card/details',reveal,headers)).status,403)
  handle='owner'
  assert.equal((await send('/api/card/details',reveal,headers)).status,403)
  const invalid=[reveal.publicKey.slice(0,-1),reveal.publicKey.replace('=','_'),
    spki(generateKeyPairSync('rsa',{modulusLength:2048}).publicKey),randomBytes(422).toString('base64')]
  for(const publicKey of invalid){
    const challenge={action:'details',body:{...reveal,publicKey}}
    assert.equal((await send('/api/card/challenge',challenge,headers)).status,400)
  }
  assert.equal((await send('/api/card/view',{},{...headers,'X-Cardo-Person':'other'})).status,403)
  assert.equal((await send('/api/card/view',{actor:'other'},headers)).status,400)
  assert.equal((await send('/api/card/issue',{email:'x@example.org',route:'balance',revision:0},headers)).status,403)
  assert.equal(requests.length,0)
  const state=await send('/api/card/view',{},headers)
  assert.deepEqual(state.body,{revision:0,phase:'start',pricing:{issue:1000},card:{tail:'1234'}})
  const [{url,options}]=requests
  assert.equal(url,'http://cardo-issuer.railway.internal:8081/view')
  assert.equal(options.redirect,'error')
  assert.equal(options.headers.Authorization,'Bearer '+config.internal)
  assert.equal(options.headers['X-Owner-Hash'],config.ownerHash)
  assert.equal(options.headers.Cookie,undefined)
  assert.equal(options.body,'{}')
  const hold=await send('/api/card/reset',{revision:0},headers)
  assert.equal(hold.status,409)
  assert.equal(JSON.stringify(hold.body).includes(config.internal),false)
  assert.equal((await send('/health')).body.issuing,'private')
  const offline=await client(t,{db,cards:cardAccess(config,async()=>{throw Error()})})
  assert.equal((await offline('/health')).body.issuing,false)
  assert.equal((await offline('/api/card/view',{},headers)).status,503)
})

// A local software authenticator exercises actual WebAuthn signatures.
// The private key exists only during this test and never leaves this process.
if(process.env.CARDO_DISPOSABLE==='1' && !process.env.RAILWAY_PROJECT_ID)
test('Registration, logout and return with a signed passkey on isolated PostgreSQL',async t=>{
  const db=planningDatabase(process.env.CARDO_DB_PASSWORD)
  t.after(()=>db.close())
  const writes=[]
  let ownerAccess,detailsReply
  const cards={available:async()=>false,call:args=>ownerAccess.call(args)}
  const send=await client(t,{db,revision:'qa',cards})
  assert.equal((await send('/health',null,{host:'healthcheck.railway.app'})).status,200)
  const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
  const {x,y}=publicKey.export({format:'jwk'})
  const key=isoCBOR.encode(new Map([[1,2],[3,-7],[-1,1],[-2,Buffer.from(x,'base64url')],[-3,Buffer.from(y,'base64url')]]))
  const id=randomBytes(32)
  const credential={id:enc(id),rawId:enc(id),type:'public-key',clientExtensionResults:{}}
  const start=await send('/api/auth/start',{mode:'register',name:'Owner'})
  assert.equal(start.body.rp.id,host)
  const authData=Buffer.concat([sha(host),Buffer.from([69,0,0,0,0]),Buffer.alloc(16),Buffer.from([0,32]),id,key])
  const cdata=(op,challenge)=>Buffer.from(JSON.stringify({type:'webauthn.'+op,challenge,origin,crossOrigin:false}))
  const attestationObject=isoCBOR.encode(new Map([['fmt','none'],['authData',authData],['attStmt',new Map()]]))
  const signup={response:{...credential,response:{clientDataJSON:enc(cdata('create',start.body.challenge)),
    attestationObject:enc(attestationObject),transports:['internal']}}}
  const registered=await send('/api/auth/finish',signup)
  assert.equal(registered.status,200,registered.body.message)
  const {body:me}=await send('/api/me')
  assert.equal(me.spaces.length,1)
  const headers={'X-Cardo-Person':me.profile.id}
  const path='/api/spaces/'+me.spaces[0].id+'/'
  const initial=(await send(path+'view',{},headers)).body
  assert.equal(initial.spent,0)
  assert.equal(initial.cap,0)
  const write={...headers,'Idempotency-Key':randomBytes(16).toString('hex')}
  assert.equal((await send(path+'limit',{limit:'100'},write)).status,200)
  assert.equal((await send(path+'view',{},headers)).body.cap,10000)
  assert.equal((await send(path+'issue',{},headers)).status,404)
  assert.equal((await send('/api/logout',{},headers)).status,200)
  assert.equal((await send('/api/me')).status,401)
  const login=await send('/api/auth/start',{mode:'login'})
  const check=cdata('get',login.body.challenge)
  const authenticatorData=Buffer.concat([sha(host),Buffer.from([5,0,0,0,1])])
  const signature=sign('sha256',Buffer.concat([authenticatorData,sha(check)]),privateKey)
  const proof={response:{...credential,response:{clientDataJSON:enc(check),authenticatorData:enc(authenticatorData),
    signature:enc(signature),userHandle:start.body.user.id}}}
  assert.equal((await send('/api/auth/finish',proof)).status,200)
  assert.equal((await send('/api/me')).body.profile.id,me.profile.id)
  assert.equal((await send(path+'view',{},headers)).body.cap,10000)
  assert.equal((await send('/api/auth/finish',proof)).status,401)
  ownerAccess=cardAccess({ownerHash:sha(me.profile.handle).toString('hex'),internal:randomBytes(32).toString('hex')},
    async(url,options)=>{
      writes.push([url.split('/').at(-1),JSON.parse(options.body)])
      if(url.endsWith('/details'))return detailsReply()
      return Response.json({phase:'processing',revision:4,pricing:{available:0}})
    })
  const body={revision:3,route:'balance',amount:'10.00'}
  async function approval(counter,action='load',payload=body){
    const challenge=await send('/api/card/challenge',{action,body:payload},headers)
    assert.equal(challenge.status,200)
    const {nonce,optionsJSON}=challenge.body
    assert.equal(optionsJSON.userVerification,'required')
    assert.equal(optionsJSON.allowCredentials,undefined)
    const clientData=cdata('get',optionsJSON.challenge)
    const data=Buffer.concat([sha(host),Buffer.from([5,0,0,0,counter])])
    const sig=sign('sha256',Buffer.concat([data,sha(clientData)]),privateKey)
    return {nonce,response:{...credential,response:{clientDataJSON:enc(clientData),authenticatorData:enc(data),
      signature:enc(sig),userHandle:start.body.user.id}}}
  }
  const first=await approval(2)
  assert.equal((await send('/api/card/load',{...body,amount:'30.00',proof:first},headers)).status,403)
  assert.equal((await send('/api/card/load',{...body,proof:first},headers)).status,403)
  assert.equal(writes.length,0)
  const approved={...body,proof:await approval(3)}
  const result=await Promise.all([send('/api/card/load',approved,headers),send('/api/card/load',approved,headers)])
  assert.deepEqual(result.map(r=>r.status).sort(),[200,403])
  assert.deepEqual(writes,[['load',body]])

  const pair=generateKeyPairSync('rsa',{modulusLength:3072})
  const reveal={revision:4,publicKey:spki(pair.publicKey)}
  const revealProof=counter=>approval(counter,'details',reveal)
  const details=payload=>send('/api/card/details',payload,headers)
  const firstView=await revealProof(4)
  const other=spki(generateKeyPairSync('rsa',{modulusLength:3072}).publicKey)
  assert.equal((await details({...reveal,publicKey:other,proof:firstView})).status,403)
  assert.equal((await details({...reveal,proof:firstView})).status,403)
  assert.equal(writes.length,1)
  const sample=Buffer.from('private-fixture')
  const ciphertext=publicEncrypt({key:pair.publicKey,oaepHash:'sha256'},sample).toString('base64')
  detailsReply=()=>Response.json({ciphertext})
  const onceOnly={...reveal,proof:await revealProof(5)}
  const rendered=await details(onceOnly)
  assert.equal(rendered.status,200)
  assert.equal(rendered.headers['cache-control'],'no-store')
  assert.deepEqual(rendered.body,{ciphertext})
  assert.deepEqual(privateDecrypt({key:pair.privateKey,oaepHash:'sha256'},Buffer.from(rendered.body.ciphertext,'base64')),sample)
  assert.equal((await details(onceOnly)).status,403)
  assert.deepEqual(writes.slice(1),[['details',reveal]])
  for(const [counter,response] of [
    [6,()=>Response.json({ciphertext,plaintext:'private-fixture'})],
    [7,()=>Response.json({code:'private_fixture',message:'private-fixture'},{status:409})]
  ]){
    detailsReply=response
    const rejected=await details({...reveal,proof:await revealProof(counter)})
    assert.equal(rejected.status,503)
    assert.equal(rejected.body.code,'details_unavailable')
    assert.doesNotMatch(JSON.stringify(rejected.body),/private-fixture|ciphertext/)
  }
})
