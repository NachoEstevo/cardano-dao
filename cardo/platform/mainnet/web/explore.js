import { cash,line,e } from '/ui.js'
import { cardLoad,decimal,usd } from '/amounts.js'

import { visa } from '../rates.js'
const {issue,rateBps,polygon}=visa

async function estimate(api,cents){
  const amount=(cents/100).toFixed(2)
  const {output,maxAda,expiresAt}=await api('price',{amount})
  const expires=Date.parse(expiresAt)
  if(usd(output)!==cents||!(expires>Date.now())||typeof maxAda!=='string'||
    !/^\d{1,8}(\.\d{1,6})?$/.test(maxAda))throw Error()
  const [whole,fraction='']=maxAda.split('.')
  const lovelace=BigInt(whole+fraction.padEnd(6,'0'))
  if(lovelace<=0n)throw Error()
  return {lovelace,expires}
}

export function explore(root,api,{signedIn,issuing}){
  root.innerHTML=`<section class="grid" aria-label="Personal card">
    <section class="tile main-card checkout-hero">
      <cardo-card class="account-card" tail=""></cardo-card>
      <div class="pair"><h2>Online Visa</h2><b>${cash(issue)}</b></div>
      <small>One-time issue fee. Add spending money separately.</small>
      ${!issuing?'<small>New cards are temporarily unavailable. Existing cardholders can sign in.</small>':'<small>Limited availability · One card per account</small>'}
      ${!signedIn?'<a class="pill wide '+(issuing?'primary':'')+'" href="#get-card">'+(issuing?'Get a card':'Sign in with a passkey')+'</a>':''}
      <a href="/#screens/personal-cards" class="link">View sample screens ↗</a>
    </section>
    <section class="tile checkout-step">
      <h2>Cost preview</h2>
      <form>
        <label>First top-up · USD
          <input name="amount" inputmode="decimal" maxlength="6" value="20.00" autocomplete="off" aria-describedby="cost-hint cost-error">
        </label>
        <small id="cost-hint">$5 to $100 · Leave blank for the card only</small>
        <small id="cost-error" role="alert"></small>
        <div data-fees></div>
        <button type="submit" class="pill wide primary">Preview cost in ADA</button>
        <small>Free ADA estimate · No payment or card order</small>
      </form>
      <div data-estimate role="status" aria-live="polite"></div>
    </section>
  </section>`
  const section=root.firstElementChild,form=section.querySelector('form')
  const input=form.elements.amount,button=form.querySelector('button')
  const fees=form.querySelector('[data-fees]'),error=form.querySelector('#cost-error')
  const output=section.querySelector('[data-estimate]')
  const controller=new AbortController()
  const {signal}=controller
  let timer,until=0
  function preview(){
    clearTimeout(timer)
    until=0
    button.textContent='Preview cost in ADA'
    output.textContent=error.textContent=''
    input.removeAttribute('aria-invalid')
    const raw=input.value.trim().replace(',','.')
    let gross=0
    if(raw){
      try{gross=usd(raw,500)}catch{gross=-1}
      if(gross<500||gross>10000){
        fees.replaceChildren()
        return null
      }
    }
    const load=gross?cardLoad(gross,polygon,rateBps):null
    fees.innerHTML=line('Issue fee',cash(issue))+
      (load?line('Top-up fee · '+rateBps/100+'%',cash(load.commission))+line('Polygon fee',cash(polygon)):'')+
      line('Total cost',cash(issue+gross))+line('Estimated card balance',cash(load?.net??0))
    return gross
  }
  function expire(){
    if(until&&Date.now()>=until){
      until=0
      output.textContent='Quote expired. Refresh for the latest price.'
    }
  }
  form.addEventListener('submit',async event=>{
    event.preventDefault()
    // Checkout delegates form actions to its container. Preview has no
    // permission to initiate a card order or a top-up.
    event.stopPropagation()
    if(button.disabled)return
    const gross=preview()
    if(gross===null){
      error.textContent='Enter $5 to $100 with up to two decimals, or leave this blank.'
      input.setAttribute('aria-invalid','true')
      input.focus()
      return
    }
    input.readOnly=button.disabled=true
    button.textContent='Getting prices…'
    try{
      const [card,topup]=await Promise.all([estimate(api,issue),gross?estimate(api,gross):null])
      if(signal.aborted)return
      until=Math.min(card.expires,topup?.expires??Infinity)
      const total=decimal(card.lovelace+(topup?.lovelace??0n))
      output.innerHTML='<small>Estimated maximum · ADA</small><div class="display">'+e(total)+'</div>'+
        line('Issue',decimal(card.lovelace)+' ADA')+(topup?line('First top-up',decimal(topup.lovelace)+' ADA'):'')+
        '<small>NEAR 1Click · Until '+e(new Date(until).toLocaleTimeString())+'. Excludes Cardano fees.</small>'
      button.textContent='Refresh quote'
      timer=setTimeout(expire,Math.max(0,until-Date.now())+50)
      expire()
    }catch{
      if(signal.aborted)return
      output.textContent='ADA pricing is unavailable. Try again in a moment.'
      button.textContent='Preview cost in ADA'
    }finally{
      if(!signal.aborted)input.readOnly=button.disabled=false
    }
  },{signal})
  input.addEventListener('input',preview,{signal})
  document.addEventListener('visibilitychange',expire,{signal})
  preview()
  return ()=>{
    controller.abort()
    clearTimeout(timer)
  }
}
