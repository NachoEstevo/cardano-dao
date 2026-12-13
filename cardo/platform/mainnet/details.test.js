import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createPublicKey,publicEncrypt} from 'node:crypto'
import {readDetails,cardDetails} from './web/details.js'

test('Browser details are decrypted for a single matching view and discarded after navigation',async()=>{
  const data={number:'4'+'1'.repeat(15),exp:'12/35',cvv:'012'}
  const encrypt=async(action,{revision,publicKey})=>{
    assert.equal(action,'details')
    assert.equal(revision,3)
    const key=createPublicKey({key:Buffer.from(publicKey,'base64'),format:'der',type:'spki'})
    assert.equal(key.asymmetricKeyDetails.modulusLength,3072)
    return {ciphertext:publicEncrypt({key,oaepHash:'sha256'},Buffer.from(JSON.stringify(data))).toString('base64')}
  }
  assert.deepEqual(await readDetails(encrypt,3,'1111',()=>true),data)
  await assert.rejects(readDetails(encrypt,3,'1234',()=>true),/Unexpected card/)
  let visible=true
  const leave=(...args)=>{visible=false;return encrypt(...args)}
  assert.equal(await readDetails(leave,3,'1111',()=>visible),undefined)
})

test('Private dialog removes all fields on timeout, navigation, lost focus or explicit dismissal',t=>{
  const listeners=new Map()
  let active,expire
  const listen=(name,fn)=>listeners.set(name,fn)
  const doc={addEventListener:listen,hasFocus:()=>true,hidden:false,
    createElement:()=>({
      fields:[{},{},{}],button:{},setAttribute(){},showModal(){},close(){},
      querySelectorAll(){return this.fields},querySelector(){return this.button},
      replaceChildren(){this.fields=[]},remove(){active=null}
    }),body:{append:dialog=>{active=dialog}}}
  globalThis.document=doc
  globalThis.window={addEventListener:listen}
  t.after(()=>{delete globalThis.window;delete globalThis.document})
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{assert.equal(ms,30000);expire=fn})
  const view=cardDetails()
  const data={number:'4'+'1'.repeat(15),exp:'12/35',cvv:'012'}
  for(const stop of [()=>expire(),()=>active.button.onclick(),()=>active.oncancel({preventDefault(){}}),
    ()=>listeners.get('blur')(),()=>listeners.get('pagehide')(),()=>listeners.get('beforeprint')(),
    ()=>{doc.hidden=true;listeners.get('visibilitychange')()}]){
    view.show(data)
    const original=active
    assert.equal(original.fields[2].textContent,data.cvv)
    assert.ok(!original.innerHTML.includes(data.number))
    stop()
    assert.equal(active,null)
    assert.deepEqual(original.fields,[])
  }
  assert.throws(()=>view.show(data),/Inactive window/)
})
