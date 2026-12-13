import { check, Problem } from './errors.js'
import { decimal, usdcx } from './amounts.js'

// Mainnet unit, not a ticker. Never send an order or any wallet data to the
// aggregator. Its indicative price cannot be signed in the rehearsal.
export { usdcx }
const aggregator = 'https://agg-api.minswap.org/aggregator/estimate'

export function atomic(value) {
  check(typeof value === 'string' && /^(0|[1-9]\d{0,7})(\.\d{1,6})?$/.test(value),
    'invalid_price','Unexpected asset precision.',502)
  const [whole,part=''] = value.split('.')
  return Number(whole + part.padEnd(6,'0'))
}

function units(n) {
  check(typeof n==='string' && /^(0|[1-9]\d{0,13})$/.test(n),'invalid_pool','Invalid pool amount.',502)
  return Number(n)
}

export function readPool(pool, amount) {
  const native = pool?.tokens?.[usdcx]
  check(pool?.token_in===usdcx && pool.token_out==='lovelace' && pool.amount_in_decimal===false &&
    native?.decimals===6 && native.is_verified===true && native.token_id===usdcx &&
    pool.tokens?.lovelace?.decimals===6 && units(pool.amount_in)===amount &&
    Number.isFinite(pool.avg_price_impact) && Math.abs(pool.avg_price_impact)<=3,
  'invalid_pool','No verified Cardano liquidity for this amount.',502)
  const quoted=units(pool.amount_out)
  const floor=units(pool.min_amount_out)
  check(floor>0 && floor<=quoted && floor*100 >= quoted*99,'invalid_floor',undefined,502)
  return { unit:usdcx,input:decimal(amount), output:decimal(quoted), floor:decimal(floor),
    dexFee:decimal(units(pool.total_dex_fee)), aggregatorFee:decimal(units(pool.aggregator_fee===undefined?'0':pool.aggregator_fee)),
    deposit:decimal(units(pool.deposits)), impact:pool.avg_price_impact }
}

async function estimate(amount) {
  try {
    const r = await fetch(aggregator, {redirect:'error',method:'POST',signal:AbortSignal.timeout(7000),
      headers:{'Content-Type':'application/json'},body:JSON.stringify({amount:String(amount),
        token_in:usdcx,token_out:'lovelace',slippage:0.5,allow_multi_hops:false,amount_in_decimal:false})})
    if (!r.ok) throw Error()
    const parts=[]
    let length=0
    for await (const part of r.body) {
      length+=part.length
      if(length>131072) throw Error()
      parts.push(part)
    }
    return readPool(JSON.parse(Buffer.concat(parts)),amount)
  } catch(error) {
    if(error instanceof Problem) throw error
    throw new Problem(503,'dex_unavailable','USDCx pricing is temporarily unavailable.')
  }
}

// 1Click offers only ADA on Cardano. Start from its signed exact output, then
// size an indicative Cardano swap. Fees in ADA are separate from its output.
export async function fromUsdcx(quote, gross, getPool=estimate) {
  const required = atomic(quote.maxAda)
  if (quote.mode==='simulated') {
    return { ...quote, source:'Local model', dex:{ unit:'model',input:decimal(gross*10000),
      output:quote.maxAda,floor:quote.maxAda,dexFee:'0',aggregatorFee:'0',deposit:'0',impact:0 } }
  }
  const seed = gross*10000
  let dex=await getPool(seed)
  const ratio=(a,b)=>Number((BigInt(a)*BigInt(required)+BigInt(b)-1n)/BigInt(b))
  for(let i=0;i<2;i++) {
    const input=atomic(dex.input), floor=atomic(dex.floor)
    if (floor>=required && (i>0 || floor<=Math.ceil(required*1.002))) break
    const next=Math.ceil(ratio(input,floor)*1.0005)
    check(next<=Math.ceil(seed*1.12),'bad_spread','USDCx price exceeds the preview limit.',422)
    dex=await getPool(next)
  }
  check(atomic(dex.floor)>=required && Date.parse(quote.expiresAt)>Date.now()+5000,
    'quote_moved','Prices moved. Request a fresh estimate.',409)
  return { ...quote,source:'Minswap + NEAR 1Click',dex }
}
