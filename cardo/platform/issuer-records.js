import { check } from './errors.js'
import { cents, usd } from './amounts.js'

export function reference(value) {
  check(typeof value==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(value),'issuer_reference')
  return value
}

export function accountSummary(data) {
  const p=data.pricing
  const issue=usd(String(p.visa_us_issue_usd??p.visa_issue_usd),0)
  // visa_online is returned under the legacy visa_us name. Do not authorize
  // a price if an account distinguishes the two products ambiguously.
  check(issue===usd(String(p.visa_issue_usd),0),'ambiguous_tariff')
  const rateBps=usd(String(p.visa_topup_commission_pct),0)
  check(rateBps<10000,'bad_rate')
  return {pricing:{issue,rateBps,polygon:usd(String(p.topup_network_fee_by_network.polygon),0)},
    available:data.account_balance?usd(String(data.account_balance.balance_usd),0):null}
}

export function topupBody(gross,route) {
  const amount=cents(gross,500)/100
  if(route==='direct') return {amount,pay_currency:'usdtpoly'}
  check(route==='balance','unsupported_route')
  return {amount,pay_currency:'balance',network:'polygon'}
}

export function topupReceipt(data) {
  check(['credited','pending','pending_payment','paid_pending_credit','underpaid','expired','failed']
    .includes(data.status),'unknown_state')
  const item={id:reference(data.topup_id),state:data.status,gross:usd(String(data.amount_usd),500),
    net:usd(String(data.amount_on_card),0)}
  check(item.net<=item.gross,'topup_mismatch')
  if(data.transaction_id) item.transaction=reference(data.transaction_id)
  return item
}

// Older receipts use the funding ID as the statement ID. A new ID may be
// assigned asynchronously, but two explicit transaction IDs must agree.
export function topupTransaction(load,credit) {
  check(load.id===credit.id && load.net===credit.net && load.gross===credit.gross &&
    (!load.transaction || !credit.transaction || load.transaction===credit.transaction),
    'topup_mismatch','The top-up references disagree. Check the original credit with the issuer.')
  return reference(load.transaction??credit.transaction??load.id)
}

// GET /cards is the masked list. Single-card GET can include PAN and CVV.
// Never substitute an arbitrary card or resolve a duplicate client reference.
export function assignedCard(data,ref,email,test) {
  check(Array.isArray(data.cards) && data.total===data.cards.length,'incomplete_list')
  const rows=data.cards.filter(c=>c.client_card_ref===ref)
  if(!rows.length) return null
  const [c]=rows
  check(rows.length===1 && c.cardholder_email===email && c.brand==='visa' &&
    reference(c.card_id).startsWith('card_') && c.card_id.startsWith('card_test_')===test,'wrong_card')
  check(c.issue_status==='paid_pending_issue'||c.issue_status==='issued','issue_review')
  if(c.issue_status==='paid_pending_issue') return null
  check(c.payment_status==='paid' && typeof c.last4==='string' && /^\d{4}$/.test(c.last4) &&
    c.is_frozen===false && usd(String(c.pending_topup),0)===0,'card_unavailable')
  return {card:c.card_id,tail:c.last4,available:usd(String(c.balance),0)}
}
