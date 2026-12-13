import { CML, coreToUtxo, getAddressDetails, slotToUnixTime, unixTimeToSlot } from '@lucid-evolution/lucid'
import { check } from '../platform/errors.js'

// This narrowly scoped payment is separate from the Preprod reserve contracts.
// No script, token, collateral, key material or withdrawal is accepted here.
const hash=/^[0-9a-f]{64}$/
const cbor=/^(?:[0-9a-fA-F]{2})+$/

function address(value,network) {
  check(['Mainnet','Preprod'].includes(network),'wrong_network')
  let details
  try { details=getAddressDetails(value) } catch {}
  check(details?.networkId===(network==='Mainnet'?1:0) &&
    ['Base','Enterprise'].includes(details.type) && details.paymentCredential?.type==='Key',
    'invalid_wallet','Choose a Cardano payment address on '+network+'.')
  return details
}

export function walletOwner(hex,network) {
  check(typeof hex==='string' && [58,114].includes(hex.length) && cbor.test(hex),'invalid_wallet')
  return address(hex,network).address.bech32
}

// CIP-30 returns raw address bytes in hex. Display the Bech32 address, but
// compare only identical encodings when checking for an account change.
export function walletHex(bech32) {
  return CML.Address.from_bech32(bech32).to_hex()
}

export function checkAddress(bech32,network) {
  check(typeof bech32==='string' && bech32.length<=120 &&
    address(bech32,network).address.bech32===bech32,'invalid_address')
  return bech32
}

// A single payment key is enough, even if several pure-ADA inputs are needed.
// Only selected references need to leave the local process for indexer checks.
export function selectInputs(values,owner,network,lovelace) {
  const change=address(owner,network)
  check(Array.isArray(values) && values.length>0 && values.length<=128,'wallet_inputs',
    'Use a wallet with confirmed ADA available.')
  const seen=new Set(), groups=new Map()
  for(const value of values) {
    check(typeof value==='string' && value.length<=16384 && cbor.test(value),'wallet_inputs')
    let u
    try { u=coreToUtxo(CML.TransactionUnspentOutput.from_cbor_hex(value)) } catch {}
    check(u && hash.test(u.txHash) && Number.isSafeInteger(u.outputIndex),'wallet_inputs')
    const ref=u.txHash+'#'+u.outputIndex
    check(!seen.has(ref),'duplicate_input')
    seen.add(ref)
    if(u.datum || u.datumHash || u.scriptRef || Object.keys(u.assets).length!==1) continue
    const a=address(u.address,network)
    const key=a.paymentCredential.hash
    if(key!==change.paymentCredential.hash && !(a.stakeCredential?.type==='Key' &&
      change.stakeCredential?.type==='Key' && a.stakeCredential.hash===change.stakeCredential.hash)) continue
    const amount=Number(u.assets.lovelace)
    check(Number.isSafeInteger(amount) && amount>0,'wallet_inputs')
    if(!groups.has(key)) groups.set(key,[])
    groups.get(key).push({ref,address:u.address,amount,key})
  }
  const choices=[]
  for(const group of groups.values()) {
    let sum=0
    const inputs=[]
    for(const u of group.sort((a,b)=>b.amount-a.amount).slice(0,12)) {
      inputs.push(u)
      sum+=u.amount
      if(sum>=lovelace+1_500_000) { choices.push(inputs); break }
    }
  }
  const selected=choices.sort((a,b)=>a.length-b.length)[0]
  check(selected,'ada_short','Use confirmed ADA-only funds from one address. Leave at least 1.5 ADA for change and fees.')
  return selected
}

export function checkInputs(inputs,rows) {
  check(Array.isArray(rows) && rows.length===inputs.length && inputs.every(u=>{
    const row=rows.find(r=>r.tx_hash+'#'+r.tx_index===u.ref)
    return row?.is_spent===false && row.address===u.address && row.value===String(u.amount) &&
      row.datum_hash===null && row.inline_datum===null && row.reference_script===null &&
      Array.isArray(row.asset_list) && !row.asset_list.length
  }),'stale_input','The network cannot confirm the selected funds. Refresh Lace and try again.')
}

export function checkTip(network,tip,now) {
  check(Number.isSafeInteger(tip?.abs_slot) && Number.isSafeInteger(tip?.block_height) &&
    Number.isSafeInteger(tip?.block_time) && slotToUnixTime(network,tip.abs_slot)===tip.block_time*1000 &&
    Math.abs(now-tip.block_time*1000)<180000,'stale_chain','Waiting for a current Cardano block.')
}

export function buildPayment({network,owner,recipient,inputs,lovelace,expires,digest,params,now}) {
  checkAddress(owner,network)
  checkAddress(recipient,network)
  check(network==='Mainnet'?owner!==recipient:owner===recipient && lovelace===2_000_000,'invalid_destination')
  check(hash.test(digest) && Number.isSafeInteger(lovelace) && lovelace>=1_000_000 &&
    Number.isSafeInteger(expires) && expires>now+60000 && expires<=now+610000,'invalid_terms')
  const {min_fee_a:a,min_fee_b:b,coins_per_utxo_size:perByte}=params
  check(Number.isInteger(a) && a>0 && a<=100 && Number.isInteger(b) && b>0 && b<300000 &&
    /^[1-9]\d{2,4}$/.test(perByte),'fee_parameters')
  const refs=CML.TransactionInputList.new()
  let total=0
  for(const u of inputs) {
    const [tx,index]=u.ref.split('#')
    check(u.key===inputs[0].key && address(u.address,network).paymentCredential.hash===u.key,'mixed_keys')
    refs.add(CML.TransactionInput.new(CML.TransactionHash.from_hex(tx),BigInt(index)))
    total+=u.amount
  }
  check(Number.isSafeInteger(total) && total>lovelace,'insufficient_funds')
  const ttl=unixTimeToSlot(network,expires-30000)
  // One 32-byte vkey and 64-byte signature. Overbudget CBOR framing rather
  // than shaving off a few lovelace. Check the signed size again on assembly.
  const make=fee=>{
    // Transaction.new consumes the optional auxiliary data in CML.
    const meta=CML.Metadata.new()
    meta.set(0x4b41444fn,CML.TransactionMetadatum.new_bytes(Buffer.from(digest,'hex')))
    const aux=CML.AuxiliaryData.new_shelley(meta)
    const outputs=CML.TransactionOutputList.new()
    for(const [to,amount] of [[recipient,lovelace],[owner,total-lovelace-fee]]) {
      check(amount>0,'insufficient_funds')
      const output=CML.TransactionOutput.new(CML.Address.from_bech32(to),CML.Value.from_coin(BigInt(amount)))
      check(BigInt(amount)>=CML.min_ada_required(output,BigInt(perByte)),'small_output')
      outputs.add(output)
    }
    const body=CML.TransactionBody.new(refs,outputs,BigInt(fee))
    body.set_ttl(BigInt(ttl))
    body.set_network_id(network==='Mainnet'?CML.NetworkId.mainnet():CML.NetworkId.testnet())
    body.set_auxiliary_data_hash(CML.hash_auxiliary_data(aux))
    return CML.Transaction.new(body,CML.TransactionWitnessSet.new(),true,aux)
  }
  const fee=b+a*(make(500000).to_cbor_bytes().length+128)
  check(fee<=500000,'fee_limit','The Cardano fee exceeds 0.5 ADA.')
  const tx=make(fee)
  return {cbor:tx.to_cbor_hex(),id:CML.hash_transaction(tx.body()).to_hex(),fee,
    key:inputs[0].key,expires:slotToUnixTime(network,ttl),a,b}
}

export const signUntil=payment=>payment.expires-15000

export function attachWitness(payment,witness,now) {
  check(signUntil(payment)>now,'expired','The payment has expired. Review a new price.')
  check(typeof witness==='string' && witness.length<=8192 && cbor.test(witness),'bad_signature')
  const tx=CML.Transaction.from_cbor_hex(payment.cbor)
  const id=CML.hash_transaction(tx.body()).to_hex()
  let keys
  try { keys=CML.TransactionWitnessSet.from_cbor_hex(witness).vkeywitnesses() } catch {}
  check(tx.is_valid() && id===payment.id && keys?.len()===1,'bad_signature')
  const w=keys.get(0)
  check(w.vkey().hash().to_hex()===payment.key &&
    w.vkey().verify(Buffer.from(id,'hex'),w.ed25519_signature()),'bad_signature')
  const set=CML.TransactionWitnessSet.new()
  set.set_vkeywitnesses(keys)
  const final=CML.Transaction.new(tx.body(),set,true,tx.auxiliary_data())
  check(Number(tx.body().fee())>=payment.b+payment.a*final.to_cbor_bytes().length,'fee_limit')
  return final.to_cbor_hex()
}

export function included(payment,row,tip,depth) {
  if(!row) return false
  check(row.tx_hash===payment.id && row.valid_contract!==false && hash.test(row.block_hash) &&
    Number.isSafeInteger(row.block_height) && row.block_height>0,'wrong_payment')
  const tx=CML.Transaction.from_cbor_hex(row.cbor)
  check(tx.is_valid() && CML.hash_transaction(tx.body()).to_hex()===payment.id,'wrong_payment')
  return tip.block_height-row.block_height+1>=depth
}
