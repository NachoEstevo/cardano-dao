// Public, non-custodial checks only. No user session, account or order.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { screenFiles } from '../platform/mainnet/screens.js'

const origin='https://cardo-web-production.up.railway.app'
const revision=await readFile(join(process.argv[2],'revision.txt'),'utf8')
assert.match(revision,/^[a-f0-9]{64}$/)

async function check(path,status=200,body) {
  const res=await fetch(origin+path,{
    method:body?'POST':'GET',headers:{origin,'X-Cardo-Client':'web','Content-Type':'application/json'},
    body:body?JSON.stringify(body):undefined,credentials:'omit',redirect:'error',signal:AbortSignal.timeout(20000)
  })
  assert.equal(res.status,status,path)
  assert.match(res.headers.get('content-security-policy')??'',/frame-ancestors 'none'/)
  return res.headers.get('content-type').startsWith('application/json')?res.json():res.text()
}

assert.deepEqual(await check('/health'),{status:'ok',network:'Mainnet',issuing:'private',transfers:'wallet',revision})
for(const site of process.argv.includes('--brand')?[origin,'https://cardo.cash','https://www.cardo.cash']:[origin]){
  for(const [file,mime] of [['favicon.svg','image/svg+xml'],['favicon.ico','image/x-icon'],['apple-touch-icon.png','image/png']]){
    const res=await fetch(site+'/'+file,{redirect:'error',signal:AbortSignal.timeout(10000)})
    assert.equal(res.status,200,file)
    assert.equal(res.headers.get('content-type'),mime)
    const expected=await readFile(join(process.argv[2],'landing/a-sala-oscura/public/brand',file))
    assert.ok(expected.equals(Buffer.from(await res.arrayBuffer())),file)
  }
}
if(process.argv.includes('--brand')){
  const landing='https://cardo.cash',www='https://www.cardo.cash'
  for(const [url,status,location] of [[landing+'/',200],[www+'/',200],
    [landing+'/app?extra=drop',302,origin+'/app'],[www+'/app',302,origin+'/app'],
    [landing+'/api/me',403],[landing+'/app.js',403]]){
    const res=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(15000)})
    assert.equal(res.status,status,url)
    assert.equal(res.headers.get('set-cookie'),null,url)
    assert.equal(res.headers.get('location'),location??null,url)
    if(status===200)assert.ok(await res.text()===await readFile(join(process.argv[2],'platform/mainnet/web/home.html'),'utf8'))
  }
  console.log('Verified HTTPS landing, www, passkey redirects and API separation')
}
for(const [path,file] of [['/','home.html'],['/app','index.html'],['/app.js','app.js'],
    ['/account.js','account.js'],['/app.css','style.css'],['/receive.js','receive.js'],
    ['/checkout.js','checkout.js'],['/checkout.css','checkout.css'],['/team.css','team.css'],['/details.js','details.js'],
    ['/home-tour.js','home-tour.js'],['/explore.js','explore.js']]){
  const source=await check(path)
  assert.equal(source===await readFile(join(process.argv[2],'platform/mainnet/web',file),'utf8'),true,path)
  assert.doesNotMatch(source,/preprod|testnet|sandbox|localhost/i)
}
for(const url of ['/rates.js','/tour.js','/decoder.js','/wallet.js','/ui.js','/icons.js','/passkeys.js','/bech32.js','/bech32-license.txt']){
  assert.ok((await check(url)).length>100,url)
}
assert.equal(screenFiles.length,24)
for(let i=0;i<screenFiles.length;i+=6)await Promise.all(screenFiles.slice(i,i+6).map(async file=>{
  const res=await fetch(origin+'/'+file,{redirect:'error',signal:AbortSignal.timeout(15000)})
  assert.equal(res.headers.get('content-type'),'image/jpeg')
  const local=await readFile(join(process.argv[2],'landing/a-sala-oscura/public',file))
  assert.ok(local.equals(Buffer.from(await res.arrayBuffer())),file)
}))
await check('/api/me',401)
assert.deepEqual(await check('/api/card/access'),{issuing:process.argv.includes('--public-issuing')})
await check('/api/card/issue',401,{})
await check('/api/card/view',401,{})
await check('/api/card/details',401,{})
await check('/v1/trial',404)
await check('/preview/preprod',404)
const tip=await check('/api/tip')
assert.equal(tip.network,'Mainnet')
assert.ok(tip.block>0 && Math.abs(Date.now()-tip.time*1000)<195000)
const quote=await check('/api/price',200,{amount:'20'})
assert.deepEqual(Object.keys(quote).sort(),['expiresAt','maxAda','minAda','output'])
assert.equal(quote.output,'20')
assert.ok(Date.parse(quote.expiresAt)>Date.now() && Number(quote.minAda)>0 && Number(quote.maxAda)>=Number(quote.minAda))
console.log('Public release verified',revision,'Mainnet block',tip.block,'signed 20 USDT estimate',quote.maxAda,'ADA')
