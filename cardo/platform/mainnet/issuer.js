import { constants, createPublicKey, publicEncrypt } from 'node:crypto'
import { check } from '../errors.js'
import { cardLoad, usd } from '../amounts.js'
import { issuerRequest } from '../issuer-http.js'
import { accountSummary, reference, topupBody, topupReceipt } from '../issuer-records.js'

// Never silently apply a new tariff to an already confirmed purchase.
import { visa } from './rates.js'
const {issue,rateBps,polygon}=visa
const money=n=>usd(String(n),0)
const onPolygon=n=>['polygon','matic'].includes(n)
const live=data=>[undefined,false].includes(data?.sandbox)
function liveCard(id) {
  check(/^card_(?!test_)[a-zA-Z0-9_-]+$/.test(reference(id)),'wrong_card')
  return id
}

function expiresAt(value) {
  if(/^\d{10}$/.test(String(value)))return Number(value)*1000
  if(/^\d{13}$/.test(String(value)))return Number(value)
  check(typeof value==='string','invoice_expiry')
  if(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d$/.test(value))value=value.replace(' ','T')+'Z'
  check(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value),'invoice_expiry')
  return Date.parse(value)
}

// USDT quantities are exact. Do not substitute the USD charge or a shared
// gateway address. A deviation over 1% requires a manual review.
function invoice(data,gross) {
  const p=data.payment
  check(p && live(p) && data.funded_from!=='balance' && p.pay_currency==='usdtpoly' &&
    onPolygon(p.network) && (!p.provider || p.provider==='izipay_gateway') &&
    (p.amount_usd===undefined || money(p.amount_usd)===gross),'invoice_mismatch')
  const paymentId=reference(p.payment_id)
  check(!/^(gwtest|test)_/i.test(paymentId) && typeof p.deposit_address==='string' &&
    /^0x[0-9a-fA-F]{40}$/.test(p.deposit_address),'invoice_mismatch')
  const recipient=p.deposit_address.toLowerCase()
  check(!/^0x([0-9a-f])\1{39}$/.test(recipient) &&
    recipient!=='0xc2132d05d31c914a87c6611c10748aeb04b58e8f','invoice_mismatch')
  const value=String(p.pay_amount)
  check(/^[1-9]\d{0,4}(?:\.\d{1,6})?$/.test(value),'invoice_amount')
  const [whole,part='']=value.split('.')
  const units=Number(whole+part.padEnd(6,'0'))
  check(Math.abs(units-gross*10000)<=gross*100,'invoice_amount')
  const expires=expiresAt(p.expires_at),now=Date.now()
  check(expires>now+15*60000 && expires<=now+25*3600000,'invoice_expiry')
  return {recipient,units,expires,paymentId}
}

function creditReceipt(data,cardId,gross) {
  const row=topupReceipt(data)
  const expected=cardLoad(gross,polygon,rateBps)
  // Issuer rounding may favor the holder by one cent.
  const maxNet=gross-Math.floor(gross*rateBps/10000)-polygon
  check(row.gross===gross && data.card_id===cardId && row.net>=expected.net && row.net<=maxNet &&
    (!data.network || onPolygon(data.network)) &&
    (!data.pay_currency || ['balance','usdtpoly'].includes(data.pay_currency)),'topup_mismatch')
  const fees=data.fees
  for(const [value,cents] of [[data.fee_pct,rateBps],[fees?.commission_pct,rateBps],
    [data.network_fee_usd,polygon],[fees?.network_fee_usd,polygon],[fees?.sent_usd,gross],
    [fees?.amount_on_card,row.net],[fees?.total_fees_usd,gross-row.net],
    [fees?.commission_usd,gross-row.net-polygon]]) {
    check(value===undefined || money(value)===cents,'topup_mismatch')
  }
  // The legacy status response does not define whether fee_usd includes
  // network costs. In either case require the exact independently verified net.
  if(data.fee_usd!==undefined)
    check([gross-row.net-polygon,gross-row.net].includes(money(data.fee_usd)),'topup_mismatch')
  return row
}

// Persist only reconciliation fields, before interpreting the issuer response.
// Never forward the nested card object, holder details, QR data or messages.
function recoveryReceipt(data) {
  const out={}
  const token=/^[a-zA-Z][a-zA-Z0-9_-]{0,127}$/
  const status=/^[a-z_]{1,40}$/
  const amount=/^\d{1,6}(?:\.\d{1,8})?$/
  function pick(target,source,fields,pattern) {
    for(const key of fields){
      const value=source[key]
      if((typeof value==='string'||typeof value==='number') && pattern.test(String(value)))target[key]=value
    }
  }
  pick(out,data,['card_id','topup_id'],token)
  pick(out,data,['client_card_ref'],/^[\w-]{1,100}$/)
  pick(out,data,['issue_status','status','payment_status','funded_from'],status)
  pick(out,data,['amount_usd','amount_on_card','price_paid_usd','fee_pct'],amount)
  if(data.payment && typeof data.payment==='object'){
    const p=data.payment,details={}
    pick(details,p,['payment_id','network','pay_currency','provider'],token)
    pick(details,p,['deposit_address'],/^0x[0-9a-fA-F]{40}$/)
    pick(details,p,['pay_amount','amount_usd'],amount)
    pick(details,p,['expires_at'],/^(?:\d{10}|\d{13}|\d{4}-\d\d-\d\d[ T][\d:.+Z-]{8,28})$/)
    out.payment=details
  }
  return out
}

export function createIssuer(auth,transport=fetch) {
  check(typeof auth.company==='string' && auth.company.trim().length>0 &&
    typeof auth.key==='string' && /^izpk_live_[a-zA-Z0-9_-]{8,200}$/.test(auth.key),'issuer_credentials')
  const request=issuerRequest(auth,transport)
  async function send(path,body,ref) {
    const data=await request(body?'POST':'GET','/api/v1/'+path,body,ref)
    if(body)auth.onReceipt?.(recoveryReceipt(data))
    check(live(data) && live(data.account_balance) && !data.duplicate && !data.idempotent_replay,'issuer_review')
    return data
  }
  async function account() {
    const data=await send('balance')
    check(data.company_name===auth.company && Number.isSafeInteger(data.limits?.cards_remaining_today),
      'wrong_account')
    const {pricing,available}=accountSummary(data)
    check(available!==null && pricing.issue===issue && pricing.rateBps===rateBps && pricing.polygon===polygon,
      'pricing_changed','Issuer pricing changed. Review the current fees before paying.')
    return {available,issue,rateBps,polygon,canIssue:data.limits.cards_remaining_today>0}
  }
  async function beforeWrite(route,gross,issuing) {
    check(route==='direct'||route==='balance','unsupported_route')
    const summary=await account()
    if(issuing)check(summary.canIssue,'issue_limit')
    if(route==='balance')check(summary.available>=gross,'insufficient_balance','Insufficient issuer balance.')
  }
  // Preserve pending states. A missing card or a payment already accepted
  // by the issuer must never be mistaken for an unpaid invoice.
  async function issueState({ref,email,cardId}) {
    liveCard(cardId)
    reference(ref)
    const data=await send('cards')
    check(Array.isArray(data.cards) && data.total===data.cards.length,'incomplete_list')
    const matches=data.cards.filter(c=>c.client_card_ref===ref || c.card_id===cardId)
    if(!matches.length)return {status:'unknown'}
    const [c]=matches
    check(matches.length===1 && live(c) && c.card_id===cardId && c.client_card_ref===ref &&
      typeof email==='string' && c.cardholder_email===email &&
      (c.brand==null || c.brand==='visa'),'wrong_card')
    if(c.issue_status==='expired'||c.payment_status==='expired')return {status:'expired'}
    if(c.issue_status==='paid_pending_issue')return {status:'paid_pending_issue'}
    if(c.issue_status==='pending_payment'){
      if(c.payment_status==='paid')return {status:'paid_pending_issue'}
      if(['pending','unpaid','pending_payment','waiting'].includes(c.payment_status))return {status:'pending_payment'}
    }
    if(c.issue_status!=='issued')return {status:'unknown'}
    check(c.payment_status==='paid' && c.brand==='visa' &&
      typeof c.last4==='string' && /^\d{4}$/.test(c.last4) && typeof c.is_frozen==='boolean','card_unavailable')
    return {status:'issued',card:{cardId,tail:c.last4,available:money(c.balance),frozen:c.is_frozen}}
  }
  return {
    account,issueState,
    async issue({ref,email,route}) {
      check(typeof email==='string' && email.length<=254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),'invalid_email')
      await beforeWrite(route,issue,true)
      const data=await send('cards/issue',{client_card_ref:reference(ref),cardholder_email:email,
        card_type:'visa_online',pay_currency:route==='direct'?'usdtpoly':'balance'},ref)
      const cardId=liveCard(data.card_id)
      check(data.client_card_ref===ref && data.cardholder_email===email &&
        (data.card_type===undefined || ['visa_us','visa_online'].includes(data.card_type)) &&
        (data.brand===undefined || data.brand==='visa') &&
        (data.number_prefix===undefined || String(data.number_prefix)==='4746'),'issue_review')
      if(route==='direct'){
        check(data.issue_status==='pending_payment' && data.payment?.amount_usd!=null &&
          money(data.payment.amount_usd)===issue,'issue_review')
        return {cardId,invoice:invoice(data,issue)}
      }
      check(data.funded_from==='balance' && ['issued','paid_pending_issue'].includes(data.issue_status) &&
        data.brand==='visa' && money(data.price_paid_usd)===issue && !data.payment,'issue_review')
      return {cardId}
    },
    async card(holder) {
      return (await issueState(holder)).card??null
    },
    // On-demand only. The authenticated caller binds this ephemeral SPKI to
    // the holder's passkey challenge. No details enter the order journal.
    async details({cardId,ref,email,card},publicKey) {
      liveCard(cardId)
      reference(ref)
      check(card?.cardId===cardId && card.frozen===false && typeof card.tail==='string' &&
        /^\d{4}$/.test(card.tail) && typeof email==='string' && email.length>0,'card_unavailable')
      const format={format:'der',type:'spki'}
      let key
      try {
        if(typeof publicKey==='string' && publicKey.length===564)
          key=createPublicKey({...format,key:Buffer.from(publicKey,'base64')})
      }catch{}
      check(key?.asymmetricKeyType==='rsa' && key.asymmetricKeyDetails.modulusLength===3072 &&
        key.asymmetricKeyDetails.publicExponent===65537n && key.export(format).toString('base64')===publicKey,
        'invalid_public_key','Check the secure card session.',400)
      const data=await send('cards/'+cardId)
      const c=data.card
      check(data.card_id===cardId && data.client_card_ref===ref && data.cardholder_email===email &&
        data.issue_status==='issued' && data.payment_status==='paid' && c?.brand==='visa' &&
        (!data.brand || data.brand==='visa') && c.is_frozen===false && live(c) &&
        c.balance_source!=='sandbox' && c.last4===card.tail,'card_unavailable')
      const {number,exp,cvv}=c
      check(typeof number==='string' && /^4\d{15}$/.test(number) && number.endsWith(card.tail) &&
        typeof exp==='string' && /^(0[1-9]|1[0-2])\/\d{2}$/.test(exp) &&
        typeof cvv==='string' && /^\d{3}$/.test(cvv),'card_unavailable')
      let sum=0
      for(let i=0;i<number.length;i++){
        const digit=Number(number[i])*(i%2?1:2)
        sum+=digit>9?digit-9:digit
      }
      const month=Number(exp.slice(0,2)),year=2000+Number(exp.slice(3))
      check(sum%10===0 && Date.UTC(year,month,1)>Date.now() &&
        (c.exp_month===undefined || Number(c.exp_month)===month) &&
        (c.exp_year===undefined || Number(c.exp_year)===year),'card_unavailable')
      const plain=Buffer.from(JSON.stringify({number,exp,cvv}))
      try {
        const encrypted=publicEncrypt({key,oaepHash:'sha256',padding:constants.RSA_PKCS1_OAEP_PADDING},plain)
        return {ciphertext:encrypted.toString('base64')}
      }finally{plain.fill(0)}
    },
    async load({ref,cardId,gross,route}) {
      const body=topupBody(gross,route)
      liveCard(cardId)
      await beforeWrite(route,gross,false)
      const data=await send('cards/'+cardId+'/topup',body,ref)
      const row=creditReceipt(data,cardId,gross)
      const result={loadId:row.id,net:row.net}
      if(route==='direct'){
        check(row.state==='pending_payment' && (!data.pay_currency || data.pay_currency==='usdtpoly'),'topup_mismatch')
        return {...result,invoice:invoice(data,gross)}
      }
      check(data.funded_from==='balance' && ['credited','pending'].includes(row.state) && !data.payment &&
        (!data.pay_currency || data.pay_currency==='balance'),'topup_mismatch')
      return result
    },
    async credit({cardId,loadId,gross}) {
      liveCard(cardId)
      const data=await send('topups/'+reference(loadId))
      const row=creditReceipt(data,cardId,gross)
      check(row.id===loadId,'topup_mismatch')
      return {credited:row.state==='credited',net:row.net,status:row.state}
    },
    async history(cardId) {
      const data=await send('cards/'+liveCard(cardId)+'/transactions')
      check(data.card_id===cardId && Array.isArray(data.transactions) && data.transactions.length<=50,'statement_review')
      return data.transactions.map(t=>{
        check(t.currency==='USD' && ['purchase','topup','refund','withdrawal'].includes(t.type) &&
          ['SUCCESS','PENDING','FAILED','REVERSED'].includes(t.status) && typeof t.amount==='number' &&
          t.is_credit===['topup','refund'].includes(t.type) && (t.amount===0 || (t.amount>0)===t.is_credit) &&
          typeof t.date==='string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(t.date),'statement_review')
        const merchant=typeof t.merchant==='string' && !/[\u0000-\u001f\u202a-\u202e\u2066-\u2069@]|(?:\d[ -]*){8}/.test(t.merchant)
          ? t.merchant.slice(0,60):''
        return {kind:t.type,merchant,amount:money(Math.abs(t.amount)),status:t.status,date:t.date}
      })
    }
  }
}
