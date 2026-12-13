import { usd } from './amounts.js'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { sandboxClient } from './izipay.js'
import { rehearse } from './issuer-rehearsal.js'
import { check } from './errors.js'

try {
  const [name,route='balance',option,...extra]=process.argv.slice(2)
  check(extra.length===0 && (!option || option==='--temporary-webhooks') &&
    /^[a-z0-9][a-z0-9_-]{5,40}$/.test(name??'') && route==='balance','invalid_run')
  const auth={key:process.env.IZIPAY_SANDBOX_KEY,secret:process.env.IZIPAY_SANDBOX_SECRET}
  const run=api=>rehearse(api,join(homedir(),'.kado','issuer-test'),name,route,
    process.env.CARDO_PURCHASE_USD ? usd(process.env.CARDO_PURCHASE_USD) : undefined)
  if(option) {
    const {withSandboxDelivery}=await import('./dev/sandbox-delivery.js')
    const {result,received}=await withSandboxDelivery(auth,run)
    console.log(result)
    check(['card.issued','topup.completed','card.transaction'].every(e=>received.includes(e)),'missing_delivery')
  } else console.log(await run(sandboxClient(auth)))
} catch(error) {
  const codes=['invalid_run','review_required','sandbox_required','issuer_uncertain','invoice_mismatch',
    'missing_delivery','webhook_unreachable','webhook_scope','webhook_still_active','webhook_cleanup']
  console.error(codes.includes(error.code)?error.code:'check_failed',
    'Review the existing test run before any further action. Never switch to a live key.')
  process.exitCode=1
}
