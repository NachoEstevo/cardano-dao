import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { Problem, check, allowed } from './errors.js'
import { logout, openSession, session, startPasskey, finishPasskey, changeTester } from './auth.js'
import { inbox, createSpace, accept } from './people.js'
import { trial } from './trial.js'
import { provisionTestFunds } from './simulator.js'
import { overview, transactions, exportCsv, verifyFunding } from './views.js'
import { receipt } from './expenses.js'
import { offer } from './offers.js'
import { evaluateBudget } from './budget.js'
import { paymentCoverage } from './transactions.js'
import { execute, reveal } from './actions.js'
import { estimate, previewAmount } from './personal/preview.js'
import { preprod } from './personal/networks.js'
import { inspectPreprod } from './personal/preprod.js'

const files = new Map([
  ...['cardo.css','home.css','cardo-card.js','ascent.js','media/valle.webp','media/valle-tablet.webp','media/valle-portrait.webp',
    'brand/butterfly-fill.svg',
    'fonts/chivo-latin.woff2','fonts/newsreader-display.woff2']
    .map(asset=>['/'+asset,'../landing/a-sala-oscura/public/'+asset]),
  ['/','./web/index.html'],['/style.css','./web/style.css'],
  ...['app','routes','screens','dialogs','money','ui','client','wallet'].map(id=>['/'+id+'.js','./web/'+id+'.js']),
  ['/amounts.js','./amounts.js'],['/errors.js','./errors.js'],
  ['/icons.js','../web/icons.js'],['/manrope.woff2','../web/manrope.woff2'],
  ['/symbol.svg','../landing/a-sala-oscura/public/brand/cardo-symbol.svg'],
  ['/balance-decoder.js','../cardano/node_modules/cbor-x/dist/decode-no-eval.cjs'],
  ['/passkeys.js','./node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js']
])
const types={ html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',cjs:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',
  webp:'image/webp',jpg:'image/jpeg',woff2:'font/woff2',svg:'image/svg+xml' }

function reply(res,data,status=200,type='application/json; charset=utf-8') {
  res.writeHead(status,{'Content-Type':type})
  res.end(type.startsWith('application/json') ? JSON.stringify(data) : data)
}

async function json(req,limit) {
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

function cookie(req,key) {
  return req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith(key+'='))?.slice(key.length+1)
}
const sessionName='__Host-kado_session', ceremony='__Host-kado_challenge'
function setCookie(res,key,value,age=28800) {
  res.appendHeader('Set-Cookie',key+'='+value+'; Path=/; Max-Age='+age+'; HttpOnly; Secure; SameSite=Strict')
}

function limitCalls() {
  const hits=new Map()
  return (key,limit)=>{
    const now=Date.now()
    for (const [k,t] of hits) if(t.until<now) hits.delete(k)
    const count=hits.get(key) ?? {value:0,until:now+60000}
    hits.set(key,count)
    check(++count.value<=limit,'slow_down','Try again in a minute.',429)
  }
}

// A dedicated origin is operator configuration, never derived from proxy headers.
function hostedFiles(origin) {
  const site=new URL(origin)
  if (site.protocol!=='https:' || site.origin!==origin || site.hostname.length>253 ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(site.hostname))
    throw Error('Expected a canonical HTTPS site origin')

  const dist='../landing/a-sala-oscura/dist/'
  const index=readFileSync(new URL(dist+'index.html',import.meta.url),'utf8')
  const routes=new Map(files)
  routes.set('/app',files.get('/'))
  routes.set('/',dist+'index.html')
  routes.set('/brand/cardo-symbol.svg',files.get('/symbol.svg'))
  for (const [,name] of index.matchAll(/(?:src|href)="\.\/(assets\/index-[\w-]+\.(?:js|css))"/g))
    routes.set('/'+name,dist+name)
  return routes
}

export function server(db, { onWork=()=>{}, network='emulator', hostedOrigin, landing=false }={}) {
  if(!['emulator','yaci'].includes(network)) throw Error('Invalid test network')
  const hosted=hostedOrigin!==undefined
  if (hosted && network!=='emulator') throw Error('Hosted trials require simulated funds')
  const routes=hosted ? hostedFiles(hostedOrigin) : new Map(files)
  const preview=(hosted || landing) && estimate()
  const readTip=preview && inspectPreprod(preprod())
  if(preview) {
    routes.set('/preview/','./personal/web/preview.html')
    routes.set('/preview.js','./personal/web/preview.js')
    routes.set('/personal.css','./personal/web/personal.css')
  }
  const limit=limitCalls()
  const app=createServer({requestTimeout:15000,headersTimeout:10000,maxHeaderSize:8192},async(req,res)=>{
    if(!app.listening) return res.writeHead(503,{Connection:'close'}).end()
    const trace=randomUUID()
    const origin=hostedOrigin ?? 'http://localhost:'+app.address().port
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Request-ID',trace)
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'")
    try {
      allowed(req.headers.host===new URL(origin).host && req.url.startsWith('/') && !req.url.startsWith('//'))
      const url=new URL(req.url,origin)
      allowed(url.origin===origin)
      const path=url.pathname
      const post=req.method==='POST'
      check(req.method==='GET'||post,'wrong_method',undefined,405)
      if (hosted && !post && (path==='/preview' || path==='/app/')) {
        return res.writeHead(308,{Location:path==='/preview'?'/preview/':'/app'}).end()
      }
      if (!post && routes.has(path)) {
        const file=routes.get(path)
        return reply(res,await readFile(new URL(file,import.meta.url)),200,types[file.split('.').pop()])
      }
      // Only the local operator preview accepts wallet inputs. The hosted
      // preview has no signing, payment, issuer or order-management endpoint.
      if (preview && path.startsWith('/preview/')) {
        allowed(!post)
        check(path==='/preview/session' || !url.search,'bad_request',undefined,400)
        if (path==='/preview/health') return reply(res,{mode:'preview',preprod:true,
          home:hosted?'/':'http://127.0.0.1:4301/',wallet:false})
        allowed(req.headers['x-kado-client']==='personal' &&
          (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site']==='same-origin'))
        if (path==='/preview/example') return reply(res,preview.example())
        if (path==='/preview/preprod') {
          limit('preview/block',24)
          return reply(res,await readTip())
        }
        if (path==='/preview/session') {
          limit('preview/price',24)
          return reply(res,await preview.view(previewAmount(url.searchParams)))
        }
        throw new Problem(404,'not_found')
      }
      if (path==='/health' && !post) {
        if (hosted) {
          try { await db.transaction({read:true},tx=>tx.one('SELECT 1')) }
          catch { throw new Problem(503,'unavailable','Cardo is not ready.') }
        }
        return reply(res,{ mode:'trial',funds:'simulated',network })
      }
      allowed(req.headers['x-kado-client']==='cards' && (!post || req.headers.origin===origin))
      const body=post ? await json(req,path.endsWith('/receipts') ? 2800000:65536) : {}
      const prior=cookie(req,sessionName)
      if (post && path==='/v1/trial') {
        limit('trial',10)
        const ready=await trial(db)
        setCookie(res,sessionName,await openSession(db,ready.actor,prior))
        return reply(res,{mode:'trial'},201)
      }
      if (post && path==='/v1/passkey/start') {
        limit('passkeys',24)
        const options=await startPasskey(db,origin,body)
        setCookie(res,ceremony,options.nonce,120)
        return reply(res,options.options)
      }
      if (post && path==='/v1/passkey/finish') {
        limit('passkeys',24)
        const next=await finishPasskey(db,origin,cookie(req,ceremony),prior,body.response)
        setCookie(res,ceremony,'',0)
        setCookie(res,sessionName,next)
        return reply(res,{signedIn:true})
      }
      const actor=await session(db,prior)
      if (!post && path==='/v1/me') return reply(res,await inbox(db,actor))
      allowed(req.headers['x-kado-actor']===actor)
      if (post && path==='/v1/logout') {
        await logout(db,prior,body.all===true)
        setCookie(res,sessionName,'',0)
        return reply(res,{signedIn:false})
      }
      if (post && path==='/v1/trial/switch') {
        setCookie(res,sessionName,await changeTester(db,prior,body.person))
        return reply(res,{switched:true})
      }
      if (path==='/v1/workspaces' && post) {
        limit(actor+'/new',10)
        return reply(res,await createSpace(db,actor,'company',body.name,provisionTestFunds),201)
      }
      const route=path.match(/^\/v1\/workspaces\/([a-f0-9-]{36})\/([a-z/]+)$/)
      check(route,'not_found',undefined,404)
      const [,workspace,action]=route
      const who={actor,workspace}
      const query=Object.fromEntries(url.searchParams)
      if (!post) {
        const read=fn=>db.transaction({...who,read:true},fn)
        if (action==='overview') return reply(res,await read(tx=>overview(tx,query.month)))
        if (action==='transactions') return reply(res,await read(tx=>transactions(tx,query)))
        if (action==='receipt') return reply(res,await read(tx=>receipt(tx,query.id)))
        if (action==='funding/verify' && network==='yaci') {
          limit(actor+'/verify',20)
          return reply(res,await verifyFunding(db,who,query.id))
        }
        if (action==='export') {
          limit(actor+'/export',12)
          const csv=await read(tx=>exportCsv(tx,query))
          res.setHeader('Content-Disposition','attachment; filename="Cardo-transactions.csv"')
          return reply(res,csv,200,'text/csv; charset=utf-8')
        }
        throw new Problem(404,'not_found')
      }
      if (action==='invites/accept') return reply(res,await accept(db,actor,workspace,body.id,body.disclosure))
      if (action==='payments/check')
        return reply(res,await db.transaction({...who,read:true},tx=>paymentCoverage(tx,body)))
      if (action==='budget/preview') {
        limit(actor+'/budget',30)
        return reply(res,await db.transaction({...who,read:true},tx=>evaluateBudget(tx,body.amount)))
      }
      if (action==='funding/quotes') {
        limit(actor+'/quotes',20)
        return reply(res,await offer(db,who,body,network))
      }
      if (action==='cards/display') {
        limit(actor+'/display',20)
        return reply(res,await db.transaction(who,tx=>reveal(tx,body.card,body.ticket,prior,origin,body.assertion)))
      }
      if (!['cards/freeze','members/suspend','cases'].includes(action)) limit(actor+'/actions',90)
      const result=await execute(db,who,action,body,req.headers['idempotency-key'])
      if (result.state==='queued'||action==='members/suspend'||action==='cases') onWork()
      return reply(res,result,result.replay ? 200:result.state==='queued' ? 202:201)
    } catch(error) {
      let safe=error
      if (error.code==='22P02' || error.code==='22023') safe=new Problem(400,'bad_input','Check the selected item.')
      if (error.code==='23505') safe=new Problem(409,'conflict','This action has already been recorded.')
      if (!(safe instanceof Problem)) {
        console.error('Request failed',trace,/^[A-Z0-9_]{3,24}$/.test(error.code) ? error.code:'internal')
        safe=new Problem(500,'internal','Check the latest status before trying again.')
      }
      reply(res,{code:safe.code,message:safe.message,trace},safe.status)
    }
  })
  return app
}
