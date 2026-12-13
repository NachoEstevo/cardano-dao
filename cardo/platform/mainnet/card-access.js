import { createPublicKey } from 'node:crypto'
import { displayOptions,verifyHolder } from '../auth.js'
import { fingerprint,hash,token as makeNonce } from '../db.js'
import { allowed,check,Problem } from '../errors.js'
import { usd } from '../amounts.js'

const service='http://cardo-issuer.railway.internal:8081/'
const uncertain='Check the current order before trying again. Do not pay twice.'
const schema={
  view:[],issue:['revision','route','email'],load:['revision','route','amount'],
  prepare:['revision','owner','utxos','networkId'],seal:['revision','id','witness'],
  reset:['revision'],challenge:['action','body'],details:['revision','publicKey']
}

function validRecipient(value){
  if(typeof value!=='string'||value.length!==564)return false
  try{
    const key=createPublicKey({key:Buffer.from(value,'base64'),type:'spki',format:'der'})
    return key.asymmetricKeyType==='rsa' && key.asymmetricKeyDetails.modulusLength===3072 &&
      key.asymmetricKeyDetails.publicExponent===65537n &&
      key.export({format:'der',type:'spki'}).toString('base64')===value
  }catch{return false}
}

// Neither client headers nor extra JSON properties cross the private boundary.
function validate(action,body) {
  const valid=condition=>check(condition,'invalid_card_request','Check the card request.',400)
  valid(Object.hasOwn(schema,action) && body && typeof body==='object' && !Array.isArray(body))
  valid(Object.keys(body).length===schema[action].length && schema[action].every(k=>Object.hasOwn(body,k)))
  if(action==='challenge'){
    valid(body.action==='details'||(['issue','load'].includes(body.action) && body.body?.route==='balance'))
    return validate(body.action,body.body)
  }
  if(action==='view')return
  valid(Number.isSafeInteger(body.revision) && body.revision>=0)
  if(action==='details')valid(validRecipient(body.publicKey))
  if(action==='issue'||action==='load')valid(['balance','direct','polygon'].includes(body.route))
  if(action==='issue')valid(typeof body.email==='string' && body.email.length<=254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email))
  if(action==='load')valid(usd(body.amount,500)<=10000)
  if(action==='prepare')valid(body.networkId===1 && typeof body.owner==='string' &&
    /^(?:[0-9a-f]{58}|[0-9a-f]{114})$/i.test(body.owner) && Array.isArray(body.utxos) &&
    body.utxos.length<=128 && body.utxos.every(x=>typeof x==='string' && x.length<=16384 && /^[0-9a-f]+$/i.test(x)))
  if(action==='seal')valid(typeof body.id==='string' && /^[0-9a-f]{64}$/.test(body.id) &&
    typeof body.witness==='string' && body.witness.length<=8192 && /^[0-9a-f]+$/i.test(body.witness))
}

async function authorize({db,actor,origin,token,action},body,proof){
  const digest=(op,payload)=>fingerprint([actor,hash(token),op,payload])
  const ceremony=(action==='challenge'?body.action:action)==='details'?'card_details':'card_debit'
  if(action==='challenge')return db.transaction({actor},async tx=>{
    const optionsJSON=await displayOptions(tx,origin)
    allowed(optionsJSON)
    // Discoverable credentials return the user handle required by
    // verifyHolder. With a credential allowlist it can be omitted.
    delete optionsJSON.allowCredentials
    const nonce=makeNonce()
    await tx.run('DELETE FROM challenges WHERE expires<=now()')
    await tx.run("INSERT INTO challenges VALUES ($1,$2,$3,$4,now()+interval '60 seconds')",
      [hash(nonce),ceremony,optionsJSON.challenge,{binding:digest(body.action,body.body)}])
    return {optionsJSON,nonce}
  })
  if(action!=='details' && body.route!=='balance'){
    allowed(proof===undefined)
    return
  }
  allowed(typeof proof?.nonce==='string' && /^[\w-]{43}$/.test(proof.nonce))
  // Consume the approval before verifying it, even if the amount or key changed.
  // No database connection is held while waiting for the issuer.
  const pending=await db.transaction({actor},tx=>tx.one(
    'DELETE FROM challenges WHERE digest=$1 AND ceremony=$2 AND expires>now() RETURNING challenge,identity',
    [hash(proof.nonce),ceremony]))
  allowed(pending && pending.identity.binding===digest(action,body))
  await db.transaction({actor},tx=>verifyHolder(tx,origin,pending.challenge,proof.response,actor))
}

function select(value,properties){
  return Object.fromEntries(properties.filter(k=>Object.hasOwn(value,k)).map(k=>[k,value[k]]))
}

function publicOrder(data,action){
  const out=select(data,['phase','revision','kind','gross','net','block','polygonTx','canReset'])
  out.pricing=select(data.pricing,['available','issue','rateBps','polygon','canIssue'])
  if(data.invoice)out.invoice=select(data.invoice,['units','recipient','expires','method'])
  if(data.card)out.card=select(data.card,['tail','available','frozen'])
  if(data.payment)out.payment=select(data.payment,['id','to','amount','fee','expires','signUntil',
    ...(data.phase==='review'?['cbor','ownerHex','owner']:[])])
  if(data.rows)out.rows=data.rows.map(row=>select(row,['kind','merchant','amount','status','date']))
  if(action==='seal' && data.phase==='submitted')out.signed=data.signed
  return out
}

export function cardAccess({ownerHash,internal},transport=fetch){
  if(!ownerHash && !internal)return
  if(![ownerHash,internal].every(v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v)))
    throw Error('Invalid private card service settings')
  async function request(action,body){
    const r=await transport(service+action,{
      method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(body?50000:1800),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+internal,'X-Owner-Hash':ownerHash},
      body:body?JSON.stringify(body):undefined
    })
    const result=await r.json()
    if(!r.ok){
      const code=typeof result?.code==='string' && /^[a-z_]{1,48}$/.test(result.code)?result.code:'issuer_uncertain'
      const message=typeof result?.message==='string' && result.message.length<=220 &&
        !/[\r\n@]|izp[ks]_|[\da-f]{16}|Bearer /i.test(result.message)?result.message:uncertain
      throw new Problem(r.status,code,message)
    }
    return result
  }
  return {
    async available(){
      try{return (await request('health')).status==='ok'}catch{return false}
    },
    async call(context){
      const {actor,action,db}=context
      const person=await db.transaction({actor,read:true},tx=>
        tx.one('SELECT handle FROM people WHERE id=$1 AND family IS NULL',[actor]))
      allowed(person && hash(person.handle)===ownerHash)
      const {proof,...body}=context.body
      validate(action,body)
      const approval=await authorize(context,body,proof)
      if(action==='challenge')return approval
      try{
        const result=await request(action,body)
        if(action==='details'){
          const {ciphertext}=result
          // Exactly one RSA-3072 block. Never pass through provider metadata,
          // plaintext fields or an upstream error message on this route.
          if(Object.keys(result).length!==1 || typeof ciphertext!=='string' ||
            !/^[A-Za-z0-9+/]{512}$/.test(ciphertext))throw Error('Invalid encrypted response')
          return {ciphertext}
        }
        return publicOrder(result,action)
      }
      catch(error){
        if(action==='details')throw new Problem(503,'details_unavailable','Card details unavailable. Confirm again to retry.')
        if(error instanceof Problem)throw error
        throw new Problem(503,'issuer_uncertain',uncertain)
      }
    }
  }
}
