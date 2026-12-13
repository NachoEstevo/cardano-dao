import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { timingSafeEqual } from 'node:crypto'
import { Problem, check, allowed } from '../errors.js'

const shared=new Map([
  ['/personal.css','./web/personal.css'],
  ['/ui.js','../web/ui.js'],['/style.css','../web/style.css'],['/icons.js','../../web/icons.js'],
  ['/symbol.svg','../../landing/a-sala-oscura/public/brand/cardo-symbol.svg'],
  ...['cardo.css','cardo-card.js','fonts/chivo-latin.woff2'].map(name=>['/'+name,'../../landing/a-sala-oscura/public/'+name])
])
const types={js:'text/javascript',css:'text/css',html:'text/html',woff2:'font/woff2',webp:'image/webp',svg:'image/svg+xml'}

async function body(req) {
  check(req.headers['content-type']==='application/json','bad_request',undefined,415)
  const chunks=[]
  let size=0
  for await(const part of req) {
    check((size+=part.length)<=512*1024,'too_large',undefined,413)
    chunks.push(part)
  }
  let value
  try { value=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks))) } catch {}
  check(value && typeof value==='object' && !Array.isArray(value),'bad_request',undefined,400)
  const extra=value.op==='sign'?['id','witness']:value.op==='review'?['networkId','utxos','owner']:[]
  check(['review','discard','sign','check','issue','load','purchase'].includes(value.op) &&
    Number.isSafeInteger(value.revision) &&
    Object.keys(value).every(k=>['op','revision',...extra].includes(k)),'bad_request',undefined,400)
  return value
}

// An operator process, never a public web or webhook listener. Even local
// calls to financial routes require the capability in the user's home folder.
export function personalServer(flow,mode,token) {
  check(['preview','sandbox'].includes(mode) &&
    (mode==='preview' || typeof token==='string' && /^[a-f0-9]{64}$/.test(token)),'invalid_access')
  const files=new Map(shared)
  if(mode==='preview') {
    files.set('/','./web/preview.html')
    files.set('/preview.js','./web/preview.js')
  } else {
    files.set('/','./web/index.html')
    files.set('/personal.js','./web/personal.js')
  }
  let since=0,count=0,writing=false
  const app=createServer({requestTimeout:15000,headersTimeout:8000,maxHeaderSize:8192},async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; connect-src 'self'")
    const reply=(code,data)=>res.writeHead(code,{'Content-Type':'application/json'}).end(JSON.stringify(data))
    try {
      const host='localhost:'+app.address().port
      allowed(req.headers.host===host && req.socket.remoteAddress==='127.0.0.1')
      const post=req.method==='POST'
      check(post || req.method==='GET','wrong_method',undefined,405)
      if(!post && files.has(req.url)) {
        const path=files.get(req.url)
        const asset=await readFile(new URL(path,import.meta.url))
        return res.writeHead(200,{'Content-Type':types[path.split('.').pop()]}).end(asset)
      }
      if(!post && req.url==='/health') return reply(200,{mode,preprod:!!flow.inspect})
      const [path,query]=req.url.split('?',2)
      const inspect=mode==='preview' && flow.inspect && req.url==='/preprod'
      const example=mode==='preview' && flow.example && req.url==='/example'
      check(inspect || example || path==='/session' && (query===undefined || mode==='preview'),'not_found',undefined,404)
      allowed(req.headers['x-kado-client']==='personal' && (!post || req.headers.origin==='http://'+host) &&
        (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site']==='same-origin'))
      if(mode!=='preview') {
        const key=req.headers.authorization
        check(typeof key==='string' && /^Bearer [a-f0-9]{64}$/.test(key) &&
          timingSafeEqual(Buffer.from(key.slice(7)),Buffer.from(token)),'locked','Open your private Cardo shortcut.',401)
      } else allowed(inspect || !post)
      if(Date.now()-since>=60000) { since=Date.now(); count=0 }
      check(++count<=24,'slow_down','Wait a minute before checking again.',429)
      if(example) return reply(200,flow.example())
      if(inspect) {
        const input=post?await body(req):null
        check(!input || input.op==='review','bad_request',undefined,400)
        return reply(200,await flow.inspect(input))
      }
      if(!post) return reply(200,await flow.view(previewAmount(query)))
      const input=await body(req)
      check(!writing,'busy','Another action is in progress. Refresh in a moment.')
      writing=true
      try { return reply(200,await flow.act(input)) } finally { writing=false }
    } catch(err) {
      if(err instanceof Problem) return reply(err.status,{code:err.code,message:err.message})
      return reply(503,{code:'unavailable',message:mode==='preview'?'Price preview unavailable. Try again later.':'Check the original payment before continuing.'})
    }
  })
  app.maxConnections=20
  return app
}

function previewAmount(query) {
  const params=new URLSearchParams(query)
  check(!params.size || (params.size===1 && params.has('amount')), 'bad_request', 'Enter a USD amount.', 400)
  return params.get('amount')
}
