import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { AddressSchema, Data, credentialToAddress, fromText } from '@lucid-evolution/lucid'
import { query } from '../preprod-index.js'
import { floor, fromOpening, read } from './protocol.js'

const name=fromText('KadoTreasury')
const hash=/^[a-f0-9]{64}$/
const credential=c=>c.PubKeyCredential
  ? {type:'Key',hash:c.PubKeyCredential[0]} : {type:'Script',hash:c.ScriptCredential[0]}

function recoveryAddress(datum) {
  const recovery=Data.from(datum).fields[0].fields[1]
  const {addressCredential,addressStakingCredential}=Data.from(Data.to(recovery),AddressSchema)
  return credentialToAddress('Preprod',credential(addressCredential),
    addressStakingCredential?credential(addressStakingCredential.StakingHash[0]):undefined)
}

const deployment={
  tx:'fc3050a78dc6a821a079adb0b38beb4769db8eda7bb7e108e48e2aedbed3dc41',
  address:'addr_test1wzu4w4wjjpc68g2qz4t4u32x6uapk08lf40zg80qmtgs4jctjuvv3',
  policy:'b95755d29071a3a14015575e4546d73a1b3cff4d5e241de0dad10acb',
  release:'573345f66b26e2b25f31bf3c197ee09d2527dda80e5e60651c3abe3c27cbb386'
}

// Verify historical transactions even if the treasury has since been spent.
export async function verifyDeployment(lookup=query) {
  const {tx,address,policy,release}=deployment
  assert.match(tx,hash,'Expected the 64-character opening transaction hash.')
  assert.match(policy,/^[a-f0-9]{56}$/,'Expected a 56-character policy ID.')
  assert.equal(address,credentialToAddress('Preprod',{type:'Script',hash:policy}),
    'Expected the Preprod treasury script address for this policy.')
  const records=await lookup('tx_info',{_tx_hashes:[tx,release],_assets:true,_scripts:true,_inputs:true,_bytecode:true})
  const row=records.find(r=>r.tx_hash===tx)
  const spend=records.find(r=>r.tx_hash===release)
  assert.ok(row && spend,'Both receipts must be indexed on Preprod.')
  assert.ok(hash.test(row.block_hash) && Number.isSafeInteger(row.block_height) && row.block_height>0,
    'Missing block evidence.')
  assert.ok(row.plutus_contracts.some(c=>c.script_hash===policy && c.valid_contract===true &&
    c.input?.redeemer?.purpose==='mint'),'No successful treasury mint.')
  const nft=a=>a.policy_id===policy && a.asset_name===name && a.quantity==='1'
  assert.ok(row.assets_minted.length===1 && nft(row.assets_minted[0]),'Expected exactly one KadoTreasury NFT.')
  const [out,...others]=row.outputs.filter(o=>o.tx_index===0)
  assert.ok(out && !others.length && out.tx_hash===tx && out.payment_addr.bech32===address &&
    out.asset_list.length===1 && nft(out.asset_list[0]) && out.inline_datum?.bytes &&
    !out.reference_script && BigInt(out.value)>floor,'Missing authenticated treasury output at index 0.')
  const datum=out.inline_datum.bytes
  const recovery=recoveryAddress(datum)
  const seeds=row.inputs.map(i=>({txHash:i.tx_hash,outputIndex:i.tx_index,address:i.payment_addr.bech32}))
  const vault=seeds.map(seed=>fromOpening(seed,recovery,datum)).find(v=>v.address===address && v.unit===policy+name)
  assert.ok(vault,'The opening does not match the compiled treasury validator.')
  const state=read(vault,{address,datum,assets:{lovelace:BigInt(out.value),[vault.unit]:1n}})
  assert.deepEqual([state.revision,state.window,state.used,state.paused],[0n,0n,0n,false],'Invalid initial state.')
  assert.deepEqual([state.rules.signers.length,state.rules.ceiling,state.rules.allowance,state.rules.period],
    [1,2_000_000n,4_000_000n,2_592_000_000n])
  assert.ok(hash.test(spend.block_hash) && Number.isSafeInteger(spend.block_height) &&
    spend.block_height>row.block_height,'Missing release block evidence.')
  assert.ok(spend.inputs.some(i=>i.tx_hash===tx && i.tx_index===0),'Wrong treasury input.')
  assert.ok(spend.plutus_contracts.some(c=>c.script_hash===policy && c.valid_contract===true &&
    c.input?.redeemer?.purpose==='spend'),'No successful treasury spend.')
  const next=spend.outputs.find(o=>o.tx_index===0)
  const pay=spend.outputs.find(o=>o.tx_index===1)
  assert.ok(next?.payment_addr.bech32===address && next.asset_list.length===1 && nft(next.asset_list[0]) &&
    !next.reference_script && next.inline_datum?.bytes,'Missing treasury continuation.')
  assert.ok(pay?.payment_addr.bech32===recovery && !pay.asset_list?.length,'Wrong release destination.')
  assert.deepEqual([out.value,pay.value,next.value],['8000000','2000000','6000000'])
  const updated=read(vault,{address,datum:next.inline_datum.bytes,assets:{lovelace:BigInt(next.value),[vault.unit]:1n}})
  assert.deepEqual([updated.revision,updated.window,updated.used,updated.paused],[1n,0n,2_000_000n,false])
  return {network:'Preprod',tx,block:row.block_height,address,policy,asset:'KadoTreasury',minted:1,
    openingLovelace:out.value,release,releaseBlock:spend.block_height,paidLovelace:pay.value,remainingLovelace:next.value}
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const result=await verifyDeployment((path,body)=>query(path,body,process.env.KOIOS_API_KEY))
    console.log(JSON.stringify(result,null,2))
  } catch(error) {
    console.error('Verification failed:',error.message)
    process.exitCode=1
  }
}
