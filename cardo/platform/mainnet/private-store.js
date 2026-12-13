import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto'
import {journal} from '../personal/journal.js'

// One encrypted record per operator. Bind ciphertext to its revision so
// a copied payload cannot be substituted into a newer order.
export function privateStore(file,scope,hex){
  if(!/^[a-f0-9]{64}$/.test(hex))throw Error('Invalid journal key')
  const key=Buffer.from(hex,'hex')
  const db=journal(file,scope)
  const aad=revision=>Buffer.from(JSON.stringify([scope,revision]))
  function current(){
    const {revision,box}=db.current()
    if(revision===0 && box===undefined)return {phase:'start',revision}
    if(!Number.isSafeInteger(revision)||revision<1||typeof box!=='string')throw Error('Invalid journal revision')
    const record=Buffer.from(box,'base64')
    const decipher=createDecipheriv('aes-256-gcm',key,record.subarray(0,12))
    decipher.setAuthTag(record.subarray(12,28))
    decipher.setAAD(aad(revision))
    const data=Buffer.concat([decipher.update(record.subarray(28)),decipher.final()])
    return {...JSON.parse(data),revision}
  }
  function save(previous,patch){
    const {revision,...state}=previous
    const nonce=randomBytes(12)
    const cipher=createCipheriv('aes-256-gcm',key,nonce)
    cipher.setAAD(aad(revision+1))
    const encrypted=Buffer.concat([cipher.update(JSON.stringify({...state,...patch})),cipher.final()])
    const box=Buffer.concat([nonce,cipher.getAuthTag(),encrypted]).toString('base64')
    db.save({revision},{box})
    return current()
  }
  return {current,save,close:db.close}
}
