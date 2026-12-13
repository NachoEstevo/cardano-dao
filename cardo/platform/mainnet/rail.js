import { attachWitness,buildPayment,selectInputs,signUntil,walletHex,walletOwner } from '../../cardano/lace-payment.js'
import { check } from '../errors.js'
import { cardano,delivery,invoiceRequest,polygonReady,requestInvoiceOrder,swapStatus } from '../personal/networks.js'
import { readExecution } from '../near.js'

const network='Mainnet'
const mismatch='Payment details changed. Do not send funds.'

function validateInvoice(invoice,now) {
  check(typeof invoice?.paymentId==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(invoice.paymentId) &&
    typeof invoice.recipient==='string' && /^0x[0-9a-f]{40}$/.test(invoice.recipient) &&
    Number.isSafeInteger(invoice.expires),'invalid_invoice',mismatch)
  // Leave time for source confirmations, conversion and credit at the issuer.
  check(invoice.expires>now+30*60_000,'invoice_expired','The invoice is too close to expiry. Check the original order.')
}

// Only the server holds this record. Rebuild the signed quote request from
// the original invoice, and verify it at its receipt time, including when a
// later status lookup follows a restart or a serialization round trip.
function verifyOrder({order,invoice,payment,received},key) {
  validateInvoice(invoice,received)
  const start=Date.parse(order.request.deadline)-600000
  check(Number.isSafeInteger(start) && Math.abs(start-received)<60000,'wrong_swap',mismatch)
  const expected=invoiceRequest(invoice.units,payment.owner,invoice.recipient,start)
  const parsed=readExecution(order.response,expected,received,key)
  check(Object.entries(expected).every(([k,v])=>order.request[k]===v) &&
    Object.entries(parsed).every(([k,v])=>order[k]===v) &&
    payment.to===parsed.address && payment.amount===parsed.lovelace &&
    payment.ownerHex===walletHex(payment.owner) && payment.expires<=parsed.expires &&
    payment.signUntil===signUntil(payment),'wrong_swap',mismatch)
}

export function createRail({chain=cardano(network),ready=polygonReady,quote=requestInvoiceOrder,
  status=swapStatus,delivered=delivery,clock=Date.now,quoteKey}={}) {
  async function prepare({invoice,owner:hex,utxos,networkId}) {
    check(networkId===1,'wrong_network','Select Cardano Mainnet in Lace.')
    const owner=walletOwner(hex,network)
    validateInvoice(invoice,clock())
    invoiceRequest(invoice.units,owner,invoice.recipient,clock())
    // Do not request an executable quote with an empty or unsupported wallet.
    selectInputs(utxos,owner,network,1_000_000)
    const [params]=await Promise.all([chain.parameters(),ready()])
    const order=await quote(invoice.units,owner,invoice.recipient)
    const received=clock()
    const inputs=selectInputs(utxos,owner,network,order.lovelace)
    await chain.unspent(inputs)
    const built=buildPayment({network,owner,recipient:order.address,inputs,
      lovelace:order.lovelace,expires:order.expires,digest:order.digest,params,now:clock()})
    const payment={...built,owner,ownerHex:walletHex(owner),to:order.address,
      amount:order.lovelace,signUntil:signUntil(built)}
    const prepared={invoice,order,payment,received}
    verifyOrder(prepared,quoteKey)
    return prepared
  }

  function seal(prepared,witness) {
    verifyOrder(prepared,quoteKey)
    return attachWitness(prepared.payment,witness,clock())
  }

  async function inspect(prepared) {
    verifyOrder(prepared,quoteKey)
    const {payment,order,invoice}=prepared
    const block=await chain.confirmed(payment)
    if(!block)return {state:clock()>payment.expires+300000?'review':'pending'}
    const result=await status(order,payment.id)
    if(result.state==='review')return {state:'review',block}
    if(result.state==='pending')return {state:clock()>invoice.expires?'review':'pending',block}
    check(result.state==='sent','wrong_swap',mismatch)
    const polygonTx=result.hash
    const final=await delivered(polygonTx,invoice.recipient,invoice.units)
    return {state:final?'delivered':'pending',block,polygonTx}
  }

  return {prepare,seal,inspect}
}

export const mainnetRail=createRail()
