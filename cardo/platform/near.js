import { createHash, createPublicKey, verify } from 'node:crypto'
import { check, Problem } from './errors.js'
import { cents, decimal } from './amounts.js'

// The trial only calls preview(). It never receives a payment address.
export const polygon = 'nep141:pol-0xc2132d05d31c914a87c6611c10748aeb04b58e8f.omdep.near'
const ada = 'nep141:cardano.omft.near'
// Pricing candidates only. Only Polygon is wired to the local rehearsal.
// Fixed load fees are assumptions in cents from the Business planning sheet.
const destinations = [
  {network:'Polygon',chain:'pol',id:polygon,decimals:6,fee:10},
  {network:'BNB Smart Chain',chain:'bsc',id:'nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near',decimals:18,fee:10},
  {network:'Tron',chain:'tron',id:'nep141:tron-d28a265909efecdcee7c5028585214ea0b96f015.omft.near',decimals:6,fee:150},
  {network:'Ethereum',chain:'eth',id:'nep141:eth-0xdac17f958d2ee523a2206206994597c13d831ec7.omft.near',decimals:6,fee:200}
]
const endpoint = 'https://1click.chaindefuser.com/v0/quote'
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

function decode58(str, bytes) {
  if (typeof str !== 'string' || str.length > bytes * 2) throw Error('Invalid size')
  let n = 0n
  for (const c of str) {
    const index = alphabet.indexOf(c)
    if (index === -1) throw Error('Invalid alphabet')
    n = 58n * n + BigInt(index)
  }
  const buf = Buffer.from(n.toString(16).padStart(bytes * 2, '0'), 'hex')
  if (buf.length !== bytes || base58(buf) !== str) throw Error('Invalid encoding')
  return buf
}

export function base58(data) {
  let value = BigInt('0x' + data.toString('hex'))
  let result = ''
  while (value) {
    result = alphabet[Number(value % 58n)] + result
    value /= 58n
  }
  for (const b of data) {
    if (b !== 0) break
    result = '1' + result
  }
  return result
}

// Pinned from @defuse-protocol/one-click-sdk-typescript 0.1.26.
// https://docs.near-intents.org/integration/distribution-channels/1click-api/verify-quote-signature
const manager = createPublicKey({ format: 'der', type: 'spki', key: Buffer.concat([
  Buffer.from('302a300506032b6570032100', 'hex'),
  decode58('reYaWhvwu8Jzo3WUM3zhn6VrhuMEF4eADL17qtRVifc', 32)
]) })

export function priceCandidates(tokens) {
  const matches=(id,chain,decimals,symbol)=>tokens.filter(t=>t.assetId===id && t.blockchain===chain &&
    t.symbol===symbol && t.decimals===decimals).length===1
  check(Array.isArray(tokens) && matches(ada,'cardano',6,'ADA'),'unknown_source')
  return destinations.map(d=>({...d,available:matches(d.id,d.chain,d.decimals,'USDT')}))
}

export function previewRequest(gross, now, token=polygon) {
  const dest=destinations.find(d=>d.id===token)
  check(dest,'invalid_destination')
  return {
    dry: true, swapType: 'EXACT_OUTPUT', slippageTolerance: 100,
    originAsset: ada, depositType: 'ORIGIN_CHAIN', destinationAsset: dest.id,
    amount: String(BigInt(cents(gross,500))*10n**BigInt(dest.decimals-2)),
    refundTo: 'addr1v8wfpcg4qfhmnzprzysj6j9c53u5j56j8rvhyjp08s53s6g07rfjm',
    refundType: 'ORIGIN_CHAIN',
    recipient: dest.chain==='tron'?'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb':'0x1111111111111111111111111111111111111111',
    recipientType: 'DESTINATION_CHAIN',
    deadline: new Date(now + 600000).toISOString(), quoteWaitingTimeMs: 3000
  }
}

const fields = ['amountIn', 'amountInFormatted', 'amountInUsd', 'minAmountIn',
  'amountOut', 'amountOutFormatted', 'amountOutUsd', 'minAmountOut']

function valid(ok) {
  check(ok, 'untrusted_quote', 'The price could not be verified. Request a new quote.', 502)
}

export function readPreview(response, expected, now, key = manager) {
  valid(expected.dry===true)
  return verified(response,expected,now,key)
}

// No transport here. Executable orders must bind both destinations.
export function readExecution(response,expected,now,key=manager) {
  valid(expected.dry===false && expected.destinationAsset===polygon &&
    expected.depositType==='ORIGIN_CHAIN' && expected.refundType==='ORIGIN_CHAIN' &&
    expected.recipientType==='DESTINATION_CHAIN' && expected.slippageTolerance===100)
  return verified(response,expected,now,key)
}

// SDK 0.1.26 buildSignedQuote. Execution fields are covered only on a
// non-dry quote. No memo routes, optional fees or extensions from the caller.
function verified(response, expected, now, key) {
  try {
    const { quoteRequest: echo, quote, timestamp, signature } = response
    const dest=destinations.find(d=>d.id===expected.destinationAsset)
    valid(expected.swapType === 'EXACT_OUTPUT' && dest && expected.originAsset === ada)
    valid(Object.entries(expected).every(([k, v]) => echo[k] === v))
    // 1Click can echo absent routing fields as null. The SDK omits them
    // from the signed payload. Never accept an actual alternate recipient.
    const extras = { depositMode: 'SIMPLE', confidentiality: 'public', insured: false,
      virtualChainRecipient:null,virtualChainRefundRecipient:null,referral:null }
    valid(Object.keys(echo).every(k => Object.hasOwn(expected, k) ||
      (Object.hasOwn(extras,k) && echo[k] === extras[k]) ||
      (k === 'appFees' && Array.isArray(echo.appFees) && echo.appFees.length === 0)))
    valid(!('depositMemo' in quote))
    if(expected.dry) valid(!('depositAddress' in quote))
    else valid(typeof quote.depositAddress==='string' && quote.depositAddress.length<=120 &&
      quote.depositAddress.startsWith('addr1') && quote.depositAddress!==expected.refundTo &&
      typeof quote.deadline==='string')
    const issued = Date.parse(timestamp)
    valid(timestamp === new Date(issued).toISOString() && issued <= now + 10000 &&
      issued > now - 60000 && Date.parse(expected.deadline) > now)
    valid(fields.every(k => typeof quote[k] === 'string' && /^\d{1,24}(\.\d{1,24})?$/.test(quote[k])))
    const payload = { ...expected, timestamp }
    for (const k of fields) payload[k] = quote[k]
    if(!expected.dry) {
      for(const k of ['depositAddress','deadline','timeWhenInactive','timeEstimate','refundFee','withdrawFee']) {
        if(quote[k]) {
          valid(typeof quote[k]==='string' || Number.isFinite(quote[k]))
          payload[k]=quote[k]
        }
      }
    }
    const canonical = JSON.stringify(payload, Object.keys(payload).sort())
    const digest = createHash('sha256').update(canonical).digest()
    const bytes = decode58(signature.replace(/^ed25519:/, ''), 64)
    valid(verify(null, Buffer.from(base58(digest)), key, bytes))
    valid(quote.amountOut === expected.amount && quote.minAmountOut === expected.amount)
    const maximum = BigInt(quote.amountIn)
    const minimum = BigInt(quote.minAmountIn)
    valid(minimum > 0n && minimum <= maximum && maximum <= 1_000_000_000_000n)
    if(!expected.dry) {
      // The signed address lifetime can extend days past our order. Do not
      // extend the locally issued deadline when the two fields differ.
      const expires=Math.min(Date.parse(expected.deadline),Date.parse(quote.deadline))
      const inactive=quote.timeWhenInactive ? Date.parse(quote.timeWhenInactive) : expires
      valid(Math.min(expires,inactive)>now+90000 && BigInt(expected.amount)<=BigInt(Number.MAX_SAFE_INTEGER))
      return {mode:'execution',address:quote.depositAddress,expires:Math.min(expires,inactive),
        lovelace:Number(maximum),units:Number(expected.amount),digest:digest.toString('hex')}
    }
    return { source: 'NEAR 1Click', mode: 'preview', asset: 'USDT', network: dest.network,
      issuedAt: timestamp, expiresAt: new Date(issued + 60000).toISOString(),
      output: decimal(expected.amount,dest.decimals), maxAda: decimal(maximum), minAda: decimal(minimum),
      bufferAda: decimal(maximum - minimum), inputUsd: quote.amountInUsd, digest: digest.toString('hex') }
  } catch {
    valid(false)
  }
}

export async function preview(gross, token=polygon) {
  const request = previewRequest(gross, Date.now(),token)
  try {
    const response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(9000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request)
    })
    if (!response.ok) throw Error('Unavailable')
    const parts = []
    let length = 0
    for await (const part of response.body) {
      length += part.length
      if (length > 32768) throw Error('Price response too large')
      parts.push(part)
    }
    return readPreview(JSON.parse(Buffer.concat(parts)), request, Date.now())
  } catch (error) {
    if (error instanceof Problem) throw error
    throw new Problem(503, 'price_unavailable', 'No current quote. Check back shortly.')
  }
}
