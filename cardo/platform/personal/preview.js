import { tariff, usd, cardLoad, grossForNet, cents } from '../amounts.js'
import { Problem, check } from '../errors.js'
import { preview } from '../near.js'
import { terms } from './terms.js'
import { exampleStatement } from './receipt-example.js'

export function previewAmount(query) {
  const params=new URLSearchParams(query)
  check(!params.size || (params.size===1 && params.has('amount')), 'bad_request', 'Enter a USD amount.', 400)
  return params.get('amount')
}

// Reuse the personal fee calculation with the trial's example tariff.
// A price failure never creates an order or a substitute ADA price.
export function estimate(price = preview) {
  const sample = terms({issue:tariff.issue, rateBps:tariff.bps, polygon:tariff.networkFee}, {mode:'preview'})
  return {
    example:exampleStatement,
    async view(amount) {
      const target = amount === null ? sample.target : usd(amount, tariff.minimum)
      const gross = grossForNet(target, sample.polygon, sample.rateBps)
      const deposit = cents(sample.issue + gross)
      const {net} = cardLoad(gross, sample.polygon, sample.rateBps)
      const result = {mode:'preview', terms:{issue:sample.issue, gross, deposit, net}}
      try {
        const quote = await price(deposit)
        check(quote.mode === 'preview', 'untrusted_quote', 'The estimate could not be verified.', 502)
        return {...result, quote}
      } catch (error) {
        if (!(error instanceof Problem) || !['price_unavailable','untrusted_quote'].includes(error.code)) throw error
        return {...result, quote:null, error:error.code}
      }
    }
  }
}
