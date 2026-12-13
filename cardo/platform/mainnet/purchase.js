import {randomUUID} from 'node:crypto'
import {check,Problem} from '../errors.js'
import {usd,cardLoad} from '../amounts.js'

const stale='This order changed. Refresh to see the current payment.'
const hold='Check the original order in IZIPAY. Do not pay again.'
const orderId=()=>'cardo_'+randomUUID().replaceAll('-','')

// Only this projection leaves the private service. Signed transactions are
// returned to the originating wallet once and never written to the journal.
function display(s,pricing,rows) {
  const {phase,revision,kind,gross,net,block,polygonTx,card}=s
  const out={phase,revision,kind,gross,net,block,polygonTx,pricing,rows}
  if(card)out.card={tail:card.tail,available:card.available,frozen:card.frozen}
  if(s.invoice && ['invoice','review'].includes(phase)){
    const {units,recipient,expires}=s.invoice
    // Older orders already displayed the external address. Keep them on
    // Polygon unless a Lace transaction had already been built.
    const method=s.method??(s.prepared?'lace':'polygon')
    out.invoice={units,expires,method,...(method==='polygon'?{recipient}:{})}
  }
  if(s.prepared && phase!=='invoice'){
    const {id,cbor,ownerHex,owner,to,amount,fee,expires,signUntil}=s.prepared.payment
    out.payment={id,to,amount,fee,expires,signUntil}
    if(phase==='review')Object.assign(out.payment,{cbor,ownerHex,owner})
  }
  if(s.canReset)out.canReset=true
  return out
}

export function validateEmail(email){
  check(typeof email==='string' && email.length<=254 && /^[a-z0-9_+.-]{1,64}@[a-z0-9.-]+\.[a-z]{2,63}$/i.test(email),
    'invalid_email','Use your own cardholder email.',422)
  return email.toLowerCase()
}

// A single dedicated owner and one card. No automated resends. The local
// revision survives both HTTP timeouts and Railway restarts.
export function purchase({store,issuer,rail,clock=Date.now}){
  let busy=false
  const save=(s,patch)=>store.save(s,patch)
  async function dispatch(s,kind,body,pricing){
    const issue=kind==='issue',route=body.route==='polygon'?'direct':body.route
    const method=body.route==='direct'?'lace':body.route
    check(issue?s.phase==='start':s.phase==='active','order_open',stale)
    check(['balance','direct'].includes(route),'invalid_route')
    const gross=issue?pricing.issue:usd(body.amount,500)
    check(gross<=10000,'limit','Maximum card load is $100.',422)
    check(route!=='balance'||pricing.available>=gross,'insufficient','Insufficient business balance.')
    if(issue)check(pricing.canIssue,'issue_limit','Daily issue limit reached.')
    const email=issue?validateEmail(body.email):s.email
    if(!issue){
      const current=await issuer.card(s)
      check(current && !current.frozen && current.cardId===s.cardId,'card_unavailable',hold)
    }
    const ref=orderId()
    // Persist before sending a write. If interrupted, the original reference
    // remains locked for reconciliation, even after idempotency keys expire.
    const pending=save(s,{phase:'support',kind,email,gross,route,method,ref:issue?ref:s.ref,operation:ref,
      ...(issue&&body.termsAccepted===true?{acceptedAt:new Date(clock()).toISOString()}:{}),
      invoice:null,prepared:null,net:issue?undefined:cardLoad(gross,pricing.polygon,pricing.rateBps).net,
      canReset:false,loadId:null,block:null,polygonTx:null,receipt:null,submitted:false})
    const result=issue?await issuer.issue({ref,email,route}):await issuer.load({ref,cardId:s.cardId,gross,route})
    const latest=store.current()
    check(latest.operation===pending.operation && latest.phase==='support','unexpected_state',hold)
    check((route==='direct')===!!result.invoice,'missing_invoice',hold)
    return save(latest,{...result,phase:result.invoice?'invoice':'processing'})
  }

  async function status(s){
    if(s.kind==='issue'){
      const {status,card}=await issuer.issueState(s)
      return {status,card}
    }
    const credit=await issuer.credit(s)
    if(credit.credited){
      check(credit.net===s.net,'credit_changed',hold)
      return {status:'credited',card:await issuer.card(s)}
    }
    return credit
  }

  async function reconcile(s){
    if(s.phase==='start')return s
    if(s.phase==='active'){
      const card=await issuer.card(s)
      check(card && card.cardId===s.cardId,'card_unavailable',hold)
      return card.available===s.card.available && card.frozen===s.card.frozen?s:save(s,{card})
    }
    if(!s.cardId || (s.kind==='load' && !s.loadId))return s
    const info=await status(s)
    if(s.submitted && !s.delivered){
      const progress=await rail.inspect(s.prepared)
      if(progress.state==='review')return s.phase==='support'?s:save(s,{phase:'support',canReset:false})
      const delivered=progress.state==='delivered'
      if((progress.block && progress.block!==s.block)||(progress.polygonTx && progress.polygonTx!==s.polygonTx)||delivered)
        s=save(s,{block:progress.block,polygonTx:progress.polygonTx,delivered})
      if(!delivered)return s
    }
    if(info.card){
      check(info.card.cardId===s.cardId,'wrong_card',hold)
      return save(s,{phase:'active',card:info.card,canReset:false})
    }
    if(!s.submitted && s.invoice && info.status==='expired' && clock()>=s.invoice.expires)
      return s.canReset?s:save(s,{phase:'support',canReset:true})
    if(s.canReset)return save(s,{canReset:false})
    if(info.status==='unknown' && !s.submitted && ['invoice','review'].includes(s.phase))
      throw new Problem(503,'issuer_sync','The issuer has not confirmed the invoice yet. Check again shortly.')
    if(['failed','expired','underpaid','unknown'].includes(info.status))
      return s.phase==='support'?s:save(s,{phase:'support',canReset:false})
    const unpaid=info.status==='pending_payment' || (s.kind==='load' && info.status==='pending' &&
      s.route==='direct' && ['invoice','review'].includes(s.phase))
    if(s.submitted || s.route==='balance'|| !unpaid)
      return s.phase==='processing'?s:save(s,{phase:'processing',canReset:false})
    if(clock()>=s.invoice.expires)return s.phase==='support'?s:save(s,{phase:'support',canReset:false})
    if(s.phase==='review' && s.prepared.payment.signUntil<=clock())
      return save(s,{phase:'invoice',prepared:null})
    return s
  }

  async function execute(action,body){
    const s=store.current()
    if(action!=='view')check(body.revision===s.revision,'stale_view',stale)
    if(action==='details'){
      check(s.phase==='active' && s.card && !s.card.frozen && s.cardId===s.card.cardId &&
        Object.keys(body).length===2 && typeof body.publicKey==='string','card_unavailable')
      // The card reference and holder only come from the bound journal.
      // This read never creates a receipt, updates the order or returns plaintext.
      return issuer.details(s,body.publicKey)
    }
    const pricing=await issuer.account()
    if(action==='issue'||action==='load')return display(await dispatch(s,action,body,pricing),pricing)
    const latest=await reconcile(s)
    if(action==='view'){
      const rows=latest.phase==='active'?await issuer.history(latest.cardId).catch(()=>null):undefined
      return display(latest,pricing,rows)
    }
    check(latest.revision===s.revision,'stale_view',stale)
    if(action==='reset'){
      check(s.phase==='support'&&s.canReset&&!s.submitted && clock()>=s.invoice.expires,'hold',hold)
      return display(save(s,{phase:s.kind==='issue'?'start':'active',canReset:false,prepared:null,
        invoice:null,receipt:null,cardId:s.card?.cardId??null,loadId:null}),pricing)
    }
    if(action==='prepare'){
      check(s.phase==='invoice' && s.route==='direct' && s.method==='lace' && !s.submitted,'order_open',stale)
      const {owner,utxos,networkId}=body
      const prepared=await rail.prepare({invoice:s.invoice,owner,utxos,networkId})
      return display(save(s,{phase:'review',prepared,delivered:false}),pricing)
    }
    check(action==='seal' && s.phase==='review' && !s.submitted && s.prepared.payment.id===body.id,
      'order_open',stale)
    const signed=await rail.seal(s.prepared,body.witness)
    const result=save(s,{phase:'submitted',submitted:true,delivered:false})
    return {...display(result,pricing),signed}
  }

  return async (action,body={})=>{
    if(busy)throw new Problem(409,'busy','Another request is in progress. Check status in a moment.')
    busy=true
    try{return await execute(action,body)}finally{busy=false}
  }
}
