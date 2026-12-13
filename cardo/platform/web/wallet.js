import { usdcx,decimal } from '../amounts.js'

function valid(test) {
  if(!test) throw Error('Unsupported Cardano balance.')
}
function quantity(n) {
  valid(typeof n==='bigint'||Number.isSafeInteger(n))
  const value=BigInt(n)
  valid(value>=0n && value<=0xffffffffffffffffn)
  return value
}
function hex(bytes) {
  valid(bytes instanceof Uint8Array)
  return Array.from(bytes,v=>v.toString(16).padStart(2,'0')).join('')
}

// CIP-30 getBalance returns a CBOR Value. Keep the wallet inventory in the
// browser. It is never evidence of a deposit or an authenticated account.
export function decodeBalance(value,network,cbor=globalThis.CBOR) {
  valid([0,1].includes(network) && typeof value==='string' && value.length>0 &&
    value.length<=131072 && value.length%2===0 && /^[a-f0-9]+$/i.test(value))
  cbor.setSizeLimits({maxArraySize:64,maxMapSize:4096,maxObjectSize:4096})
  const decoder=new cbor.Decoder({mapsAsObjects:false,useRecords:false,structuredClone:false})
  const decoded=decoder.decode(Uint8Array.from(value.match(/../g),v=>parseInt(v,16)))
  const parts=Array.isArray(decoded)?decoded:[decoded,new Map()]
  valid(parts.length===2 && parts[1] instanceof Map)
  const ada=quantity(parts[0])
  let stable=0n
  const policies=new Set()
  for(const [id,tokens] of parts[1]) {
    const policy=hex(id)
    valid(policy.length===56 && !policies.has(policy) && tokens instanceof Map)
    policies.add(policy)
    const names=new Set()
    for(const [name,units] of tokens) {
      const token=hex(name)
      valid(token.length<=64 && !names.has(token))
      names.add(token)
      const amount=quantity(units)
      if(policy+token===usdcx) stable=amount
    }
  }
  return {network,ada:decimal(ada),usdcx:network===1 ? decimal(stable) : null}
}

export async function walletBalance(id,wallets=globalThis.cardano) {
  return (await openWallet(id,wallets)).balance
}

export async function openWallet(id,wallets=globalThis.cardano) {
  if(!['lace','eternl'].includes(id) || !wallets?.[id]?.enable)
    throw Error('Open this page in a browser with the wallet extension.')
  try {
    const wallet=await wallets[id].enable()
    const network=await wallet.getNetworkId()
    const value=await wallet.getBalance()
    valid(network===await wallet.getNetworkId())
    return {balance:decodeBalance(value,network),wallet}
  } catch {
    throw Error('Wallet unavailable. Check the connection and selected network.')
  }
}

function micro(text) {
  valid(typeof text==='string' && /^\d+(\.\d{1,6})?$/.test(text))
  const [whole,fraction='']=text.split('.')
  return BigInt(whole+fraction.padEnd(6,'0'))
}

// A wallet can cover the displayed estimate and still lack network fees or
// the minimum ADA for a change output. Never present this as authorization.
export function shortfall(wallet,{asset,ada,expiry},now=Date.now()) {
  if(wallet.network!==1) throw Error('Live estimates require a mainnet balance. Your test wallet is unchanged.')
  if(!(Date.parse(expiry)>now)) throw Error('This estimate expired. Request a new price.')
  const assets=micro(asset)-micro(wallet.usdcx)
  const fees=micro(ada)-micro(wallet.ada)
  const missing=[]
  if(assets>0n) missing.push(decimal(assets)+' USDCx')
  if(fees>0n) missing.push(decimal(fees)+' ADA')
  return missing
}
