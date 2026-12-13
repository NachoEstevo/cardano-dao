import { cents, grossForNet } from '../amounts.js'
import { check } from '../errors.js'

const target=1000

export function terms(pricing,policy) {
  const {issue,rateBps,polygon}=pricing
  const gross=grossForNet(target,polygon,rateBps)
  const credit=cents(issue+gross)
  const fee=policy.mode==='live'?policy.depositFee:0
  const deposit=cents(credit+fee)
  if(policy.mode==='live') check(deposit>=policy.minimumDeposit && deposit<=policy.maxDeposit,
    'deposit_limit','The required amount is outside the approved deposit limits.')
  return {issue,rateBps,polygon,target,gross,credit,fee,deposit}
}
