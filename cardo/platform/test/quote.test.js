import test from 'node:test'
import assert from 'node:assert/strict'
import { usd, cardLoad, grossForNet } from '../amounts.js'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { base58, previewRequest, readPreview, priceCandidates, polygon } from '../near.js'

test('K33 K54 K65 | Quote the smallest sufficient gross amount in whole cents', () => {
  assert.deepEqual(cardLoad(10000), { gross: 10000, commission: 250, networkFee: 10, net: 9740 })
  assert.equal(grossForNet(2000), 2062)
  assert.equal(cardLoad(2062).net, 2000)
  assert.equal(cardLoad(2061).net, 1999)
  assert.equal(grossForNet(100), 500)
  for(const rate of [0,125,300,425,950]) {
    const gross=grossForNet(2000,15,rate)
    assert.equal(cardLoad(gross,15,rate).net,2000)
    assert.equal(cardLoad(gross-1,15,rate).net,1999)
  }
  for(const rate of [-1,NaN,0.1,10000,10001]) assert.throws(()=>grossForNet(2000,15,rate),{code:'bad_rate'})
  for (let amount = 490; amount < 10000; amount++) {
    const gross = grossForNet(amount)
    assert.ok(cardLoad(gross).net >= amount && cardLoad(gross - 1).net < amount)
  }
  assert.equal(usd('0.01'), 1)
  for (const bad of ['1e3', -2, 1.01, '.1', '5.001', '001', '0', '1,00', 'Infinity']) assert.throws(() => usd(bad))
  for (const bad of [0, -1, 499, NaN, 1000.1, 1e24]) assert.throws(() => cardLoad(bad))
})

test('K33 K34 | Verify the signed exact-output preview, exclude unsigned fields and reject replay', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const now = Date.parse('2026-12-12T17:30:00.000Z')
  const request = previewRequest(2062, now)
  const quote = { amountIn: '168000000', amountInFormatted: '168', amountInUsd: '20.99',
    minAmountIn: '166320000', amountOut: '20620000', amountOutFormatted: '20.62',
    amountOutUsd: '20.63', minAmountOut: '20620000' }
  const timestamp = new Date(now).toISOString()
  const message = Object.entries({ ...request, ...quote, timestamp }).sort(([a], [b]) => a < b ? -1 : 1)
  const digest = createHash('sha256').update(JSON.stringify(Object.fromEntries(message))).digest()
  const signature = base58(sign(null, Buffer.from(base58(digest)), privateKey))
  const reply = { quoteRequest: { ...request, appFees: [] }, timestamp, quote, signature }
  const value = readPreview(reply, request, now, publicKey)
  assert.equal(value.maxAda, '168')
  assert.equal(value.bufferAda, '1.68')
  assert.equal(value.output, '20.62')
  const reject = { code: 'untrusted_quote' }
  for (const change of [
    { quote: { ...quote, depositAddress: 'do-not-send' } },
    { quote: { ...quote, amountIn: '168000001' } },
    { quoteRequest: { ...request, appFees: [{ fee: 500 }] } },
    { quoteRequest: { ...request, dry: false } },
    { quoteRequest: { ...request, refundTo: 'different' } },
    { quoteRequest: { ...request, destinationAsset: 'wrong-token' } },
    { signature: '1' }, { timestamp: 'bad' }
  ]) assert.throws(() => readPreview({ ...reply, ...change }, request, now, publicKey), reject)
  assert.throws(() => readPreview(reply, request, now), reject)
  assert.throws(() => readPreview(reply, request, now + 60000, publicKey), reject)
  assert.throws(() => readPreview(reply, previewRequest(9999, now), now, publicKey), reject)
  assert.equal(base58(Buffer.from('000001', 'hex')), '112')
})

test('K33 K54 | Only the exact supported contract and precision can price the same net credit',()=>{
  const source={assetId:'nep141:cardano.omft.near',blockchain:'cardano',symbol:'ADA',decimals:6}
  const dest={assetId:polygon,blockchain:'pol',symbol:'USDT',decimals:6}
  const all=priceCandidates([source,dest])
  assert.equal(all.filter(d=>d.available).length,1)
  for(const wrong of [{blockchain:'eth'},{symbol:'USDT(DEPRECATED)'},{decimals:18},{assetId:'other'}])
    assert.equal(priceCandidates([source,{...dest,...wrong}])[0].available,false)
  assert.throws(()=>priceCandidates([dest]),{code:'unknown_source'})
  assert.throws(()=>previewRequest(2000,Date.now(),'unverified'),{code:'invalid_destination'})
  const amounts={pol:'20620000',bsc:'20620000000000000000',tron:'22060000',eth:'22570000'}
  for(const {id,chain,fee} of all) {
    const gross=grossForNet(2000,fee)
    assert.equal(cardLoad(gross,fee).net,2000)
    assert.equal(cardLoad(gross-1,fee).net,1999)
    const q=previewRequest(gross,Date.now(),id)
    assert.equal(q.amount,amounts[chain])
    assert.equal(q.dry,true)
    assert.equal(q.destinationAsset,id)
  }
})
