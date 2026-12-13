// All CIP-30 reads stay in the browser. Never derive a destination from a
// price, a URL parameter, cached state or an API response.
function requireWallet(condition) {
  if(!condition) throw Error('Check your Mainnet wallet and reconnect.')
}

export async function receivingAddress(wallet,bech32) {
  requireWallet(await wallet.getNetworkId()===1)
  const fresh=await wallet.getUnusedAddresses()
  requireWallet(Array.isArray(fresh))
  const reused=fresh.length===0
  const choices=reused?await wallet.getUsedAddresses({page:0,limit:1}):fresh
  requireWallet(Array.isArray(choices) && await wallet.getNetworkId()===1)
  const raw=choices[0]
  // CIP-19, key payment credentials only. Base (including a script stake
  // credential) and enterprise addresses have fixed lengths.
  requireWallet(typeof raw==='string' && /^(?:(?:01|21)[a-f0-9]{112}|61[a-f0-9]{56})$/i.test(raw))
  const bytes=Uint8Array.from(raw.match(/../g),s=>parseInt(s,16))
  const address=bech32.encode('addr',bech32.toWords(bytes),103)
  return {address,reused}
}

export async function copyAddress(wallet,bech32,shown,current,clipboard=navigator.clipboard) {
  const {address}=await receivingAddress(wallet,bech32)
  requireWallet(current() && address===shown)
  await clipboard.writeText(address)
}

// The wallet is authoritative for its current unspent outputs. These may
// include change. This is not a deposit receipt or a credit to Cardo.
export async function unspentAda(wallet,hash,cbor=globalThis.CBOR) {
  requireWallet(typeof hash==='string' && /^[a-f0-9]{64}$/.test(hash))
  requireWallet(await wallet.getNetworkId()===1)
  const rows=await wallet.getUtxos()
  requireWallet(Array.isArray(rows) && rows.length<=4096 && await wallet.getNetworkId()===1)
  cbor.setSizeLimits({maxArraySize:256,maxMapSize:4096,maxObjectSize:4096})
  const decoder=new cbor.Decoder({mapsAsObjects:false,useRecords:false,structuredClone:false})
  const seen=new Set()
  let sum=0n,size=0
  for(const row of rows){
    requireWallet(typeof row==='string' && row.length<=131072 && (size+=row.length)<=8388608 &&
      row.length%2===0 && /^[a-f0-9]+$/i.test(row))
    const item=decoder.decode(Uint8Array.from(row.match(/../g),s=>parseInt(s,16)))
    requireWallet(Array.isArray(item) && item.length===2 && Array.isArray(item[0]))
    const [[tx,index],output]=item
    requireWallet(tx instanceof Uint8Array && tx.length===32 && Number.isSafeInteger(index) && index>=0)
    if(Array.from(tx,n=>n.toString(16).padStart(2,'0')).join('')!==hash)continue
    requireWallet(!seen.has(index))
    seen.add(index)
    const field=n=>output instanceof Map?output.get(n):Array.isArray(output)?output[n]:null
    const address=field(0),value=field(1)
    requireWallet(address instanceof Uint8Array && (address[0]&15)===1 && address[0]<128)
    const coin=Array.isArray(value)?value[0]:value
    requireWallet((typeof coin==='bigint'||Number.isSafeInteger(coin)) && coin>0)
    sum+=BigInt(coin)
    requireWallet(sum<=45000000000000000n)
  }
  return sum
}
