import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { allowed,check,Problem } from '../errors.js'
import { usd } from '../amounts.js'
import { preview } from '../near.js'
import { session,startPasskey,finishPasskey,logout } from '../auth.js'
import { inbox,accept } from '../people.js'
import { cookie,json,limitCalls,reply,setCookie } from '../http-shared.js'
import { attach,change,createTeam,dashboard,emptyBudget } from './plans.js'
import { screenFiles } from './screens.js'

// Existing passkeys are scoped to this RP. Railway may select any attached
// domain for RAILWAY_PUBLIC_DOMAIN, including a landing-only alias.
export const productionOrigin='https://cardo-web-production.up.railway.app'
const brand='cardo.cash'
const landingHosts=new Set([brand,'www.'+brand])
const landing='../../landing/a-sala-oscura/'
const types={html:'text/html',css:'text/css',js:'text/javascript',cjs:'text/javascript',woff2:'font/woff2',
  webp:'image/webp',jpg:'image/jpeg',svg:'image/svg+xml',ico:'image/x-icon',png:'image/png',txt:'text/plain'}
const landingAssets=[
  ['/','web/home.html'],['/base.css',landing+'src/styles.css'],
  ['/tour.js',landing+'src/tour.js'],['/home-tour.js','web/home-tour.js'],
  ...['favicon.ico','favicon.svg','apple-touch-icon.png'].map(file=>['/'+file,landing+'public/brand/'+file]),
  ...screenFiles.map(file=>['/'+file,landing+'public/'+file]),
  ...['ascent.js','cardo-card.js','cardo.css','home.css','media/valle.webp','media/valle-portrait.webp',
    'media/valle-tablet.webp','fonts/chivo-latin.woff2','fonts/newsreader-display.woff2',
    'fonts/OFL-Chivo.txt','fonts/OFL-Newsreader.txt','brand/cardo-symbol.svg','brand/butterfly-fill.svg',
    'brand/PHOSPHOR-LICENSE.txt'].map(f=>['/'+f,landing+'public/'+f])
]
const landingPaths=new Set(landingAssets.map(([path])=>path))
const assets=new Map([
  ...landingAssets,
  ['/app','web/index.html'],['/app.js','web/app.js'],['/account.js','web/account.js'],
  ['/checkout.js','web/checkout.js'],['/checkout.css','web/checkout.css'],['/team.css','web/team.css'],
  ['/details.js','web/details.js'],['/explore.js','web/explore.js'],
  ['/rates.js','rates.js'],
  ['/app.css','web/style.css'],['/style.css','../web/style.css'],
  ['/wallet.js','../web/wallet.js'],['/amounts.js','../amounts.js'],['/errors.js','../errors.js'],
  ['/ui.js','../web/ui.js'],['/icons.js','../../web/icons.js'],
  ['/passkeys.js','../node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js'],
  ['/decoder.js','../../cardano/node_modules/cbor-x/dist/decode-no-eval.cjs'],
  ['/receive.js','web/receive.js'],
  ['/bech32.js','../../cardano/node_modules/@scure/base/lib/esm/index.js'],
  ['/bech32-license.txt','../../cardano/node_modules/@scure/base/LICENSE']
].map(([path,file])=>[path,{bytes:readFileSync(new URL(file,import.meta.url)),type:types[file.split('.').pop()]??'text/plain'}]))

const sid='__Host-cardo',nonce='__Host-cardo_challenge'
const actions=['invite','withdraw','limit','role','remove','expense','request','report','approve','decline','cancel']
export async function ready(db) {
  const result=await db.transaction({read:true},tx=>tx.one(`SELECT current_database()='cardo'
    AND current_user='kado_app' AND NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user)
    AND has_table_privilege('expenses','INSERT') AND NOT has_table_privilege('cards','INSERT')
    AND NOT has_table_privilege('entries','INSERT') AND NOT has_table_privilege('issuer_accounts','SELECT')
    AND row_security_active('requests') AND row_security_active('expenses') AS ok`))
  if(!result?.ok) throw Error('Invalid database permissions')
}

// Only the public mainnet tip is shared across visitors. Quote freshness
// and the NEAR signature are checked for each price request.
function tipReader(chain) {
  let pending,latest,until=0
  return async()=>{
    if(Date.now()<until) return latest
    pending??=chain.head().then(t=>{
      latest={network:'Mainnet',block:t.block_height,time:t.block_time}
      until=Date.now()+10000
      return latest
    }).finally(()=>{pending=null})
    return pending
  }
}

const mainnet={
  async head(){
    const {cardano}=await import('../personal/networks.js')
    return cardano('Mainnet').head()
  },
  async confirmed(payment){
    const {cardano}=await import('../personal/networks.js')
    return cardano('Mainnet').confirmed(payment)
  }
}

export function server({db,origin,revision,price=preview,chain=mainnet,cards}) {
  if(!/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,63}$/.test(origin) || new URL(origin).origin!==origin)
    throw Error('A canonical HTTPS origin is required')
  const host=new URL(origin).host,limit=limitCalls(),tip=tipReader(chain)
  if(landingHosts.has(host))throw Error('Landing domains cannot host the app')
  const app=createServer({requestTimeout:15000,headersTimeout:10000,maxHeaderSize:8192},async(req,res)=>{
    const trace=randomUUID()
    const post=req.method==='POST'
    res.setHeader('X-Request-Id',trace)
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Strict-Transport-Security','max-age=31536000')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=()')
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    try {
      check(['GET','HEAD','POST'].includes(req.method),'method',undefined,405)
      if(!post && req.url==='/health' && [host,'healthcheck.railway.app'].includes(req.headers.host)){
        try {await ready(db)} catch {return reply(res,{status:'unavailable'},503)}
        const enabled=cards && await cards.available()
        return reply(res,{status:'ok',network:'Mainnet',issuing:enabled?'private':false,
          transfers:enabled?'wallet':false,revision})
      }
      const alias=origin===productionOrigin && landingHosts.has(req.headers.host)
      allowed((req.headers.host===host || alias) && req.url.startsWith('/') && !req.url.startsWith('//'))
      const url=new URL(req.url,origin)
      allowed(url.origin===origin)
      const path=url.pathname
      if(alias){
        allowed(!post && (path==='/app'||landingPaths.has(path)))
        // A fragment-free Location preserves #card and #teams in browsers.
        // Never pass along a query string or derive a destination from headers.
        if(path==='/app'||req.headers.host!==brand){
          res.writeHead(302,{Location:path==='/app'?productionOrigin+'/app':'https://'+brand+path})
          return res.end()
        }
      }
      if(!post && assets.has(path)) {
        const {bytes,type}=assets.get(path)
        if(type==='image/webp'||type==='font/woff2') res.setHeader('Cache-Control','public, max-age=86400')
        return reply(res,bytes,200,type)
      }
      check(path.startsWith('/api/') && !url.search,'not_found',undefined,404)
      allowed(req.headers['x-cardo-client']==='web' && (!post||req.headers.origin===origin) &&
        (!req.headers['sec-fetch-site']||req.headers['sec-fetch-site']==='same-origin'))
      limit('requests',1200)
      if(!post && path==='/api/tip') return reply(res,await tip())
      if(!post && path==='/api/card/access')return reply(res,{issuing:!!cards&&await cards.accepting()})
      const token=cookie(req,sid)
      const cardRoute=post && path.match(/^\/api\/card\/(view|challenge|issue|load|prepare|seal|reset|details)$/)
      if(cardRoute){
        const actor=await session(db,token)
        allowed(req.headers['x-cardo-person']===actor && cards)
        const action=cardRoute[1]
        limit(actor+'/card',30)
        limit(actor+'/card/'+action,action==='view'?20:6)
        const size=action==='prepare'?1048576:['seal','issue','load','details'].includes(action)?65536:2048
        const body=await json(req,size)
        return reply(res,await cards.call({db,origin,actor,token,action,body}))
      }
      const body=post ? await json(req,path==='/api/auth/finish'?65536:2048) : {}
      if(post && path==='/api/price') {
        const amount=usd(body.amount,500)
        limit('prices',40)
        const quote=await price(amount)
        check(quote.mode==='preview' && quote.network==='Polygon' && quote.asset==='USDT' &&
          Date.parse(quote.expiresAt)>Date.now(),'untrusted_quote','Refresh the quote.',502)
        const {maxAda,minAda,output,expiresAt}=quote
        return reply(res,{maxAda,minAda,output,expiresAt})
      }
      if(post && path==='/api/auth/start') {
        limit('passkey-start',45)
        const options=await startPasskey(db,origin,body)
        setCookie(res,nonce,options.nonce,120)
        return reply(res,options.options)
      }
      if(post && path==='/api/auth/finish') {
        limit('passkey-finish',45)
        setCookie(res,nonce,'',0)
        const secret=await finishPasskey(db,origin,cookie(req,nonce),token,body.response,emptyBudget)
        setCookie(res,sid,secret)
        return reply(res,{signedIn:true})
      }
      const actor=await session(db,token)
      if(!post && path==='/api/me') {
        const {profile,spaces,invites}=await inbox(db,actor)
        allowed(!profile.demo)
        return reply(res,{profile:{id:actor,name:profile.name,handle:profile.handle},invites,
          spaces:spaces.map(({id,name,kind})=>({id,name,kind}))})
      }
      allowed(req.headers['x-cardo-person']===actor)
      limit(actor,90)
      if(post && path==='/api/logout'){
        await logout(db,token,true)
        setCookie(res,sid,'',0)
        return reply(res,{signedIn:false})
      }
      if(post && path==='/api/team') {
        limit(actor+'/create',5)
        return reply(res,await createTeam(db,actor,body),201)
      }
      const route=path.match(/^\/api\/spaces\/([a-f0-9-]{36})\/([a-z]+)$/)
      check(route && post,'not_found',undefined,404)
      const [,workspace,action]=route,who={actor,workspace}
      if(action==='accept') return reply(res,await accept(db,actor,workspace,body.id,body.disclosure))
      if(action==='view') return reply(res,await db.transaction({...who,read:true},tx=>dashboard(tx,body.month)))
      if(action==='attach') {
        limit('inclusions',18)
        limit(actor+'/attach',5)
        return reply(res,await attach(db,who,req.headers['idempotency-key'],body,chain))
      }
      check(actions.includes(action),'not_found',undefined,404)
      return reply(res,await change(db,who,req.headers['idempotency-key'],action,body))
    } catch(error) {
      if(error instanceof Problem) return reply(res,{code:error.code,message:error.message},error.status)
      if(error.code==='23505') return reply(res,{message:'This already exists. Refresh your account.'},409)
      if(['22P02','22023'].includes(error.code)) return reply(res,{message:'Check the selected item.'},400)
      console.error('Request failed',trace,/^[A-Z0-9_]{3,24}$/.test(error.code)?error.code:'internal')
      reply(res,{message:'Unable to confirm. Refresh before trying again.'},503)
    }
  })
  app.maxConnections=256
  return app
}
