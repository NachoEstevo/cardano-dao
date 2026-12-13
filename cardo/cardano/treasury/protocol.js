import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AddressSchema, Constr, Data, applyParamsToScript, calculateMinLovelaceFromUTxO,
  fromText, getAddressDetails, validatorToAddress, validatorToScriptHash } from '@lucid-evolution/lucid'

export const floor=4_000_000n
const schema=Data.Object({
  signers:Data.Array(Data.Bytes({minLength:28,maxLength:28})),
  recovery:AddressSchema,start:Data.Integer(),period:Data.Integer(),expiry:Data.Integer(),
  ceiling:Data.Integer(),allowance:Data.Integer()
})
const stateSchema=Data.Object({rules:schema,window:Data.Integer(),used:Data.Integer(),
  revision:Data.Integer(),paused:Data.Boolean()})
const ref=u=>new Constr(0,[u.txHash,BigInt(u.outputIndex)])
const action=(n,...items)=>Data.to(new Constr(n,items))

function details(address) {
  const a=getAddressDetails(address)
  assert.ok(a.networkId===0 && ['Enterprise','Base'].includes(a.type) &&
    a.paymentCredential.type==='Key','Expected a test payment key')
  return a
}
export const key=address=>details(address).paymentCredential.hash

export function releaseData(utxo,{amount,payee,intent,deadline}) {
  return action(2,ref(utxo),amount,Data.from(Data.to(addressData(payee),AddressSchema)),
    intent,BigInt(deadline))
}
function addressData(address) {
  const a=details(address)
  const credential=c=>c.type==='Key'?{PubKeyCredential:[c.hash]}:{ScriptCredential:[c.hash]}
  return {addressCredential:credential(a.paymentCredential),addressStakingCredential:a.stakeCredential
    ? {StakingHash:[credential(a.stakeCredential)]} : null}
}
function minimum(lucid,address,assets,datum) {
  const bytes=lucid.config().protocolParameters.coinsPerUtxoByte
  const required=calculateMinLovelaceFromUTxO(bytes,{address,assets,datum})
  assert.ok(assets.lovelace>=required,'Below protocol output minimum')
}

// Seed and full policy are parameters of this script instance. A different
// company, set of authorities or window schedule produces a different asset.
export function treasury(seed,{signers,recovery,start,period,expiry,ceiling,allowance}) {
  const rules={signers:signers.map(key),recovery:addressData(recovery),start:BigInt(start),period:BigInt(period),
    expiry:BigInt(expiry),ceiling:BigInt(ceiling),allowance:BigInt(allowance)}
  return instance(seed,recovery,rules)
}

// Reconstruct the policy from the indexed opening, using our compiled
// validator. A receipt cannot choose the script that verifies it.
export function fromOpening(seed,recovery,datum) {
  const {rules}=Data.from(datum,stateSchema)
  assert.deepEqual(rules.recovery,addressData(recovery))
  return instance(seed,recovery,rules)
}

function instance(seed,recovery,rules) {
  const {signers}=rules
  assert.ok([1,3].includes(signers.length) && new Set(signers).size===signers.length)
  assert.ok(signers.includes(key(seed.address)))
  const blueprint=JSON.parse(readFileSync(new URL('./plutus.json',import.meta.url),'utf8'))
  const entry=blueprint.validators.find(v=>v.title==='treasury.treasury.mint')
  assert.ok(entry && entry.compiledCode===blueprint.validators.find(v=>v.title==='treasury.treasury.spend')?.compiledCode)
  const validator={type:'PlutusV3',script:applyParamsToScript(entry.compiledCode,
    [ref(seed),Data.from(Data.to(rules,schema))])}
  return {seed,rules,validator,recovery,address:validatorToAddress('Custom',validator),
    unit:validatorToScriptHash(validator)+fromText('KadoTreasury')}
}

export function read(p,u) {
  assert.ok(u && u.address===p.address && u.assets[p.unit]===1n && u.assets.lovelace>=floor &&
    Object.keys(u.assets).length===2 && u.datum && !u.scriptRef,'Unauthenticated treasury state')
  const state=Data.from(u.datum,stateSchema)
  assert.deepEqual(state.rules,p.rules)
  return state
}
function continuation(lucid,tx,p,s,principal) {
  const datum=Data.to(s,stateSchema)
  const assets={lovelace:principal,[p.unit]:1n}
  assert.ok(principal>=floor)
  minimum(lucid,p.address,{...assets,lovelace:floor},datum)
  return tx.pay.ToContract(p.address,{kind:'inline',value:datum},assets)
}
function required(tx,signers) {
  for(const signer of signers) tx=tx.addSignerKey(key(signer))
  return tx
}
function aligned(lucid,t) {
  assert.ok(Number.isSafeInteger(t))
  assert.equal(lucid.slotToUnixTime(lucid.unixTimeToSlot(t)),t,'Expected a slot boundary')
  return t
}
export function open(lucid,p,principal,signers) {
  assert.ok(principal>floor && ['Custom','Preprod'].includes(lucid.config().network))
  const tx=lucid.newTx().collectFrom([p.seed]).attach.MintingPolicy(p.validator)
    .mintAssets({[p.unit]:1n},action(0))
  return continuation(lucid,required(tx,signers),p,
    {rules:p.rules,window:0n,used:0n,revision:0n,paused:false},principal)
}

export function transition(lucid,p,utxo,step,signers) {
  assert.ok(['Custom','Preprod'].includes(lucid.config().network))
  const s=read(p,utxo)
  const next={...s,revision:s.revision+1n}
  const principal=utxo.assets.lovelace
  const spend=redeemer=>required(lucid.newTx().collectFrom([utxo],redeemer)
    .attach.SpendingValidator(p.validator),signers)
  switch(step.kind) {
    case 'add':
      return continuation(lucid,spend(action(0)),p,next,principal+step.amount)
    case 'toggle':
      return continuation(lucid,spend(action(1)),p,{...next,paused:!s.paused},principal)
    case 'release': {
      const {amount,payee,intent,from,until}=step
      assert.ok(/^[a-f0-9]{64}$/.test(intent) && until>from && amount>0n)
      const window=(BigInt(from)-s.rules.start)/s.rules.period
      const used=(window===s.window?s.used:0n)+amount
      const tx=spend(releaseData(utxo,step)).validFrom(aligned(lucid,from)).validTo(aligned(lucid,until))
      minimum(lucid,payee,{lovelace:amount})
      return continuation(lucid,tx,p,{...next,window,used},principal-amount)
        .pay.ToAddress(payee,{lovelace:amount})
    }
    case 'close':
      return spend(action(3)).attach.MintingPolicy(p.validator)
        .mintAssets({[p.unit]:-1n},action(1)).pay.ToAddress(p.recovery,{lovelace:principal})
    default: throw Error('Unknown treasury action')
  }
}
