import { issuerRequest } from '../issuer-http.js'
import { accountSummary, assignedCard, reference, topupBody, topupReceipt } from '../issuer-records.js'
import { check } from '../errors.js'
import { cents, usd } from '../amounts.js'
import { routeRequest } from './networks.js'

// These references are operator attestations to agreements held off-system.
// This is one private, operator-owned card. No third-party customers or pools.
export function validatePolicy(p) {
  check(p?.mode==='live' && p.rail==='USDT_POLYGON_ISSUING_BALANCE' &&
    p.acceptsNearSolver===true && p.exclusiveAccount===true &&
    [p.agreementRef,p.fundingRef,p.account].every(s=>typeof s==='string' && s.trim().length>=3 && s.length<=160) &&
    typeof p.email==='string' && p.email.length<=254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.email) &&
    Number.isSafeInteger(p.maxLovelace) && p.maxLovelace>0 && p.maxLovelace<=1_000_000_000_000,
    'live_policy','Confirm the issuer agreement, deposit terms and spending limits before starting.')
  cents(p.minimumDeposit,0)
  cents(p.depositFee,0)
  cents(p.maxDeposit,500)
  routeRequest(p.maxDeposit,p.owner,p.recipient,Date.now())
  return p
}

export function liveIssuer(auth,p,transport) {
  validatePolicy(p)
  check(typeof auth.key==='string' && /^izpk_live_[a-zA-Z0-9_-]{8,200}$/.test(auth.key),'live_key')
  check(typeof transport==='function','live_disabled','Real issuance is disabled.')
  const request=issuerRequest(auth,transport)
  const liveCard=id=>{
    check(reference(id).startsWith('card_') && !id.startsWith('card_test_'),'wrong_card')
    return id
  }
  async function send(path,body,ref) {
    const data=await request(body?'POST':'GET','/api/v1/'+path,body,ref)
    check([undefined,false].includes(data.sandbox) && [undefined,false].includes(data.account_balance?.sandbox),
      'wrong_issuer_environment')
    return data
  }
  return {
    mode:'live',
    async account() {
      const data=await send('balance')
      check(data.company_name===p.account && Number.isSafeInteger(data.cards_stats?.total) &&
        data.cards_stats.total>=0 && data.cards_stats.total<=1,'wrong_account')
      const summary=accountSummary(data)
      check(summary.available!==null,'wrong_account')
      return {...summary,cards:data.cards_stats.total,canIssue:data.limits?.cards_remaining_today>0}
    },
    async issue(ref,fee) {
      const data=await send('cards/issue',{card_type:'visa_online',client_card_ref:reference(ref),
        cardholder_email:p.email,pay_currency:'balance'},ref)
      check(!data.duplicate && data.client_card_ref===ref && data.cardholder_email===p.email &&
        ['visa_us','visa_online'].includes(data.card_type) && data.brand==='visa' && String(data.number_prefix)==='4746' &&
        data.funded_from==='balance' && usd(String(data.price_paid_usd),0)===fee &&
        ['paid_pending_issue','issued'].includes(data.issue_status),'issue_review')
      return {card:liveCard(data.card_id)}
    },
    async findCard(ref) {
      const list=await send('cards')
      check(list.total<=1,'wrong_account')
      return assignedCard(list,reference(ref),p.email,false)
    },
    async topup(id,gross,route,ref) {
      check(route==='balance','unsupported_route')
      const data=await send('cards/'+liveCard(id)+'/topup',topupBody(gross,route),ref)
      check(data.card_id===id && data.funded_from==='balance' &&
        (!data.network || ['polygon','matic'].includes(data.network)),'topup_mismatch')
      const receipt=topupReceipt(data)
      check(receipt.gross===gross,'topup_mismatch')
      return receipt
    },
    async lookup(id,card) {
      const data=await send('topups/'+reference(id))
      check(data.card_id===liveCard(card) && data.topup_id===id && data.funded_from==='balance','topup_mismatch')
      return topupReceipt(data)
    },
    async history(card) {
      // Only the masked list and transaction history. Never GET /cards/{id}
      // or an OTP. The issuer handles entry of card details and 3DS.
      const data=await send('cards/'+liveCard(card)+'/transactions')
      check(data.card_id===card && Array.isArray(data.transactions) && data.transactions.length<=50 &&
        data.pagination?.total===data.transactions.length,'statement_review')
      return data.transactions.map(t=>{
        check(['purchase','refund','topup'].includes(t.type) && t.currency==='USD' &&
          ['SUCCESS','PENDING','FAILED','REVERSED'].includes(t.status) &&
          typeof t.amount==='number' && t.is_credit===(t.type!=='purchase') &&
          (t.amount>0)===t.is_credit,'statement_review')
        const merchant=typeof t.merchant==='string' && !/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]|\d{8}/.test(t.merchant)
          ? t.merchant.slice(0,60):''
        return {id:reference(t.id),kind:t.type,amount:usd(String(Math.abs(t.amount))),
          status:t.status,merchant:t.type==='topup'?'Top-up':merchant}
      })
    }
  }
}
