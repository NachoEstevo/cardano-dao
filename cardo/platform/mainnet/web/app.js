import { decodeBalance,openWallet,shortfall } from '/wallet.js'
import { decimal } from '/amounts.js'
import { bech32 } from '/bech32.js'
import { receivingAddress,copyAddress,unspentAda } from './receive.js'
import { line,ico,e,avatar } from '/ui.js'
import { budgets } from './account.js'
import { checkout } from './checkout.js'

const $=id=>document.getElementById(id)
const form=$('price'),quote=$('quote'),balances=$('balances')
let snapshot,price,timer,hideBalance,generation=0

export async function api(path,body,headers={}) {
  const response=await fetch('/api/'+path,{
    method:body?'POST':'GET',redirect:'error',cache:'no-store',credentials:'same-origin',
    signal:AbortSignal.timeout(path.startsWith('card/')?55000:15000),body:body?JSON.stringify(body):undefined,
    headers:{'X-Cardo-Client':'web','Content-Type':'application/json',...headers}
  })
  const data=await response.json()
  if(response.status===401)showProfile(null)
  if(!response.ok) throw Object.assign(Error(data.message||'Please refresh.'),{status:response.status})
  return data
}

function renderQuote(){
  if(!price) return
  if(Date.parse(price.expiresAt)<=Date.now()) return clearPrice('Quote expired. Get a new price.')
  const amount=document.createElement('b')
  amount.textContent=price.maxAda+' ADA'
  const detail=document.createElement('small')
  detail.textContent='Maximum for '+price.output+' USDT · Until '+new Date(price.expiresAt).toLocaleTimeString()
  quote.replaceChildren(amount,detail)
  if(snapshot){
    const missing=shortfall(snapshot,{asset:'0',ada:price.maxAda,expiry:price.expiresAt})
    const coverage=document.createElement('small')
    coverage.textContent=missing.length ? missing[0]+' short before fees' : 'Within wallet balance before fees'
    quote.append(coverage)
  }
}

function clearPrice(note=''){
  clearTimeout(timer)
  price=null
  quote.textContent=note
}
form.elements.amount.oninput=()=>clearPrice()
form.onsubmit=async event=>{
  event.preventDefault()
  const button=form.querySelector('button')
  if(button.disabled) return
  button.disabled=form.elements.amount.readOnly=true
  clearPrice('Getting a signed quote…')
  try{
    price=await api('price',{amount:form.elements.amount.value.trim()})
    form.querySelector('button').textContent='Refresh quote'
    timer=setTimeout(()=>clearPrice('Quote expired. Get a new price.'),Date.parse(price.expiresAt)-Date.now())
    renderQuote()
  }catch(error){
    clearPrice(error.status===422?'Enter 5 to 10,000 USDT with up to two decimal places.':'Price unavailable. Try again in a moment.')
  }finally{button.disabled=form.elements.amount.readOnly=false}
}

const wallets=document.querySelectorAll('[data-wallet]')
function hide(){
  generation++
  clearTimeout(hideBalance)
  snapshot=null
  balances.replaceChildren()
  renderQuote()
}
function showWallet(wallet,ver){
  const current=()=>generation===ver && !$('wallet').hidden
  const extend=()=>{
    clearTimeout(hideBalance)
    hideBalance=setTimeout(hide,120000)
  }
  balances.innerHTML=`<div id="holdings"></div>
    <div class="pair"><button type="button" id="receive" class="pill primary">Receive ADA</button>
    <button type="button" class="link" id="hide">Hide wallet</button></div>
    <div id="destination"></div>
    <details><summary>Check a transfer</summary>
      <form id="lookup">
        <label>Transaction hash<input type="text" required maxlength="64" pattern="[0-9a-fA-F]{64}" autocomplete="off" spellcheck="false"></label>
        <button class="pill wide" type="submit">Check wallet</button>
        <small id="received">Checks unspent outputs in this wallet, including change.</small>
      </form>
    </details>`
  const updateHoldings=()=>{
    $('holdings').innerHTML=`<div class="display">${e(snapshot.ada)} ADA</div>`+line('USDCx',snapshot.usdcx)
    renderQuote()
  }
  updateHoldings()
  $('hide').onclick=hide
  $('receive').onclick=async event=>{
    const button=event.currentTarget,target=$('destination')
    button.disabled=true
    target.replaceChildren()
    extend()
    try{
      const {address,reused}=await receivingAddress(wallet,bech32)
      if(!current())return
      target.innerHTML='<small>ADA · Cardano Mainnet. Compare the full address in your wallet before sending. Funds stay in your wallet. No conversion or card credit.</small>'+
        (reused?'<small>Previously used address. Its history is public.</small>':'')+
        '<code></code><button class="link" type="button">Copy address</button>'
      target.querySelector('code').textContent=address
      const copy=target.querySelector('button')
      copy.onclick=async()=>{
        extend()
        copy.disabled=true
        try{
          await copyAddress(wallet,bech32,address,()=>current() && copy.isConnected)
          copy.textContent='Copied · Verify in your wallet'
        }catch{target.textContent='Couldn’t verify and copy. Reconnect or use Receive in your wallet.'}
        finally{copy.disabled=false}
      }
    }catch{target.textContent='Address unavailable. Use Receive in your wallet.'}
    finally{button.disabled=false}
  }
  $('lookup').onsubmit=async event=>{
    event.preventDefault()
    const input=event.currentTarget.querySelector('input'),button=event.currentTarget.querySelector('button')
    const result=$('received')
    button.disabled=input.readOnly=true
    extend()
    try{
      const amount=await unspentAda(wallet,input.value.toLowerCase())
      const value=await wallet.getBalance()
      if(await wallet.getNetworkId()!==1)throw Error()
      if(!current())return
      snapshot=decodeBalance(value,1)
      updateHoldings()
      result.textContent=amount>0n ? decimal(amount)+' ADA unspent from this transaction, including any change.' :
        'No matching unspent outputs. Check your wallet history before sending again.'
    }catch{
      if(current()){
        hide()
        balances.textContent='Couldn’t read this wallet. Reconnect and check your wallet history.'
      }
    }
    finally{button.disabled=input.readOnly=false}
  }
  $('lookup').oninput=()=>{$('received').textContent=''}
  extend()
}
for(const button of wallets) button.onclick=async()=>{
  for(const b of wallets) b.disabled=true
  hide()
  const ver=generation
  balances.textContent='Checking your wallet…'
  try{
    const {wallet,balance:account}=await openWallet(button.dataset.wallet)
    if(account.network!==1) throw Error('Select Cardano Mainnet in your wallet and reconnect.')
    if($('wallet').hidden || generation!==ver)return
    snapshot=account
    showWallet(wallet,ver)
  }catch(error){if(generation===ver)balances.textContent=error.message}
  finally{for(const b of wallets) b.disabled=false}
}
async function block(){
  try{
    const {block,time}=await api('tip')
    $('block').textContent='Cardano Mainnet · '+block.toLocaleString('en-US')+' · '+new Date(time*1000).toLocaleTimeString()
  }catch{$('block').textContent='Cardano Mainnet · Block unavailable'}
}

const account=budgets(api)
const card=checkout(async(path,body,headers)=>{
  if(path==='card/details'||(path==='card/issue'&&body?.termsAccepted===true)||
    (['card/issue','card/load'].includes(path) && body?.route==='balance')){
    const action=path.split('/')[1]
    const {optionsJSON,nonce}=await api('card/challenge',{action,body},headers)
    const response=await window.SimpleWebAuthnBrowser.startAuthentication({optionsJSON})
    if($('card').hidden)throw Error('Card closed')
    body={...body,proof:{nonce,response}}
  }
  return api(path,body,headers)
})
const routes=[
  ['teams','Overview','home'],['requests','Requests','requests'],['people','People','people'],
  ['activity','Activity','clock'],['wallet','Wallet','wallet'],['card','Cards','card'],
  ['transactions','Card history','activity'],['help','Help','help']
]
const menu=([id,label,icon])=>'<button type="button" data-route="'+id+'">'+ico(icon)+label+'</button>'
function navigation(role){
  const current=location.hash==='#get-card'?'card':routes.find(r=>'#'+r[0]===location.hash)?.[0]??'wallet'
  const team=role && role!=='personal'
  const manager=role==='owner'||role==='admin'
  const visible=routes.filter(([id])=>{
    if(id===current)return true
    if(id==='requests')return team && role!=='admin'
    if(id==='people')return manager
    if(id==='activity')return role && role!=='admin' && role!=='approver'
    if(id==='transactions')return current==='card'
    return true
  })
  const priority=team?['teams','requests','people','activity','wallet']:['wallet','teams','card']
  const primary=priority.map(id=>visible.find(r=>r[0]===id)).filter(Boolean).slice(0,3)
  $('desktop').innerHTML=visible.map(menu).join('')
  $('mobile').innerHTML=primary.map(menu).join('')+
    '<button type="button" id="more" aria-expanded="false" aria-controls="extra">'+ico('more')+'More</button>'
  $('extra').innerHTML=visible.filter(r=>!primary.includes(r)).map(menu).join('')
  more(false)
  for(const link of document.querySelectorAll('nav button')){
    if(link.dataset.route===current || link.id==='more'&&!primary.some(r=>r[0]===current))
      link.setAttribute('aria-current','page')
  }
}
function more(expand){
  $('extra').hidden=!expand
  $('more').setAttribute('aria-expanded',String(expand))
}
document.addEventListener('click',event=>{
  if(card.signing&&event.target.closest('a,[data-route],#more')){
    event.preventDefault()
    return
  }
  if(event.target.closest('#more'))return more($('extra').hidden)
  more(false)
  const nav=event.target.closest('[data-route]')
  if(nav){
    const tools=$('account-tools')
    if(nav.id==='profile' && tools){
      tools.open=true
      tools.querySelector('summary').focus()
      return
    }
    location.hash=nav.dataset.route
  }
})
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&!$('extra').hidden){more(false);$('more').focus()}
})
function showProfile(person){
  $('profile').className=person?'profile':'pill'
  $('profile').innerHTML=person?avatar(person.name)+'<b>'+e(person.name)+'</b>'+ico('chevron'):'Sign in'
  $('profile').setAttribute('aria-label',person?'Account · '+person.name:'Sign in')
  if(!person)navigation()
}
window.addEventListener('cardo:profile',event=>showProfile(event.detail))
window.addEventListener('cardo:space',event=>{
  const {kind,role}=event.detail
  navigation(kind==='company'?role:'personal')
})
let page=0
function open(){
  if(card.signing){
    history.replaceState(history.state,'','#card')
    return
  }
  const ver=++page
  const joining=location.hash==='#get-card'
  const [route,label]=joining?['card','Cards']:routes.find(r=>'#'+r[0]===location.hash)??routes.find(r=>r[0]==='wallet')
  const active=route==='transactions'?'card':joining||['people','requests','activity'].includes(route)?'teams':route
  $('page-title').textContent=label
  document.title=label+' · Cardo'
  for(const section of ['wallet','card','teams','help'])$(section).hidden=active!==section
  navigation()
  if(active==='wallet')block()
  else hide()
  if(active==='teams')account.open()
  else {
    account.close()
    if(active!=='card')api('me').then(me=>{if(page===ver)showProfile(me.profile)}).catch(()=>{if(page===ver)showProfile(null)})
  }
  if(active==='card')card.open()
  else card.close()
  window.scrollTo(0,0)
}
window.addEventListener('pagehide',()=>{page++;showProfile(null);hide();account.close();card.close()})
window.addEventListener('beforeunload',event=>{
  if(card.signing){event.preventDefault();event.returnValue=true}
})
window.addEventListener('pageshow',event=>{if(event.persisted)open()})
window.addEventListener('hashchange',open)
document.addEventListener('visibilitychange',()=>{if(!document.hidden)renderQuote()})
open()
