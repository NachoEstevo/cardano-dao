import { issuerRequest } from './issuer-http.js'
import { reference as safeRef, accountSummary, assignedCard, topupBody, topupReceipt } from './issuer-records.js'
import { check } from './errors.js'
import { cents, usd } from './amounts.js'
export { topupBody } from './issuer-records.js'

const testEmail='kado-trial@example.com'
export const testMerchant='OpenAI'
const expectedMerchant=name=>typeof name==='string' && name.trim().toUpperCase()===testMerchant.toUpperCase()

// Deliberately separate from the local web process. The public API uses a
// common production/test host. Check both credentials and response environment.
function sandbox(assertion) {
  check(assertion,'sandbox_required','A dedicated IZIPAY sandbox is required.',403)
}

function testCard(value) {
  sandbox(typeof value==='string' && /^card_test_[a-zA-Z0-9_-]{1,110}$/.test(value))
  return value
}

function cardSummary(data) {
  const card=testCard(data.card_id)
  sandbox(data.issue_status==='issued' && /^\d{4}$/.test(data.card?.last4) &&
    /^(400000|222300)\d{10}$/.test(data.card.number) && data.card.number.endsWith(data.card.last4))
  // Discard account details at the provider boundary, even in the sandbox.
  return {card,tail:data.card.last4,available:usd(String(data.card.balance),0)}
}

// The offline statement example goes through the same currency, direction,
// status and merchant checks as an actual sandbox history response.
export function sandboxHistory(data,card) {
  sandbox(data.card_id===testCard(card) && Array.isArray(data.transactions))
  return data.transactions.map(t=>{
    sandbox(t.currency==='USD' && ['purchase','topup'].includes(t.type) && t.status==='SUCCESS' &&
      typeof t.amount==='number' && t.is_credit===(t.type==='topup') && (t.amount>0)===t.is_credit)
    const row={id:safeRef(t.id),kind:t.type,amount:usd(String(Math.abs(t.amount)))}
    if(t.type==='purchase' && expectedMerchant(t.merchant)) row.merchant=testMerchant
    return row
  })
}

export function sandboxClient({ key, secret }, transport = fetch) {
  sandbox(typeof key==='string' && /^izpk_test_[a-zA-Z0-9_-]{8,200}$/.test(key) &&
    typeof secret==='string' && /^izps_[a-zA-Z0-9_-]{8,200}$/.test(secret))
  const request=issuerRequest({key,secret},transport)
  async function send(path,payload,reference,card) {
    const data=await request(payload?'POST':'GET',path,payload,reference)
    const balance=path==='/api/v1/balance'
    // GET card and transaction history omit the top-level test marker.
    // Scope the exception to the exact test card on those two reads.
    const bound=card && !payload && data.card_id===testCard(card) &&
      (path==='/api/v1/cards/'+card+'/transactions' ||
        (path==='/api/v1/cards/'+card && data.card?.balance_source==='sandbox'))
    sandbox((data.sandbox===undefined || data.sandbox===true) && data.account_balance?.sandbox!==false &&
      (data.sandbox===true || (balance && data.account_balance?.sandbox===true) || bound))
    return data
  }
  async function account() {
    return accountSummary(await send('/api/v1/balance'))
  }
  return {
    mode:'sandbox',
    async accountName() {
      const data=await send('/api/v1/balance')
      sandbox(typeof data.company_name==='string' && data.company_name.length>0)
      return data.company_name
    },
    account,
    async pricing() { return (await account()).pricing },
    async fund(amount,reference) {
      cents(amount)
      sandbox(amount<=100000)
      const data=await send('/api/v1/sandbox/fund',{amount_usd:amount/100},reference)
      sandbox(usd(String(data.credited_usd))===amount)
      return usd(String(data.balance_usd),0)
    },
    async issue(reference) {
      const data=await send('/api/v1/cards/issue',{cardholder_email:testEmail,
        client_card_ref:reference,card_type:'visa_online',pay_currency:'balance'},reference)
      sandbox(!data.duplicate && (!data.client_card_ref || data.client_card_ref===reference))
      return cardSummary(data)
    },
    async findCard(ref) {
      const list=await request('GET','/api/v1/cards')
      sandbox(list.sandbox!==false && Array.isArray(list.cards) && list.cards.every(c=>testCard(c.card_id)))
      return assignedCard(list,safeRef(ref),testEmail,true)
    },
    async card(card) {
      const data=await send('/api/v1/cards/'+testCard(card),undefined,undefined,card)
      sandbox(data.card_id===card)
      sandbox(data.card?.balance_source===undefined || data.card.balance_source==='sandbox')
      return cardSummary(data)
    },
    async purchase(card,amount,reference) {
      cents(amount)
      check(amount<=500000,'bad_amount')
      const data=await send('/api/v1/sandbox/transaction',
        {card_id:testCard(card),amount:amount/100,merchant:testMerchant},reference)
      sandbox(data.status==='success' && (!data.card_id || data.card_id===card) && usd(String(data.amount))===amount &&
        (data.merchant===undefined || expectedMerchant(data.merchant)))
      return {id:safeRef(data.transaction_id),balance:usd(String(data.balance),0)}
    },
    async history(card) {
      const data=await send('/api/v1/cards/'+testCard(card)+'/transactions',undefined,undefined,card)
      return sandboxHistory(data,card)
    },
    async confirm(id,reference) {
      sandbox(typeof id==='string' && /^gwtest_[\w-]{1,128}$/.test(id))
      await send('/api/v1/sandbox/confirm',{payment_id:id},reference)
      return {confirmed:true}
    },
    async topup(card, gross, route, reference) {
      testCard(card)
      const data = await send('/api/v1/cards/'+card+'/topup',topupBody(gross,route),reference)
      const item = topupReceipt(data)
      check(item.gross===gross && data.card_id===card,'topup_mismatch')
      if (route==='direct') {
        check(data.funded_from!=='balance','unexpected_funding',
          'The test issuer used account balance. Check the credit before any further action.')
        const payment = data.payment
        sandbox(data.status==='pending_payment' && /^gwtest_[\w-]+$/.test(payment?.payment_id))
        check(usd(String(payment.pay_amount))===gross && payment.pay_currency==='usdtpoly' &&
          ['polygon','matic'].includes(payment.network),'invoice_mismatch')
        // Never return a synthetic sandbox payment address as a live destination.
        return { ...item, payment:payment.payment_id }
      }
      return item
    },
    async lookup(id,card) {
      const data=await send('/api/v1/topups/'+safeRef(id))
      sandbox(data.card_id===testCard(card))
      const item = topupReceipt(data)
      check(item.id===id,'topup_mismatch')
      return item
    }
  }
}
