import { createHmac } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { check, Problem } from './errors.js'

// IZIPAY accepts each signature once. Two identical reads in the same
// second would generate the same signature, including during cleanup.
const signatures=new Map()
async function sign(secret,method,path,body) {
  for(;;) {
    const now=Date.now(),second=Math.floor(now/1000)
    const signature=createHmac('sha256',secret).update([second,method,path,body].join('\n')).digest('hex')
    for(const [key,time] of signatures) if(time<second) signatures.delete(key)
    if(!signatures.has(signature)) {
      signatures.set(signature,second)
      return {'X-Timestamp':String(second),'X-Signature':signature}
    }
    await delay(1001-now%1000)
  }
}

// Shared wire format only. Key class, allowed operations and receipt validation
// belong to the separate sandbox and live clients. Never return an HTTP error
// body: it can include the request, a card number, a secret or a payment URL.
export function issuerRequest({key,secret},transport=fetch) {
  check(typeof secret==='string' && /^izps_[a-zA-Z0-9_-]{8,200}$/.test(secret),'issuer_credentials')
  return async function request(method,path,payload,reference) {
    check(/^\/api\/v1\/[a-zA-Z0-9_/-]+(?:\?[a-z0-9_=&]+)?$/.test(path),'invalid_path')
    const body=payload?JSON.stringify(payload):''
    const headers={Authorization:'Bearer '+key,...await sign(secret,method,path,body)}
    if(method==='POST') {
      check(typeof reference==='string' && /^[a-zA-Z0-9_-]{12,96}$/.test(reference),'operation_required')
      headers['Content-Type']='application/json'
      headers['X-Idempotency-Key']=reference
    }
    let response
    try {
      const r=await transport('https://izipay.me'+path,{method,headers,body:body||undefined,
        redirect:'error',signal:AbortSignal.timeout(10000)})
      if(!r.ok || r.status===202) throw Error()
      const raw=[]
      let size=0
      for await(const chunk of r.body) {
        size+=chunk.length
        if(size>256*1024) throw Error()
        raw.push(chunk)
      }
      response=JSON.parse(Buffer.concat(raw))
      if(response.success!==true || !response.data || typeof response.data!=='object') throw Error()
    } catch {
      throw new Problem(503,'issuer_uncertain','Check the existing operation before attempting anything else.')
    }
    return response.data
  }
}
