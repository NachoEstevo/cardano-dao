import { cardLoad, decimal, grossForNet, usd } from './amounts.js'
import { priceCandidates, preview } from './near.js'
import { fromUsdcx, atomic } from './usdcx.js'

// User-triggered read-only comparison. No user identifiers, no order or wallet,
// no saved quote files and no automatic route selection.
const dollars=cents=>(cents/100).toFixed(2)
try {
  const target=usd(process.argv[2] ?? '20',500)
  const response=await fetch('https://1click.chaindefuser.com/v0/tokens',
    {redirect:'error',signal:AbortSignal.timeout(10000)})
  if(!response.ok) throw Error('Catalog unavailable')
  const tokens=await response.json()
  const candidates=priceCandidates(tokens)
  console.log('Cardano assets offered by 1Click:',tokens.filter(t=>t.blockchain==='cardano').map(t=>t.symbol).join(', '))
  console.log('Indicative only. Target card credit USD '+dollars(target)+'. Modeled 2.5% load fee plus fixed route fee.')
  console.log('No issuance, Cardano network fees, prior debt or purchase fees included. No funds moved.')
  const rows=[]
  for(const route of candidates) {
    const gross=grossForNet(target,route.fee)
    const load=cardLoad(gross,route.fee)
    const row={network:route.network,feeUSD:dollars(gross-load.net),grossUSDT:dollars(gross),
      creditUSD:dollars(load.net)}
    if(!route.available) { rows.push({...row,status:'token unavailable'});continue }
    try {
      const q=await fromUsdcx(await preview(gross,route.id),gross)
      rows.push({...row,USDCx:q.dex.input,ADAfees:decimal(atomic(q.dex.dexFee)+atomic(q.dex.aggregatorFee)),
        ADAdeposit:q.dex.deposit,ADAfloor:q.dex.floor,ADAbudget:q.maxAda,asOf:q.issuedAt,
        status:'estimate'})
    } catch(error) {
      rows.push({...row,status:error.code ?? 'failed'})
    }
  }
  console.table(rows)
  if(!rows.some(r=>r.status==='estimate')) process.exitCode=1
} catch(error) {
  console.error(error.code ?? 'catalog_unavailable')
  process.exitCode=1
}
