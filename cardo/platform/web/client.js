let controller = new AbortController()
let actor = ''
let workspace = ''

export function resetScope(user='', team='') {
  controller.abort()
  controller = new AbortController()
  actor=user
  workspace=team
}

export async function call(path, body, key=crypto.randomUUID()) {
  const {signal}=controller
  const headers={'X-Kado-Client':'cards','X-Kado-Actor':actor}
  if (body) Object.assign(headers,{'Content-Type':'application/json','Idempotency-Key':key})
  const url = path.startsWith('/') ? path : '/v1/workspaces/'+workspace+'/'+path
  const response = await fetch(url,{method:body ? 'POST':'GET',headers,signal,
    body:body && JSON.stringify(body),cache:'no-store',redirect:'error',credentials:'same-origin'})
  const result = response.headers.get('content-type')?.startsWith('text/csv') ? await response.blob() : await response.json()
  signal.throwIfAborted()
  if (!response.ok) throw Object.assign(Error(result.message),{code:result.code,status:response.status})
  return result
}

export async function passkey(mode, name) {
  const optionsJSON=await call('/v1/passkey/start',{mode,name})
  const { startAuthentication,startRegistration }=window.SimpleWebAuthnBrowser
  const action = mode==='register' ? startRegistration : startAuthentication
  const response = await action({optionsJSON})
  return call('/v1/passkey/finish',{response})
}

export async function receiptFile(file) {
  if (!file?.size) return
  if (file.size>8_000_000 || !['image/png','image/jpeg'].includes(file.type)) throw Error('Choose a PNG or JPEG under 8 MB.')
  const bitmap=await createImageBitmap(file)
  try {
    const scale=Math.min(1,1200/Math.max(bitmap.width,bitmap.height))
    const canvas=document.createElement('canvas')
    canvas.width=Math.max(1,Math.round(bitmap.width*scale))
    canvas.height=Math.max(1,Math.round(bitmap.height*scale))
    canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height)
    const encoded=canvas.toDataURL('image/png').split(',')[1]
    if (encoded.length>2600000) throw Error('Choose a smaller receipt image.')
    return encoded
  } finally { bitmap.close() }
}
