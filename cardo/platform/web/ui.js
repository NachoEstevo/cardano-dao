import { icon } from '/icons.js'

const glyphs={
  home:'M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z',
  activity:'M3 7h17m-5-5 5 5-5 5M21 17H4m5-5-5 5 5 5',
  people:'M2 20v-2a6 6 0 0 1 12 0v2m-6-10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M16 4a3.5 3.5 0 0 1 0 6m1 3a6 6 0 0 1 5 6v1',
  requests:'M6 3h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm2 9 3 3 5-6',
  bell:'M4 17c3-4 1-8 3-11a6 6 0 0 1 10 0c2 3 0 7 3 11ZM9 20q3 4 6 0',
  chevron:'m6 9 6 6 6-6', more:'M5 12h.2M12 12h.2M19 12h.2',
  exit:'M10 4H4v16h6M9 12h12m-5-5 5 5-5 5',
  snow:'M12 2v20M3 7l18 10M3 17 21 7M9 4l3 3 3-3M9 20l3-3 3 3M3 10l4-1-1-4m15 9-4 1 1 4M3 14l4 1-1 4M21 10l-4-1 1-4',
  download:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  shop:'M3 9h18l-2-6H5L3 9Zm1 0v12h16V9M9 21v-7h6v7',
  copy:'M8 8h12v13H8zM4 16V3h12',
  bank:'m3 9 9-6 9 6H3Zm3 3v5m6-5v5m6-5v5M3 21h18',
  help:'M9 9a3 3 0 1 1 5 2c-1 1-2 1-2 3m0 3h.01M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0',
  receipt:'M5 3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2-3 2zM9 9h6m-6 5h5',
  back:'m10 5-7 7 7 7M3 12h18'
}
export const ico = name=>Object.hasOwn(glyphs,name) ?
  `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${name==='more'?3.4:1.75}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${glyphs[name]}"/></svg>` : icon(name)
export const e = text=>String(text ?? '').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))
export const cash = n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100)
export const amount = (n,unit)=>new Intl.NumberFormat('en-US',{maximumFractionDigits:6}).format(n/1e6)+' '+unit
export const day = value=>new Date(value).toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'})
export const when = value=>new Date(value).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
export const title = text=>text[0].toUpperCase()+text.slice(1)
export const label = { issue:'New card',fund:'Treasury funding',load:'Card top-up',budget:'Funding limit',
  return:'Return funds',withdraw:'Withdrawal',unfreeze:'Unfreeze',retire:'Retire card' }
export const avatar = name=>`<span class="avatar">${e(name.split(' ').map(w=>w[0]).join('').toUpperCase().slice(0,2))}</span>`
export const btn=(action,text,style='pill',symbol='',id='')=>`<button type="button" class="${style}" data-act="${action}" data-id="${e(id)}">${symbol?ico(symbol):''}${e(text)}</button>`
export const quick=(action,text,symbol,id='')=>`<button type="button" class="quick" data-act="${action}" data-id="${e(id)}"><span>${ico(symbol)}</span>${e(text)}</button>`
export const iconBtn=(action,text,symbol,id='')=>`<button type="button" class="circle" title="${e(text)}" aria-label="${e(text)}" data-act="${action}" data-id="${e(id)}">${ico(symbol)}</button>`
export const line=(key,value)=>`<div class="line"><span>${e(key)}</span><b>${e(value)}</b></div>`
