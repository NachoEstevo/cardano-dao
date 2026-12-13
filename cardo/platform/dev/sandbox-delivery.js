// Explicitly requested external integration test. Public ingress is limited
// to a standalone, signed, disposable webhook endpoint. No application routes.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { spawn } from 'node:child_process'
import { request as https } from 'node:https'
import { isIPv4 } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { issuerRequest } from '../issuer-http.js'
import { sandboxClient } from '../izipay.js'
import { eventServer, eventInbox, cardEvents } from '../issuer-events.js'
import { check } from '../errors.js'

// Some local resolvers cache NXDOMAIN for a new quick tunnel. Check the
// publicly advertised Cloudflare DNS record without changing system DNS.
// Keep the original hostname, SNI and normal certificate verification.
async function ingress(url) {
  const {hostname}=new URL(url)
  check(/^[a-z0-9-]+\.trycloudflare\.com$/.test(hostname),'bad_tunnel')
  const dns=await fetch('https://cloudflare-dns.com/dns-query?type=A&name='+hostname,
    {headers:{accept:'application/dns-json'},redirect:'error',signal:AbortSignal.timeout(5000)})
  const {Answer,Status}=await dns.json()
  const ip=Answer?.find(r=>r.type===1 && isIPv4(r.data))?.data
  if(!ip) return {error:'DNS '+Status}
  return new Promise(resolve=>{
    const req=https(url,{method:'POST',family:4,agent:false,signal:AbortSignal.timeout(5000),
      lookup:(name,options,callback)=>callback(null,ip,4)},res=>{
      res.resume()
      resolve({status:res.statusCode})
    })
    req.on('error',e=>resolve({error:e.code}))
    req.end()
  })
}

function tunnel(port) {
  const child=spawn('cloudflared',['tunnel','--no-autoupdate','--metrics','127.0.0.1:0',
    '--url','http://127.0.0.1:'+port],{windowsHide:true,stdio:['ignore','ignore','pipe'],
    env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,
      HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE}})
  let url,connected=false
  const ready=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Tunnel timeout')),45000)
    child.on('error',()=>{clearTimeout(timer);reject(Error('Tunnel unavailable'))})
    child.on('exit',()=>{clearTimeout(timer);reject(Error('Tunnel stopped'))})
    child.stderr.on('data',chunk=>{
      const line=chunk.toString()
      url??=line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i)?.[0]
      if(line.includes('Registered tunnel connection')) connected=true
      if(url && connected) { clearTimeout(timer); resolve(url) }
    })
  })
  return {ready,close:async()=>{
    if(child.pid && child.exitCode===null && !child.signalCode) {
      const done=once(child,'exit')
      child.kill()
      await done
    }
  }}
}

export async function withSandboxDelivery(auth,run,transport=fetch) {
  const api=sandboxClient(auth,transport)
  const verified=await api.account()
  check(verified.available!==null,'sandbox_required')
  const request=issuerRequest(auth,transport)
  const list=async()=>{
    const data=await request('GET','/api/v1/webhooks')
    check(Array.isArray(data.webhooks),'webhook_list')
    return data.webhooks.map(h=>{
      check([false,true,0,1,'0','1'].includes(h.is_active),'webhook_state')
      return {...h,is_active:[true,1,'1'].includes(h.is_active)}
    })
  }
  const prior=await list()
  const path='/hooks/izipay/'+randomBytes(20).toString('hex')
  const db=new DatabaseSync(':memory:')
  const insert=eventInbox(db)
  const received=[]
  let secret,endpoint,link
  const app=eventServer({path,sandbox:true,secret:()=>secret,accept:event=>{
    if(insert(event)) received.push(event)
  }})
  app.on('request',(req,res)=>{
    if(req.url===path) res.on('finish',()=>console.log('Webhook HTTP',res.statusCode))
  })
  try {
    app.listen(0,'127.0.0.1')
    await once(app,'listening')
    link=tunnel(app.address().port)
    const url=await link.ready+path
    // Check ingress AND rejection of unsigned requests before registration.
    let reachable=false,last=''
    // The tunnel connection can precede public DNS propagation and negative
    // caches by more than a minute. Never register a URL based on logs alone.
    for(let i=0;i<60 && !reachable;i++) {
      const r=await ingress(url).catch(error=>({error:error.cause?.code??error.name}))
      reachable=r?.status===401
      if(!reachable) {
        const reason=String(r.status??r.error)
        if(last!==reason) console.log('Checking webhook ingress:',reason)
        last=reason
        await delay(1500)
      }
    }
    check(reachable,'webhook_unreachable')
    endpoint=url
    const hook=await request('POST','/api/v1/webhooks',{url,events:cardEvents},randomUUID())
    check(typeof hook.signing_secret==='string' && hook.signing_secret.length>=16,'webhook_secret')
    secret=hook.signing_secret
    const matches=(await list()).filter(h=>h.url===url && h.is_active)
    check(matches.length===1 && String(matches[0].id)===String(hook.webhook_id) &&
      matches[0].events.length===cardEvents.length && cardEvents.every(e=>matches[0].events.includes(e)),'webhook_scope')
    let target
    const result=await run({...api,issue:async reference=>{
      const issued=await api.issue(reference)
      target=createHash('sha256').update(issued.card).digest('hex')
      return issued
    }})
    const matched=()=>received.filter(e=>e.card===target).map(e=>e.type)
    for(let i=0;target && i<80 && !['card.transaction','topup.completed','card.issued'].every(e=>matched().includes(e));i++) await delay(1000)
    return {result,received:matched()}
  } finally {
    try {
      if(endpoint) {
        const current=await list()
        const owned=current.filter(h=>h.url===endpoint && h.is_active && !prior.some(p=>p.id===h.id))
        for(const item of owned) {
          check(/^[1-9]\d{0,14}$/.test(String(item.id)),'webhook_id')
          await request('DELETE','/api/v1/webhooks/'+item.id)
        }
        check(!(await list()).some(h=>h.url===endpoint && h.is_active),'webhook_still_active')
        console.log('Temporary endpoint disabled. Signed events:',received.map(e=>e.type).join(', ')||'none')
      }
    } catch {
      check(false,'webhook_cleanup','Verify the temporary endpoint is disabled in the sandbox.')
    } finally {
      secret=null
      app.close()
      app.closeAllConnections()
      db.close()
      await link?.close()
    }
  }
}
