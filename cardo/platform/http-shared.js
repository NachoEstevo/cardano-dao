import { check } from './errors.js'

export function reply(res,data,status=200,type='application/json; charset=utf-8') {
  res.writeHead(status,{'Content-Type':type})
  res.end(type.startsWith('application/json') ? JSON.stringify(data) : data)
}

export async function json(req,limit) {
  check(req.headers['content-type']?.split(';')[0]==='application/json','content_type',undefined,415)
  const buffers=[]
  let size=0
  for await(const part of req) {
    size+=part.length
    check(size<=limit,'too_large','The request is too large.',413)
    buffers.push(part)
  }
  let value
  try { value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(buffers))) } catch {}
  check(value && typeof value==='object' && !Array.isArray(value),'bad_request','Invalid request.',400)
  return value
}

export function cookie(req,key) {
  return req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith(key+'='))?.slice(key.length+1)
}
export function setCookie(res,key,value,age=28800) {
  res.appendHeader('Set-Cookie',key+'='+value+'; Path=/; Max-Age='+age+'; HttpOnly; Secure; SameSite=Strict')
}

export function limitCalls() {
  const hits=new Map()
  return (key,limit)=>{
    const now=Date.now()
    for (const [k,t] of hits) if(t.until<now) hits.delete(k)
    const count=hits.get(key) ?? {value:0,until:now+60000}
    hits.set(key,count)
    check(++count.value<=limit,'slow_down','Try again in a minute.',429)
  }
}
