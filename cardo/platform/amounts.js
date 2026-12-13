import { check } from './errors.js'

// Local fixture tariff. Amounts and limits are gross USD cents. A funded
// workspace can never borrow fees from an employee or a second workspace.
export const tariff = Object.freeze({ revision: 1, issue: 1000, bps: 250, networkFee: 10, minimum: 500 })
export const ceiling = 1_000_000
// Cardano mainnet policy ID + hex asset name, 6 decimals.
export const usdcx = '1f3aec8bfe7ea4fe14c5f121e2a92e301afe414147860d557cac7e345553444378'

export function cents(n, min = 1) {
  check(Number.isSafeInteger(n) && n >= min && n <= ceiling, 'bad_amount',
    `Enter an amount between $${(min / 100).toFixed(2)} and $10,000.`, 422)
  return n
}

export function usd(input, min = 1) {
  check(typeof input === 'string' && /^(0|[1-9][0-9]{0,4})(\.[0-9]{1,2})?$/.test(input),
    'bad_amount', 'Enter dollars and up to two decimal places.', 422)
  const [whole, part = ''] = input.split('.')
  return cents(Number(whole) * 100 + Number(part.padEnd(2, '0')), min)
}

function checkTariff(networkFee,bps) {
  cents(networkFee,0)
  check(Number.isSafeInteger(bps) && bps>=0 && bps<10000,'bad_rate')
}

export function cardLoad(gross,networkFee=tariff.networkFee,bps=tariff.bps) {
  cents(gross, tariff.minimum)
  checkTariff(networkFee,bps)
  const commission = Math.ceil(gross * bps / 10000)
  return { gross, commission, networkFee, net: gross - commission - networkFee }
}

export function grossForNet(net,networkFee=tariff.networkFee,bps=tariff.bps) {
  cents(net)
  checkTariff(networkFee,bps)
  return cents(Math.max(tariff.minimum,
    Math.ceil((net + networkFee) * 10000 / (10000 - bps))))
}

export function decimal(units, precision = 6) {
  const digits = BigInt(units).toString().padStart(precision + 1, '0')
  return (digits.slice(0, -precision) + '.' + digits.slice(-precision)).replace(/\.?0+$/, '')
}
