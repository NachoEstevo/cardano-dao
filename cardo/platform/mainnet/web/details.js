// A new non-extractable private key per viewing. The passkey authorization
// binds the corresponding public key, operation, order and current session.
export async function readDetails(request,revision,tail,current){
  const pair=await crypto.subtle.generateKey({name:'RSA-OAEP',modulusLength:3072,
    publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},false,['encrypt','decrypt'])
  const key=await crypto.subtle.exportKey('spki',pair.publicKey)
  if(!current())return
  const publicKey=btoa(String.fromCharCode(...new Uint8Array(key)))
  const {ciphertext}=await request('details',{revision,publicKey})
  if(!current())return
  const bytes=Uint8Array.from(atob(ciphertext),ch=>ch.charCodeAt(0))
  const clear=new Uint8Array(await crypto.subtle.decrypt({name:'RSA-OAEP'},pair.privateKey,bytes))
  try{
    if(!current())return
    const {number,exp,cvv}=JSON.parse(new TextDecoder().decode(clear))
    if(!/^4\d{15}$/.test(number)||!number.endsWith(tail)||!/^(0[1-9]|1[0-2])\/\d{2}$/.test(exp)||
      !/^\d{3}$/.test(cvv))throw Error('Unexpected card')
    return {number,exp,cvv}
  }finally{clear.fill(0)}
}

export function cardDetails(){
  let active
  const hide=()=>{
    if(!active)return
    clearTimeout(active.timeout)
    const {dialog}=active
    active=null
    dialog.replaceChildren()
    dialog.close()
    dialog.remove()
  }
  function show({number,exp,cvv}){
    if(document.hidden||!document.hasFocus())throw Error('Inactive window')
    hide()
    const dialog=document.createElement('dialog')
    dialog.className='private-card'
    dialog.setAttribute('aria-label','Card details')
    dialog.innerHTML='<h2>Card details</h2><small>Keep these private. Hidden after 30 seconds.</small>'+
      '<div class="private-number"><small>Card number</small><b></b></div>'+
      '<div class="pair"><div><small>Expires</small><b></b></div><div><small>CVV</small><b></b></div></div>'+
      '<button type="button" class="pill primary wide" autofocus>Hide details</button>'
    const fields=dialog.querySelectorAll('b')
    fields[0].textContent=number.match(/.{4}/g).join(' ')
    fields[1].textContent=exp
    fields[2].textContent=cvv
    dialog.querySelector('button').onclick=hide
    dialog.oncancel=event=>{event.preventDefault();hide()}
    document.body.append(dialog)
    active={dialog,timeout:setTimeout(hide,30000)}
    try{dialog.showModal()}catch{hide();throw Error('Unavailable')}
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden)hide()})
  window.addEventListener('blur',hide)
  window.addEventListener('pagehide',hide)
  window.addEventListener('beforeprint',hide)
  return {show,hide}
}
