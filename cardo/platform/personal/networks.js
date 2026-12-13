import { check, Problem } from '../errors.js'
import { checkInputs, checkTip, included, checkAddress } from '../../cardano/lace-payment.js'
import { readExecution, previewRequest, priceCandidates, polygon } from '../near.js'

const near='https://1click.chaindefuser.com/v0/'
const polygonRpc='https://polygon-bor-rpc.publicnode.com'
const transfer='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const usdt=polygon.slice('nep141:pol-'.length).split('.')[0]
const evmHash=/^0x[0-9a-f]{64}$/
const evmAddress=/^0x[0-9a-f]{40}$/

async function json(url,body,token) {
  try {
    const headers=body?{'Content-Type':'application/json'}:{}
    if(token) {
      check(url.startsWith('https://preprod.koios.rest/api/v1/'),'wrong_provider')
      headers.Authorization='Bearer '+token
    }
    const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(10000),headers,
      ...(body?{method:'POST',body:JSON.stringify(body)}:{})})
    if(!r.ok) throw Error()
    let size=0
    const pieces=[]
    for await(const part of r.body) {
      if((size+=part.length)>4*1024*1024) throw Error()
      pieces.push(part)
    }
    return JSON.parse(Buffer.concat(pieces))
  } catch {
    throw new Problem(503,'chain_unavailable','Network unavailable. Check the current payment before trying anything else.')
  }
}

export function cardano(network,read=json) {
  check(['Mainnet','Preprod'].includes(network),'wrong_network')
  const base='https://'+(network==='Mainnet'?'api':'preprod')+'.koios.rest/api/v1/'
  async function head() {
    const [tip]=await read(base+'tip')
    checkTip(network,tip,Date.now())
    return tip
  }
  return {
    head,
    async parameters() {
      const [tip,[params]]=await Promise.all([head(),read(base+
        'epoch_params?order=epoch_no.desc&limit=1&select=epoch_no,min_fee_a,min_fee_b,coins_per_utxo_size')])
      check(params?.epoch_no===tip.epoch_no,'stale_chain')
      return params
    },
    async unspent(inputs) {
      const rows=await read(base+'utxo_info',{_utxo_refs:inputs.map(i=>i.ref),_extended:true})
      checkInputs(inputs,rows)
    },
    async confirmed(payment) {
      const [tip,rows]=await Promise.all([head(),read(base+'tx_cbor',{_tx_hashes:[payment.id]})])
      check(Array.isArray(rows) && rows.length<=1,'wrong_payment')
      return included(payment,rows[0],tip,network==='Mainnet'?5:2)?rows[0].block_height:null
    }
  }
}

export function preprod(token) {
  return cardano('Preprod',(url,body)=>json(url,body,token))
}

export function routeRequest(gross,owner,recipient,now) {
  checkAddress(owner,'Mainnet')
  check(evmAddress.test(recipient) && !/^0x([a-f0-9])\1{39}$/.test(recipient) && recipient!==usdt,
    'invalid_recipient','Verify the Polygon funding address with the issuer.')
  return {...previewRequest(gross,now),dry:false,refundTo:owner,recipient}
}

export async function requestOrder(gross,owner,recipient,read=json) {
  return pricedOrder(routeRequest(gross,owner,recipient,Date.now()),read)
}

// An issuer invoice is denominated in micro-USDT. Keep its exact amount,
// even when the on-chain price has more than two decimal places.
export function invoiceRequest(units,owner,recipient,now) {
  // The $5 minimum applies to gross USD. Our adapter allows a 1% price
  // difference, so the exact signed output may be as low as 4.95 USDT.
  check(Number.isSafeInteger(units) && units>=4_950_000 && units<=10_000_000_000,'invalid_invoice')
  const route=routeRequest(Math.max(500,Math.floor(units/10000)),owner,recipient,now)
  return {...route,amount:String(units)}
}

export async function requestInvoiceOrder(units,owner,recipient,read=json) {
  return pricedOrder(invoiceRequest(units,owner,recipient,Date.now()),read)
}

async function pricedOrder(request,read) {
  const candidates=priceCandidates(await read(near+'tokens'))
  check(candidates.some(t=>t.id===polygon && t.available),'route_unavailable')
  const response=await read(near+'quote',request)
  const order=readExecution(response,request,Date.now())
  checkAddress(order.address,'Mainnet')
  return {...order,request,response}
}

export function swapEvidence(order,tx,status) {
  // The signature authenticates the quote, not mutable status fields. Pin
  // that quote and independently verify each chain before accepting a credit.
  const q=status.quoteResponse
  check(q?.signature===order.response.signature && q.timestamp===order.response.timestamp &&
    q.quote?.depositAddress===order.address && q.quoteRequest?.recipient===order.request.recipient &&
    q.quoteRequest?.refundTo===order.request.refundTo && q.quote?.amountOut===String(order.units),
    'wrong_swap','The provider returned a different order. Do not send again.')
  if(['KNOWN_DEPOSIT_TX','PENDING_DEPOSIT','PROCESSING','INCOMPLETE_DEPOSIT'].includes(status.status))
    return {state:'pending'}
  if(['FAILED','REFUNDED'].includes(status.status)) return {state:'review'}
  const d=status.swapDetails
  check(status.status==='SUCCESS' && d?.originChainTxHashes?.some(t=>t.hash===tx) &&
    d.amountOut===String(order.units) && d.destinationChainTxHashes?.length===1 &&
    evmHash.test(d.destinationChainTxHashes[0].hash) &&
    (!d.depositedAmount || d.depositedAmount===String(order.lovelace)),
    'wrong_swap','Payment references do not match. Do not send again.')
  return {state:'sent',hash:d.destinationChainTxHashes[0].hash}
}

export async function swapStatus(order,tx,read=json) {
  return swapEvidence(order,tx,await read(near+'status?depositAddress='+encodeURIComponent(order.address)))
}

async function rpc(method,params,read) {
  const answer=await read(polygonRpc,{jsonrpc:'2.0',id:1,method,params})
  check(answer.id===1 && answer.jsonrpc==='2.0' && !answer.error && Object.hasOwn(answer,'result'),'rpc_unavailable')
  return answer.result
}
export async function polygonReady(read=json) {
  check(await rpc('eth_chainId',[],read)==='0x89','wrong_chain')
  const block=await rpc('eth_getBlockByNumber',['finalized',false],read)
  check(evmHash.test(block?.hash) && /^0x[0-9a-f]+$/.test(block?.number),'rpc_unavailable')
  return BigInt(block.number)
}

export async function delivery(hash,recipient,units,read=json) {
  check(evmHash.test(hash) && evmAddress.test(recipient) && Number.isSafeInteger(units) && units>0,'invalid_delivery')
  const [final,receipt]=await Promise.all([polygonReady(read),rpc('eth_getTransactionReceipt',[hash],read)])
  if(!receipt) return false
  check(receipt.transactionHash===hash && receipt.status==='0x1' && evmHash.test(receipt.blockHash) &&
    /^0x[0-9a-f]+$/.test(receipt.blockNumber),'wrong_transfer')
  if(BigInt(receipt.blockNumber)>final) return false
  const block=await rpc('eth_getBlockByNumber',[receipt.blockNumber,false],read)
  check(block?.hash===receipt.blockHash && block.number===receipt.blockNumber &&
    block.transactions?.includes(hash),'reorg')
  const matches=receipt.logs.filter(l=>l.address?.toLowerCase()===usdt && l.topics?.[0]===transfer &&
    l.topics[2]?.toLowerCase()==='0x'+recipient.slice(2).padStart(64,'0'))
  const [log]=matches
  check(matches.length===1 && log.removed===false && log.transactionHash===hash &&
    log.blockHash===receipt.blockHash && log.topics.length===3 &&
    evmHash.test(log.data) && BigInt(log.data)===BigInt(units),'wrong_transfer',
    'The confirmed USDT transfer does not match this order. Do not send again.')
  return true
}
