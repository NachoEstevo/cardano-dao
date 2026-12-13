import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { Problem, check, allowed } from '../errors.js'

const files=new Map([
  ['/','./web/preview.html'],['/preview.js','./web/preview.js'],['/personal.css','./web/personal.css'],
  ['/ui.js','../web/ui.js'],['/style.css','../web/style.css'],['/icons.js','../../web/icons.js'],
  ['/symbol.svg','../../landing/a-sala-oscura/public/brand/cardo-symbol.svg'],
  ...['cardo.css','cardo-card.js','fonts/chivo-latin.woff2'].map(name=>['/'+name,'../../landing/a-sala-oscura/public/'+name])
])
const types={js:'text/javascript',css:'text/css',html:'text/html',woff2:'font/woff2',webp:'image/webp',svg:'image/svg+xml'}

export function personalServer(flow) {
  const mode="preview"
  let since=0,count=0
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
      check(req.method==='GET','wrong_method',undefined,405)
      if(files.has(req.url)) {
        const path=files.get(req.url)
        const asset=await readFile(new URL(path,import.meta.url))
        return res.writeHead(200,{'Content-Type':types[path.split('.').pop()]}).end(asset)
      }
      if(req.url==='/health') return reply(200,{mode})
      const [path,query]=req.url.split('?',2)
      check(path==='/session','not_found',undefined,404)
      allowed(req.headers['x-kado-client']==='personal' &&
        (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site']==='same-origin'))
      if(Date.now()-since>=60000) { since=Date.now(); count=0 }
      check(++count<=24,'slow_down','Wait a minute before checking again.',429)
      return reply(200,await flow.view(previewAmount(query)))
    } catch(err) {
      if(err instanceof Problem) return reply(err.status,{code:err.code,message:err.message})
      return reply(503,{code:'unavailable',message:'Price preview unavailable. Try again later.'})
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
