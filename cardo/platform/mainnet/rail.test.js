import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash,generateKeyPairSync,sign } from 'node:crypto'
import { CML,credentialToAddress } from '../../cardano/node_modules/@lucid-evolution/lucid/dist/index.js'
import { base58 } from '../near.js'
import { invoiceRequest } from '../personal/networks.js'
import { createRail } from './rail.js'

function fixture() {
  const state={time:Date.now(),quotes:0,block:null,swap:'pending',final:false}
  const {publicKey,privateKey}=generateKeyPairSync('ed25519')
  const sk=CML.PrivateKey.generate_ed25519()
  const address=key=>credentialToAddress('Mainnet',{type:'Key',hash:key.to_public().hash().to_hex()})
  const owner=CML.Address.from_bech32(address(sk))
  const to=address(CML.PrivateKey.generate_ed25519())
  const utxo=CML.TransactionUnspentOutput.new(
    CML.TransactionInput.new(CML.TransactionHash.from_hex('a'.repeat(64)),2n),
    CML.TransactionOutput.new(owner,CML.Value.from_coin(190000000n))).to_cbor_hex()
  const invoice={paymentId:'gw_invoice_123',recipient:'0x'+'ab'.repeat(20),units:10001023,expires:state.time+86400000}
  const input={invoice,owner:owner.to_hex(),networkId:1,utxos:[utxo]}
  const polygonTx='0x'+'b'.repeat(64)
  const chain={
    parameters:async()=>({min_fee_a:44,min_fee_b:155381,coins_per_utxo_size:'4310'}),
    unspent:async inputs=>{assert.equal(inputs.length,1);assert.equal(inputs[0].address,owner.to_bech32())},
    confirmed:async payment=>{assert.equal(payment.id,state.tx);return state.block}
  }
  function quote(units,refund,recipient) {
    state.quotes++
    assert.equal(units,invoice.units)
    assert.equal(refund,owner.to_bech32())
    assert.equal(recipient,invoice.recipient)
    const request=invoiceRequest(units,refund,recipient,state.time)
    const timestamp=new Date(state.time).toISOString()
    const quote={amountIn:'83000000',minAmountIn:'82200000',amountInFormatted:'83',amountInUsd:'10.3',
      amountOut:String(units),minAmountOut:String(units),amountOutFormatted:'10.001023',amountOutUsd:'10.00',
      depositAddress:to,deadline:request.deadline,timeEstimate:45}
    const fields={...request,...quote,timestamp}
    const digest=createHash('sha256').update(JSON.stringify(fields,Object.keys(fields).sort())).digest()
    const signature='ed25519:'+base58(sign(null,Buffer.from(base58(digest)),privateKey))
    const quoteRequest={...request,virtualChainRecipient:null,virtualChainRefundRecipient:null,referral:null}
    return {mode:'execution',request,response:{quoteRequest,quote,timestamp,signature},
      units,digest:digest.toString('hex'),lovelace:83000000,address:to,expires:state.time+600000}
  }
  const rail=createRail({clock:()=>state.time,chain,ready:async()=>1n,quote,quoteKey:publicKey,
    status:async(order,tx)=>{
      assert.equal(tx,state.tx)
      assert.equal(order.request.amount,'10001023')
      return {state:state.swap,hash:polygonTx}
    },
    delivered:async(hash,recipient,units)=>{
      assert.deepEqual([hash,recipient,units],[polygonTx,invoice.recipient,invoice.units])
      return state.final
    }})
  function witness(id,key=sk) {
    const keys=CML.VkeywitnessList.new(),set=CML.TransactionWitnessSet.new()
    keys.add(CML.make_vkey_witness(CML.TransactionHash.from_hex(id),key))
    set.set_vkeywitnesses(keys)
    return set.to_cbor_hex()
  }
  return {state,input,rail,witness,to,polygonTx}
}

test('Exact micro-USDT amount, owner change and one Mainnet wallet signature survive a storage round trip',async()=>{
  const {state,input,rail,witness,to}=fixture()
  const prepared=JSON.parse(JSON.stringify(await rail.prepare(input)))
  const {payment}=prepared
  const tx=CML.Transaction.from_cbor_hex(rail.seal(prepared,witness(payment.id)))
  assert.equal(CML.hash_transaction(tx.body()).to_hex(),payment.id)
  assert.equal(tx.witness_set().vkeywitnesses().len(),1)
  assert.equal(payment.ownerHex,input.owner)
  assert.equal(prepared.order.request.amount,'10001023')
  const outputs=tx.body().outputs()
  assert.equal(outputs.len(),2)
  assert.equal(outputs.get(0).address().to_bech32(),to)
  assert.equal(outputs.get(0).amount().coin(),83000000n)
  assert.equal(outputs.get(1).address().to_hex(),input.owner)
  assert.equal(outputs.get(1).amount().coin()+tx.body().fee(),107000000n)
  assert.throws(()=>rail.seal(prepared,witness(payment.id,CML.PrivateKey.generate_ed25519())),{code:'bad_signature'})
  state.time=payment.signUntil
  assert.throws(()=>rail.seal(prepared,witness(payment.id)),{code:'expired'})
})

test('The minimum USD top-up keeps the issuer’s exact micro-USDT price even below five tokens',()=>{
  const owner=CML.Address.from_hex(fixture().input.owner).to_bech32()
  const request=units=>invoiceRequest(units,owner,'0x'+'ab'.repeat(20),Date.now())
  for(const units of [4_950_000,4_999_999,5_000_000,5_050_000]) {
    assert.equal(request(units).amount,String(units))
  }
  assert.throws(()=>request(4_949_999),{code:'invalid_invoice'})
})

test('No quote for wrong network, unsupported inputs, invalid or nearly expired invoices',async()=>{
  const {state,input,rail}=fixture()
  for(const change of [{networkId:0},{utxos:[]},...[
    {units:4949999},{units:10000000001},{units:5000000.9},{recipient:'0x'+'0'.repeat(40)},
    {expires:state.time+1000},{paymentId:''}].map(p=>({invoice:{...input.invoice,...p}}))])
    await assert.rejects(rail.prepare({...input,...change}))
  assert.equal(state.quotes,0)
})

test('A modified price, merchant or signature cannot advance to a wallet payment',async()=>{
  const {rail,input,witness}=fixture()
  const prepared=await rail.prepare(input)
  const w=witness(prepared.payment.id)
  for(const edit of [p=>p.invoice.units++,p=>p.invoice.recipient='0x'+'cd'.repeat(20),
    p=>p.order.response.signature='wrong',p=>p.order.response.quoteRequest.virtualChainRecipient='other',
    p=>p.payment.amount++,p=>p.payment.signUntil++]) {
    const copy=structuredClone(prepared)
    edit(copy)
    assert.throws(()=>rail.seal(copy,w))
    await assert.rejects(rail.inspect(copy))
  }
})

test('Credit awaits source inclusion, the bound swap and a finalized exact Polygon receipt',async()=>{
  const {rail,input,state,polygonTx}=fixture()
  const prepared=await rail.prepare(input)
  state.tx=prepared.payment.id
  assert.deepEqual(await rail.inspect(prepared),{state:'pending'})
  state.time+=1200000
  assert.deepEqual(await rail.inspect(prepared),{state:'review'})
  state.block=14200000
  assert.deepEqual(await rail.inspect(prepared),{state:'pending',block:state.block})
  state.swap='review'
  assert.deepEqual(await rail.inspect(prepared),{state:'review',block:state.block})
  state.swap='sent'
  assert.deepEqual(await rail.inspect(prepared),{state:'pending',block:state.block,polygonTx})
  state.final=true
  assert.deepEqual(await rail.inspect(prepared),{state:'delivered',block:state.block,polygonTx})
})
