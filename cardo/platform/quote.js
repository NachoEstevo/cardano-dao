import { grossForNet, cardLoad, usd } from './amounts.js'
import { preview } from './near.js'
import { fromUsdcx } from './usdcx.js'

try {
  const target = usd(process.argv[2] ?? '20')
  const fee = cardLoad(grossForNet(target))
  let result = await preview(fee.gross)
  if (process.argv[3] === 'USDCx') result = await fromUsdcx(result, fee.gross)
  console.log(JSON.stringify({ ...result, simulatedCardCents: fee }, null, 2))
} catch (err) {
  console.error(err.code ?? 'quote_failed')
  process.exitCode = 1
}
