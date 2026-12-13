import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { base58, readExecution, readPreview } from '../near.js'
import { delivery, routeRequest, swapEvidence } from '../personal/networks.js'

const now=Date.parse('2026-12-12T21:00:00.000Z')
const owner='addr1v8wfpcg4qfhmnzprzysj6j9c53u5j56j8rvhyjp08s53s6g07rfjm'
const recipient='0x'+'ab'.repeat(20)
const hash='0x'+'a'.repeat(64)
const blockHash='0x'+'b'.repeat(64)
const units=20420000
const origin='f'.repeat(64)

function signed() {
  const {publicKey,privateKey}=generateKeyPairSync('ed25519')
  const request=routeRequest(2042,owner,recipient,now)
  const timestamp=new Date(now).toISOString()
  const quote={amountIn:'170000000',amountInFormatted:'170',amountInUsd:'20.88',minAmountIn:'168300000',
    amountOut:request.amount,amountOutFormatted:'20.42',amountOutUsd:'20.43',minAmountOut:request.amount,
    depositAddress:'addr1'+'q'.repeat(90),deadline:new Date(now+3*86400000).toISOString(),
    timeWhenInactive:new Date(now+900000).toISOString(),timeEstimate:30}
  const data={...request,...quote,timestamp}
  const digest=createHash('sha256').update(JSON.stringify(data,Object.keys(data).sort())).digest()
  const signature='ed25519:'+base58(sign(null,Buffer.from(base58(digest)),privateKey))
  const response={quoteRequest:{...request,appFees:[]},quote,signature,timestamp}
  return {response,request,publicKey}
}

test('K33 K34 | Verify an execution quote independently of a preview and never extend the local deadline',()=>{
  const {response,request,publicKey}=signed()
  const order=readExecution(response,request,now,publicKey)
  assert.equal(order.units,units)
  assert.equal(order.expires,now+600000)
  assert.equal(order.lovelace,170000000)
  const invalid={code:'untrusted_quote'}
  for(const change of [{amountIn:'155500000'},{amountOut:'20000000'},{depositAddress:owner},
    {deadline:request.deadline},{depositMemo:'other'},{timeEstimate:10},{timeWhenInactive:new Date(now).toISOString()}])
    assert.throws(()=>readExecution({...response,quote:{...response.quote,...change}},request,now,publicKey),invalid)
  for(const change of [{refundTo:'changed'},{recipient:hash},{appFees:[{}]},{dry:true}])
    assert.throws(()=>readExecution({...response,quoteRequest:{...response.quoteRequest,...change}},request,now,publicKey),invalid)
  assert.throws(()=>readExecution(response,request,now),invalid)
  assert.throws(()=>readExecution(response,request,now+60001,publicKey),invalid)
  assert.throws(()=>readPreview(response,request,now,publicKey),invalid)
  assert.throws(()=>routeRequest(2042,owner,'0x'+'1'.repeat(40),now),{code:'invalid_recipient'})
})

test('K33 K34 | Require the same signed order, its exact Cardano payment and a single destination transfer',()=>{
  const {response,request,publicKey}=signed()
  const order={...readExecution(response,request,now,publicKey),response,request}
  const swapDetails={originChainTxHashes:[{hash:origin}],destinationChainTxHashes:[{hash}],
    amountOut:String(units),depositedAmount:String(order.lovelace)}
  const reply={quoteResponse:response,status:'SUCCESS',swapDetails}
  assert.deepEqual(swapEvidence(order,origin,reply),{state:'sent',hash})
  assert.equal(swapEvidence(order,origin,{...reply,status:'PENDING_DEPOSIT'}).state,'pending')
  assert.equal(swapEvidence(order,origin,{...reply,status:'REFUNDED'}).state,'review')
  for(const changes of [{quoteResponse:{...response,signature:'other'}},{status:'UNKNOWN'},
    ...[{originChainTxHashes:[]},{destinationChainTxHashes:[{hash},{hash}]},{depositedAmount:'1'},{amountOut:'0'}]
      .map(x=>({swapDetails:{...swapDetails,...x}}))])
    assert.throws(()=>swapEvidence(order,origin,{...reply,...changes}),{code:'wrong_swap'})
})

test('K28 K33 K34 | Polygon credit requires the canonical finalized receipt and an exact USDT Transfer log',async()=>{
  const transfer={address:'0xc2132d05d31c914a87c6611c10748aeb04b58e8f',data:'0x'+units.toString(16).padStart(64,'0'),
    topics:['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef','0x'+'0'.repeat(64),
      '0x'+recipient.slice(2).padStart(64,'0')],transactionHash:hash,blockHash,removed:false}
  const receipt={transactionHash:hash,status:'0x1',blockHash,blockNumber:'0x15',logs:[transfer]}
  function confirm({chain='0x89',final='0x18',tx=receipt,canonical=blockHash}={}) {
    return delivery(hash,recipient,units,async(url,{method,params})=>{
      assert.equal(new URL(url).host,'polygon-bor-rpc.publicnode.com')
      const result=method==='eth_chainId'?chain:method==='eth_getTransactionReceipt'?tx:
        params[0]==='finalized'?{number:final,hash:blockHash}:{number:'0x15',hash:canonical,transactions:[hash]}
      return {jsonrpc:'2.0',id:1,result}
    })
  }
  assert.equal(await confirm(),true)
  assert.equal(await confirm({final:'0x10'}),false)
  assert.equal(await confirm({tx:null}),false)
  await assert.rejects(confirm({chain:'0x1'}),{code:'wrong_chain'})
  await assert.rejects(confirm({canonical:hash}),{code:'reorg'})
  for(const mutation of [{removed:true},{address:recipient},{transactionHash:blockHash},{data:hash},{topics:[]}])
    await assert.rejects(confirm({tx:{...receipt,logs:[{...transfer,...mutation}]}}),{code:'wrong_transfer'})
  await assert.rejects(confirm({tx:{...receipt,logs:[transfer,transfer]}}),{code:'wrong_transfer'})
})
