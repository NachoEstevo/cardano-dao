import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { check } from './errors.js'

// Webhooks are notifications to reconcile. No webhook alone can issue a card,
// credit a balance, replace a purchase or disclose card details.
export const cardEvents=Object.freeze(['card.issued','card.failed','topup.completed','topup.paid',
  'topup.failed','balance.credited','card.transaction'])
const fingerprint=s=>createHash('sha256').update(s).digest('hex')
const safeId=id=>typeof id==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)

export function notification(raw,headers,secret,sandbox,now=Date.now()) {
  const sig=headers['x-izipay-signature']
  check(Buffer.isBuffer(raw) && raw.length<=32768 && typeof secret==='string' && secret.length>=16 &&
    typeof sig==='string' && /^[0-9a-f]{64}$/i.test(sig) &&
    timingSafeEqual(Buffer.from(sig,'hex'),createHmac('sha256',secret).update(raw).digest()),
    'invalid_signature',undefined,401)
  const {id,type,created,data}=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(raw))
  check(safeId(id) && id.startsWith('evt_') && cardEvents.includes(type) &&
    headers['x-izipay-event']===type && Number.isSafeInteger(created) &&
    String(created)===headers['x-izipay-timestamp'] && created*1000<=now+60000 &&
    now-created*1000<4*3600000,'invalid_event')
  check(typeof sandbox==='boolean' && data && (sandbox ? data.sandbox===true :
    data.sandbox===undefined || data.sandbox===false),'wrong_issuer_environment')
  if(data.card_id!=null) check(safeId(data.card_id) && data.card_id.startsWith('card_') &&
    data.card_id.startsWith('card_test_')===sandbox,'wrong_card')
  // Intentionally discard the entire provider payload. In particular, never
  // persist names, masked numbers, payment addresses, OTPs or cardholder email.
  return {id:fingerprint(id),type,created,digest:fingerprint(raw),
    card:data.card_id?fingerprint(data.card_id):null}
}

export function eventInbox(db) {
  db.exec('CREATE TABLE IF NOT EXISTS issuer_events (id TEXT PRIMARY KEY, type TEXT, created INTEGER, digest TEXT, card TEXT)')
  const insert=db.prepare('INSERT OR IGNORE INTO issuer_events VALUES (?,?,?,?,?)')
  const read=db.prepare('SELECT digest FROM issuer_events WHERE id=?')
  return event=>{
    const {id,type,created,digest,card}=event
    if(insert.run(id,type,created,digest,card).changes===1) return true
    check(read.get(id)?.digest===digest,'changed_event')
    return false
  }
}

// Use a dedicated loopback listener behind an HTTPS ingress, never an app
// port. Reject everything except the selected path and signed POSTs.
export function eventServer({path,secret,sandbox,accept}) {
  check(/^\/hooks\/izipay\/[a-z0-9]{24,80}$/.test(path),'webhook_path')
  const server=createServer({requestTimeout:10000,headersTimeout:6000,maxHeaderSize:8192},async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    if(req.method!=='POST'||req.url!==path) return res.writeHead(404).end()
    if(!req.headers['x-izipay-signature']) return res.writeHead(401).end()
    if(!secret()) return res.writeHead(503).end()
    try {
      let size=0
      const parts=[]
      for await(const chunk of req) {
        size+=chunk.length
        if(size>32768) return res.writeHead(413).end()
        parts.push(chunk)
      }
      const event=notification(Buffer.concat(parts),req.headers,secret(),sandbox)
      await accept(event)
      res.writeHead(204).end()
    } catch(error) {
      res.writeHead(error?.status===401?401:error?.status===409?400:503).end()
    }
  })
  server.maxConnections=16
  return server
}
