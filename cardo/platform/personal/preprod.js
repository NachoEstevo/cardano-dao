import { randomBytes } from 'node:crypto'
import { buildPayment, selectInputs, walletOwner } from '../../cardano/lace-payment.js'
import { check } from '../errors.js'

// Only return a fee estimate. Do not expose a signable transaction, private
// wallet state or an endpoint for submission in the public walkthrough.
export function inspectPreprod(chain) {
  return async input => {
    if (!input) {
      const tip = await chain.head()
      return {block:tip.block_height, slot:tip.abs_slot, time:tip.block_time}
    }
    check(input.op==='review' && input.networkId===0,'wrong_network','Select Cardano Preprod in Lace.')
    const owner = walletOwner(input.owner,'Preprod')
    const lovelace = 2_000_000
    const inputs = selectInputs(input.utxos,owner,'Preprod',lovelace)
    await chain.unspent(inputs)
    const params = await chain.parameters()
    const now = Date.now()
    const {fee} = buildPayment({network:'Preprod',owner,recipient:owner,inputs,lovelace,params,
      now,expires:now+600000,digest:randomBytes(32).toString('hex')})
    return {fee,lovelace}
  }
}
