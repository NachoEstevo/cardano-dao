import assert from 'node:assert/strict'
import { CML, Data, coreToTxOutput, generateEmulatorAccountFromPrivateKey } from '@lucid-evolution/lucid'
import { emulator,yaci } from '../shared/network.js'
import { waitFor } from '../yaci/network.js'
import { key, open, read, transition, treasury } from './protocol.js'

const collateral=5_000_000n
const plain=(o,a)=>o.address===a && Object.keys(o.assets).length===1 && o.assets.lovelace>0n &&
  !o.datum && !o.datumHash && !o.scriptRef

export async function ledger({network='emulator',company=false,allowance=1_000_000_000n,
  ceiling=allowance,period=600000,fixture}={}) {
  assert.ok(network==='emulator'||network==='yaci','Only isolated test ledgers are allowed')
  assert.ok(!fixture || (network==='emulator' && company),'Fixtures are emulator only')
  const net=network==='yaci'?await yaci(350,{withMerchants:company}):await emulator({lovelace:150_000_000_000n},fixture)
  const {lucid,owner,merchants,provider}=net
  const payee=fixture?.payee ?? generateEmulatorAccountFromPrivateKey({lovelace:1n}).address
  const authorities=company?[owner,...merchants]:[owner]
  const signers=authorities.slice(0,company?2:1)
  const seed=owner.utxos.reduce((a,b)=>a.assets.lovelace>b.assets.lovelace?a:b)
  const start=net.now()-(network==='yaci'?5000:0)
  const p=treasury(seed,{signers:authorities.map(w=>w.address),recovery:owner.address,start,
    period,expiry:start+period*10,ceiling,allowance})
  let state
  async function prepare(step,count=signers.length) {
    const keys=signers.slice(0,count)
    const addresses=keys.map(w=>w.address)
    const wallet=(await provider.getUtxos(owner.address)).filter(o=>plain(o,owner.address))
    lucid.selectWallet.fromAddress(owner.address,wallet)
    const plan=step.kind==='open'?open(lucid,p,step.principal,addresses):transition(lucid,p,state,step,addresses)
    const tx=await plan.complete({setCollateral:collateral,localUPLCEval:true})
    const body=tx.toTransaction().body()
    assert.ok(body.fee()>0n && body.fee()<=2_000_000n)
    assert.ok(body.total_collateral()>0n && body.total_collateral()<=collateral)
    const change=body.collateral_return()
    if(change) assert.ok(plain(coreToTxOutput(change),owner.address))
    const collateralInputs=body.collateral_inputs()
    let atRisk=0n
    for(let i=0;i<collateralInputs.len();i++) {
      const input=collateralInputs.get(i)
      const u=wallet.find(x=>x.txHash===input.transaction_id().to_hex() && BigInt(x.outputIndex)===input.index())
      assert.ok(u,'Unexpected collateral')
      atRisk+=u.assets.lovelace
    }
    assert.equal(atRisk-(change?coreToTxOutput(change).assets.lovelace:0n),body.total_collateral())
    return {tx,body,keys,addresses}
  }
  // Check the validator against current outputs without making a signature.
  async function evaluate(step,count) {
    const {tx,body}=await prepare(step,count)
    assert.equal(tx.toTransaction().witness_set().vkeywitnesses()?.len()??0,0)
    return {fee:Number(body.fee()),signatures:0}
  }
  async function build(step,count) {
    const {tx,body,keys,addresses}=await prepare(step,count)
    const hash=tx.toHash()
    const partial=[]
    for(const w of keys) partial.push(await tx.partialSign.withPrivateKey(w.privateKey))
    const signed=await tx.assemble(partial).complete()
    assert.equal(signed.toHash(),hash)
    verifySigners(signed.toTransaction(),hash,addresses)
    return {hash,cbor:signed.toCBOR(),signatures:keys.length,fee:Number(body.fee()),exposure:Number(body.total_collateral())}
  }
  function verifySigners(transaction,hash,addresses) {
    assert.ok(transaction.is_valid())
    const witnesses=transaction.witness_set().vkeywitnesses()
    assert.equal(witnesses?.len(),addresses.length)
    const needed=new Set(addresses.map(key))
    for(let i=0;i<witnesses.len();i++) {
      const witness=witnesses.get(i)
      assert.ok(needed.delete(witness.vkey().hash().to_hex()))
      assert.ok(witness.vkey().verify(Buffer.from(hash,'hex'),witness.ed25519_signature()))
    }
    assert.equal(needed.size,0)
  }
  async function apply(step) {
    const {cbor,...receipt}=await build(step)
    const result=await confirm(step,cbor,receipt)
    return fixture ? {...result,cbor} : result
  }
  // Recreate a disposable emulator from confirmed, signed test records. No key
  // is used here and the external-network path cannot replay a transaction.
  async function restore(step,cbor,hash) {
    assert.ok(fixture && network==='emulator')
    const transaction=CML.Transaction.from_cbor_hex(cbor)
    assert.equal(CML.hash_transaction(transaction.body()).to_hex(),hash)
    verifySigners(transaction,hash,signers.map(w=>w.address))
    if(step.kind==='release') {
      const actions=transaction.witness_set().redeemers()?.to_flat_format()
      assert.equal(actions?.len(),1)
      assert.equal(actions.get(0).tag(),CML.RedeemerTag.Spend)
      const action=Data.from(actions.get(0).data().to_cbor_hex())
      assert.equal(action.index,2)
      assert.equal(action.fields[3],step.intent,'Funding instruction does not match the signed release')
    }
    return confirm(step,cbor,{hash})
  }
  async function confirm(step,cbor,receipt) {
    const hash=await net.submit(cbor)
    assert.equal(hash,receipt.hash)
    const {block}=await waitFor('treasury confirmation',()=>net.confirmed(hash))
    const outputs=await net.outputs(hash)
    const first=outputs.find(o=>o.outputIndex===0)
    assert.equal(first.txHash,hash)
    if(step.kind==='close') {
      assert.equal(first.address,p.recovery)
      assert.equal(first.assets.lovelace,state.assets.lovelace)
      assert.ok(outputs.every(o=>!o.assets[p.unit]))
      state=null
    } else {
      const available=await waitFor('treasury successor',async()=>
        (await provider.getUtxos(p.address)).find(o=>o.txHash===hash && o.outputIndex===0))
      read(p,available)
      assert.deepEqual(available.assets,first.assets)
      assert.equal(available.datum,first.datum)
      state=available
    }
    if(step.kind==='release') {
      const target=outputs.find(o=>o.outputIndex===1)
      assert.ok(plain(target,step.payee))
      assert.equal(target.assets.lovelace,step.amount)
      receipt.ref=network+':'+hash+'#1'
      receipt.lovelace=Number(target.assets.lovelace)
    }
    await net.refresh()
    return {...receipt,block}
  }
  function release(amount,intent,deadline=net.now()+180000) {
    const from=net.now()-(network==='yaci'?2000:0)
    const until=lucid.slotToUnixTime(lucid.unixTimeToSlot(Math.min(deadline,from+120000)))
    return {kind:'release',amount,payee,intent,from,until,deadline}
  }
  return {build,evaluate,apply,restore,release,advance:net.advance,now:net.now,payee,
    snapshot:()=>state?{...read(p,state),principal:state.assets.lovelace,txHash:state.txHash}:null,
    submit:net.submit,unit:p.unit}
}
