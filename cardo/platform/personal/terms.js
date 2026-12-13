import { cents, grossForNet } from '../amounts.js'
import { check } from '../errors.js'
import { example } from '../sandbox-example.js'

export function terms(pricing,policy) {
  const {issue,rateBps,polygon}=pricing
  const target=cents(policy.target??example.target,500)
  const purchase=cents(policy.purchase??example.purchase)
  check(purchase<=target,'bad_amount','Choose a purchase within the requested balance.')
  const gross=grossForNet(target,polygon,rateBps)
  const credit=cents(issue+gross)
  const fee=policy.mode==='live'?policy.depositFee:0
  const deposit=cents(credit+fee)
  if(policy.mode==='live') check(deposit>=policy.minimumDeposit && deposit<=policy.maxDeposit,
    'deposit_limit','The required amount is outside the approved deposit limits.')
  return {issue,rateBps,polygon,target,purchase,gross,credit,fee,deposit}
}
