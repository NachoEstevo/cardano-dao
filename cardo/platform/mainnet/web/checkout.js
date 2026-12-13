import { e,cash,line,tag,ico,merchantMark } from '/ui.js'
import { openWallet,shortfall } from '/wallet.js'
import { cardDetails,readDetails } from './details.js'
import { explore } from './explore.js'
import { decimal,usd,cardLoad } from '/amounts.js'

const button=(action,label,style='primary')=>
  `<button type="button" class="pill wide ${style}" data-checkout="${action}">${e(label)}</button>`
const refresh=()=>button('view','Check status','')
const date=ms=>new Date(ms).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit'})
const ada=amount=>decimal(amount)+' ADA'
const usdt=invoice=>decimal(invoice.units)+' USDT'
const address=(label,value)=>`<small>${e(label)}</small><code>${e(value)}</code>`
const gate=(title,note,cta)=>`<section class="get-card entrance"><div class="product-img"><cardo-card angled tail=""></cardo-card></div><div class="intro-copy"><h2>${e(title)}</h2><p>${e(note)}</p>${cta}</div></section>`
const teams=label=>`<a class="pill wide primary" href="#teams">${e(label)}</a>`
const issuer='<a class="link" href="https://izipay.me/clients/login.php" target="_blank" rel="noopener noreferrer">Open IZIPAY ↗</a>'
const waiting='Check the original payment before trying again. Do not send twice.'
class Notice extends Error {}

function orderForm(s,values={}){
  const issue=s.phase==='start',p=s.pricing
  const route=values.route??(s.customer?'polygon':'direct')
  if(issue&&!p.canIssue)return '<h2>Issuing paused</h2><p>No new cards are available right now.</p>'+refresh()
  if(s.card?.frozen)return '<h2>Card frozen</h2><p>Check your card in IZIPAY before adding money.</p>'+refresh()
  return `<h2>${issue?'Online Visa':'Add money'}</h2>
    <form autocomplete="off">
      ${issue?line('One-time issue fee',cash(p.issue))+
        '<small>The fee covers issuance only. Add money separately.</small>'+
        '<label>Cardholder email<input type="email" required name="email" maxlength="254" autocomplete="email" aria-describedby="mail-help" value="'+e(values.email)+'"></label>'+
        '<small id="mail-help">Use your own email for purchase verification codes.</small>'+
        (s.customer?'<label>Confirm email<input type="email" required name="confirmEmail" maxlength="254" autocomplete="off"></label>':''):
        '<label>Amount · USD<input name="amount" inputmode="decimal" required maxlength="6" value="'+e(values.amount??'10.00')+'" aria-describedby="range"></label>'+
        '<small id="range">$5 to $100 per top-up</small>'}
      <label>Pay with<select name="route">
        <option value="direct" ${route==='direct'?'selected':''}>Lace · ADA</option>
        <option value="polygon" ${route==='polygon'?'selected':''}>Polygon · USDT</option>
        ${p.available>0?'<option value="balance" '+(values.route==='balance'?'selected':'')+'>Business balance · '+cash(p.available)+'</option>':''}
      </select></label>
      <small data-lace-warning ${route==='direct'?'':'hidden'}>NEAR pays from a third-party address. IZIPAY may delay or reject the deposit.</small>
      <button class="pill primary wide" type="submit">Review ${issue?'card':'top-up'}</button>
    </form>`
}

function orderSummary(s,values,estimate){
  const issue=s.phase==='start',direct=values.route!=='balance',p=s.pricing
  const gross=issue?p.issue:usd(values.amount,500)
  if(!issue&&gross>10000)throw new Notice('Enter $5 to $100 with up to two decimal places.')
  if(!direct&&p.available<gross)throw new Notice('Insufficient business balance. Choose Lace or reduce the amount.')
  const load=issue?null:cardLoad(gross,p.polygon,p.rateBps)
  return `<h2>Review ${issue?'card':'top-up'}</h2>`+
    line('Pay with',direct?(values.route==='polygon'?'Polygon · USDT':'Lace · ADA'):'Business balance')+
    (issue?line('Cardholder',values.email)+line('Online Visa',cash(gross))+line('Top-up included',cash(0)):
      line('Amount',cash(gross))+line('Fee · '+p.rateBps/100+'%',cash(load.commission))+
      line('Polygon fee',cash(load.networkFee))+line('Estimated credit',cash(load.net)))+
    (estimate?line('Estimated ADA',estimate+' ADA')+'<small>Before Cardano fees. NEAR sends USDT on Polygon to IZIPAY. Third-party deposits can be delayed or rejected.</small>':'')+
    (direct?'<small>IZIPAY creates one invoice. You can’t switch payment methods after this step.</small>':
      line('Remaining balance',cash(p.available-gross))+'<small>This immediately charges your business balance.</small>')+
    (issue?'<small>The issue fee is non-refundable. Top-ups are separate.</small>':'')+
    (issue&&s.customer?'<small>Rely operates this limited release through IZIPAY Business. Both can access your card and payments. Keep your passkey. There is no account recovery.</small>'+
      '<small>Bank fees may apply to purchases and declines. <a class="link" href="https://izipay.me/api-docs/" target="_blank" rel="noopener noreferrer">Fees ↗</a></small>'+
      '<label class="checkout-consent"><input type="checkbox" data-terms><span>I control this email, accept the <a class="link" href="https://izipay.me/terms-conditions" target="_blank" rel="noopener noreferrer">IZIPAY terms</a> and meet the <a class="link" href="https://izipay.me/aml-kyc-policy" target="_blank" rel="noopener noreferrer">eligibility rules</a>. I agree to share my email with Rely and IZIPAY for my own card and verification codes.</span></label>':'')+
    button('confirm',(direct?'Create invoice':issue?'Buy card':'Top up')+' · '+cash(gross))+
    button('edit','Edit','')
}

function paymentScreen(s){
  const inv=s.invoice,p=s.payment
  const title=s.kind==='load'?'Card top-up':'Online Visa'
  const order=line(title,cash(s.gross))+(s.kind==='load'&&Number.isInteger(s.net)?line('Expected credit',cash(s.net)):'')
  const receipt=(p?.id?address('Cardano transaction',p.id):'')+
    (s.block?line('Mainnet block',s.block):'')+(s.polygonTx?address('Polygon transaction',s.polygonTx):'')
  if(s.phase==='submitted'||s.phase==='processing')
    return '<h2>Payment pending</h2>'+order+'<p>Waiting for IZIPAY confirmation. Do not send again.</p>'+receipt+refresh()
  if(s.phase==='support'||!inv||inv.expires<=Date.now())
    return '<h2>Check payment</h2><p>'+waiting+'</p>'+receipt+refresh()+
      (s.phase==='support'&&s.canReset?button('reset','Dismiss expired unpaid invoice',''):'')
  if(s.phase==='invoice'){
    if(inv.method==='polygon'||(!inv.method&&inv.recipient)){
      return '<h2>Pay with USDT</h2>'+order+line('Network','Polygon PoS')+
        line('Amount to receive',usdt(inv))+line('Expires',date(inv.expires))+
        address('Single-use IZIPAY address',inv.recipient)+
        '<button type="button" class="link" data-copy-invoice>'+ico('copy')+'Copy address</button>'+
        '<small>Send the exact amount after fees. Verify the full address and never reuse it. After paying, select Check status. Do not send again.</small>'+refresh()
    }
    return '<h2>Payment</h2>'+order+line('Invoice',usdt(inv))+line('Expires',date(inv.expires))+
      '<small>Transfers are irreversible.</small>'+
      '<small>NEAR pays IZIPAY from a third-party address. Acceptance is unconfirmed. Cardo uses your wallet address and inputs to prepare the payment.</small>'+
      '<label class="checkout-consent"><input type="checkbox" data-risk>I accept the risk of delay or loss and haven’t paid this invoice.</label>'+
      '<button type="button" class="pill primary wide" data-checkout="prepare" disabled>Get ADA quote with Lace</button>'+refresh()
  }
  if(s.phase!=='review'||!p?.cbor)throw new Notice(waiting)
  if(p.signUntil<=Date.now())return '<h2>Quote expired</h2><p>Check Lace before requesting another quote.</p>'+refresh()
  return '<h2>Review payment</h2>'+order+
    line('NEAR delivers',usdt(inv))+line('Payment',ada(p.amount))+line('Cardano fee',ada(p.fee))+
    line('Total',ada(p.amount+p.fee))+line('Sign before',date(p.signUntil))+
    address('NEAR · Cardano Mainnet',p.to)+
    (p.owner?address('Your wallet · change and refunds',p.owner):'')+
    '<small>Check the recipient, amount and fee in Lace. Change returns to your wallet. Transfers are irreversible and IZIPAY may reject third-party deposits.</small>'+
    button('sign','Sign in Lace · '+ada(p.amount+p.fee))+refresh()
}

function paymentReceipt(s){
  if(s.phase!=='active'||!s.card)return ''
  const paid=s.kind==='issue'?line('Issue fee paid',cash(s.gross)):''
  if(!s.block||!s.polygonTx||!s.payment?.id)return paid
  return paid+'<details><summary>Cardano payment</summary>'+
    line('ADA sent',ada(s.payment.amount))+line('Network fee',ada(s.payment.fee))+
    (s.kind==='load'?line('Top-up credit',cash(s.net)):'')+
    '<div class="pair"><a class="link" target="_blank" rel="noopener noreferrer" href="https://cardanoscan.io/transaction/'+e(s.payment.id)+'">Block '+e(s.block)+' ↗</a>'+
    '<a class="link" target="_blank" rel="noopener noreferrer" href="https://polygonscan.com/tx/'+e(s.polygonTx)+'">Polygon ↗</a></div></details>'
}

function activity(rows){
  const body=!rows?'<small>History unavailable. Refresh your card.</small>':
    !rows.length?'<small>Your purchases and top-ups will appear here.</small>':
    rows.map(r=>'<div class="row">'+merchantMark(r.merchant||r.kind)+
      '<span class="text"><b>'+e(r.merchant||r.kind)+'</b><small>'+e(r.date)+' UTC</small></span>'+
      '<span class="end"><b>'+(['topup','refund'].includes(r.kind)?'+':'−')+cash(r.amount)+'</b><small>'+e(r.status)+'</small></span></div>').join('')
  return '<section class="tile"><h2>Transactions</h2>'+body+'</section>'
}

function layout(s,body){
  const card=s.card
  return `<div class="grid">
    <div class="tile main-card checkout-hero">
      ${card?'<div class="pair"><b>Available</b>'+tag(card.frozen?'frozen':'active')+'</div><div class="display">'+cash(card.available)+'</div>':''}
      <cardo-card class="account-card" tail="${e(card?.tail)}"></cardo-card>
      ${card&&!card.frozen&&s.phase==='active'?button('details','View card details','')+
        '<small class="privacy-note">Passkey required · Pause screen sharing first</small>':''}
      ${card?'<div class="pair"><b>Visa · '+e(card.tail)+'</b>'+(s.customer?'':issuer)+'</div>':''}
      ${paymentReceipt(s)}
      ${s.pricing.available?line('Business balance',cash(s.pricing.available)):''}
      <button type="button" class="link" data-checkout="view">Refresh</button>
    </div>
    <div class="stack"><section class="tile checkout-step">${body}</section>${card?activity(s.rows):''}</div>
  </div>`
}

async function connect(){
  if(!window.cardano?.lace?.enable)throw new Notice('Open Cardo in the browser with Lace installed.')
  const wallet=await window.cardano.lace.enable()
  if(await wallet.getNetworkId()!==1)throw new Notice('Select Cardano Mainnet in Lace.')
  return wallet
}

// A balance can include tokens and funds split between different keys.
// Screen out unsupported wallets locally before opening a fixed-route invoice.
// The server still selects and verifies the exact inputs at payment time.
async function checkLaceInputs(wallet,minimum){
  const owner=(await wallet.getChangeAddress()).toLowerCase()
  const rows=await wallet.getUtxos()
  if(await wallet.getNetworkId()!==1||owner!==(await wallet.getChangeAddress()).toLowerCase())
    throw new Notice('Reconnect your Lace Mainnet account. No invoice was created.')
  if(!/^(?:(?:01|21)[a-f0-9]{112}|61[a-f0-9]{56})$/.test(owner)||!Array.isArray(rows)||
     rows.length>128||JSON.stringify(rows).length>1048000)
    throw new Notice('This wallet is unsupported. Choose Polygon USDT. No invoice was created.')
  const decoder=new globalThis.CBOR.Decoder({mapsAsObjects:false,useRecords:false,structuredClone:false})
  const groups=new Map()
  for(const row of rows){
    if(typeof row!=='string'||row.length>16384||row.length%2||!/^[a-f0-9]+$/i.test(row))
      throw new Notice('Choose a simpler Lace account or Polygon USDT. No invoice was created.')
    const [,output]=decoder.decode(Uint8Array.from(row.match(/../g),s=>parseInt(s,16)))
    const field=n=>output instanceof Map?output.get(n):output[n]
    const address=field(0),coin=field(1)
    if(field(2)!=null||field(3)!=null||!(address instanceof Uint8Array)||
      !(Number.isSafeInteger(coin)||typeof coin==='bigint')||coin<=0)continue
    const hex=Array.from(address,b=>b.toString(16).padStart(2,'0')).join('')
    if(!/^(?:(?:01|21)[a-f0-9]{112}|61[a-f0-9]{56})$/.test(hex))continue
    const key=hex.slice(2,58)
    if(key!==owner.slice(2,58)&&!(owner.startsWith('01')&&hex.startsWith('01')&&hex.slice(58)===owner.slice(58)))continue
    if(!groups.has(key))groups.set(key,[])
    groups.get(key).push(BigInt(coin))
  }
  for(const amounts of groups.values()){
    const total=amounts.sort((a,b)=>Number(b-a)).slice(0,12).reduce((a,b)=>a+b,0n)
    if(total>=minimum)return
  }
  throw new Notice('Lace needs '+decimal(minimum)+' ADA in ADA-only inputs from one address. Choose Polygon USDT or another account. No invoice was created.')
}

export function checkout(api){
  const root=document.getElementById('card')
  const details=cardDetails()
  let profile,state,values,timer,stopPreview,estimateExpiry,epoch=0,busy=false,signing=false
  const current=ver=>ver===epoch&&!root.hidden
  const call=(action,body={})=>api('card/'+action,body,{'X-Cardo-Person':profile.id})
  function display(html){
    root.innerHTML=html+'<p class="checkout-notice" tabindex="-1"></p>'
  }
  function notice(message){
    const box=root.querySelector('.checkout-notice')
    box.textContent=message
    box.focus()
  }
  function render(s){
    clearTimeout(timer)
    state=s
    values=null
    if(location.hash==='#transactions'){
      const receipt=paymentReceipt(s)
      const history=s.phase==='active'?(receipt?'<div class="tile">'+receipt+'</div>':'')+activity(s.rows):
        '<section class="tile"><h2>'+ (s.phase==='start'?'No card yet':'Check your order')+'</h2></section>'
      display(history+'<div class="pair"><a class="link" href="#card">Open Cards →</a><button class="link" data-checkout="view">Refresh</button></div>')
      return
    }
    display(layout(s,s.phase==='start'||s.phase==='active'?orderForm(s):paymentScreen(s)))
    if(['submitted','processing'].includes(s.phase))timer=setTimeout(()=>{
      if(!root.hidden&&!document.hidden)run('view',true)
    },15000)
    else if(['invoice','review'].includes(s.phase)){
      const expiry=s.phase==='review'?Math.min(s.invoice.expires,s.payment.signUntil):s.invoice.expires
      if(expiry>Date.now())timer=setTimeout(()=>{if(!busy)render(s)},expiry-Date.now()+100)
    }
  }
  async function pay(ver,p){
    const wallet=await connect()
    if(!current(ver))return
    const fresh=await call('view')
    if(!current(ver))return
    if(fresh.revision!==state.revision||fresh.phase!=='review'||fresh.payment?.id!==p.id){
      render(fresh)
      return
    }
    if((await wallet.getChangeAddress()).toLowerCase()!==p.ownerHex||await wallet.getNetworkId()!==1)
      throw new Notice('Your Lace account changed. Return to the original Mainnet wallet.')
    if(!current(ver))return
    if(Date.now()>=p.signUntil||Date.now()>=state.invoice.expires)throw new Notice('Quote expired. Check payment status.')
    root.querySelector('[data-checkout="sign"]').textContent='Review in Lace. Keep this page open.'
    const witness=await wallet.signTx(p.cbor,true)
    if(!current(ver))return
    if(await wallet.getNetworkId()!==1||(await wallet.getChangeAddress()).toLowerCase()!==p.ownerHex)
      throw new Notice('Your Lace account changed. Check the original payment.')
    if(!current(ver))return
    const {signed,...result}=await call('seal',{witness,id:p.id,revision:state.revision})
    if(!current(ver))return
    if(!signed||result.phase!=='submitted'||result.payment?.id!==p.id)throw new Notice(waiting)
    render(result)
    try{
      if(await wallet.submitTx(signed)!==p.id)throw Error()
    }catch{throw new Notice('Submission unconfirmed. Check the transaction in Lace. Do not pay again.')}
  }
  async function run(action,automatic=false){
    if(busy||root.hidden)return
    const ver=epoch
    busy=true
    signing=action==='sign'
    clearTimeout(timer)
    root.setAttribute('aria-busy','true')
    root.inert=true
    let message=''
    try{
      if(action==='view'){
        if(!profile){
          const me=await api('me')
          if(!current(ver))return
          profile=me.profile
          window.dispatchEvent(new CustomEvent('cardo:profile',{detail:profile}))
        }
        const next=await call('view')
        if(current(ver))render(next)
      }else if(action==='details'&&state?.phase==='active'&&state.card){
        const info=await readDetails(call,state.revision,state.card.tail,()=>current(ver))
        if(info&&current(ver))details.show(info)
      }else if(action==='edit'){
        display(layout(state,orderForm(state,values)))
        values=null
      }else if(action==='confirm'&&values){
        if(values.route==='direct'&&!(estimateExpiry>Date.now())){
          message='ADA estimate expired. Select Edit to refresh the quote. No invoice was created.'
          return
        }
        if(state.customer&&state.phase==='start'){
          if(!root.querySelector('[data-terms]')?.checked){message='Review the terms and confirm your email first.';return}
          values.termsAccepted=true
        }
        const next=await call(state.phase==='start'?'issue':'load',{...values,revision:state.revision})
        if(current(ver))render(next)
      }else if(action==='reset'&&state?.phase==='support'&&state.canReset){
        const next=await call('reset',{revision:state.revision})
        if(current(ver))render(next)
      }else if(action==='prepare'){
        if(!root.querySelector('[data-risk]')?.checked)throw new Notice('Review the transfer risks first.')
        if(Date.now()>=state.invoice.expires)throw new Notice('Invoice expired. Check payment status.')
        const wallet=await connect()
        const [owner,utxos]=await Promise.all([wallet.getChangeAddress(),wallet.getUtxos()])
        const networkId=await wallet.getNetworkId()
        if(networkId!==1||owner!==await wallet.getChangeAddress())throw new Notice('Reconnect your Lace Mainnet account.')
        if(!current(ver))return
        const next=await call('prepare',{revision:state.revision,owner,utxos,networkId})
        if(current(ver))render(next)
      }else if(action==='sign')await pay(ver,state.payment)
    }catch(error){
      if(!current(ver))return
      if(action==='view'&&(error.status===401||error.status===403)){
        const signedIn=!!profile&&error.status===403
        if(!signedIn)profile=null
        state=values=null
        if(location.hash==='#transactions'){
          display(gate('Card transactions','Purchase history is available to the cardholder.',teams(signedIn?'Open overview':'Sign in')))
        }else{
          const access=await api('card/access').catch(()=>({issuing:false}))
          if(!current(ver))return
          stopPreview=explore(root,api,{signedIn,issuing:access.issuing})
          if(signedIn&&access.issuing)root.querySelector('.checkout-hero').insertAdjacentHTML('beforeend',
            '<small>Card access is currently unavailable.</small><a class="pill wide" href="#get-card">Check access again</a>')
        }
      }else if(error.status===401){
        profile=state=values=null
        display(gate('Sign in again','Check your existing order before paying.',teams('Sign in')))
      }else if(action==='confirm'&&error.name==='NotAllowedError'){
        message='Passkey cancelled. No order submitted.'
      }else if(action==='details'){
        message=error.name==='NotAllowedError'?'Passkey cancelled. Your card is still hidden.':
          'Couldn’t verify card details. Refresh and try again.'
      }else{
        message=error instanceof Notice||Number.isInteger(error.status)?error.message:
          action==='prepare'?'Check your Lace connection and Mainnet balance.':
          action==='sign'?'Lace did not confirm submission. Check the original payment before trying again.':waiting
        display(gate('Card status','Issuer status unconfirmed. Check the existing order before paying again.',refresh()))
      }
    }finally{
      busy=false
      signing=false
      root.inert=false
      root.removeAttribute('aria-busy')
      if(!current(ver)){
        if(!root.hidden)open()
      }else if(message)notice(message)
      else if(!automatic)root.querySelector('.checkout-step')?.scrollIntoView({block:'nearest'})
    }
  }
  root.addEventListener('click',event=>{
    const copy=event.target.closest('[data-copy-invoice]')
    if(copy && state?.phase==='invoice' && state.invoice.expires>Date.now() && state.invoice.recipient){
      navigator.clipboard.writeText(state.invoice.recipient).then(
        ()=>{copy.textContent='Copied · Check before sending'},
        ()=>{copy.textContent='Select the address to copy it manually'})
      return
    }
    const control=event.target.closest('[data-checkout]')
    if(control)run(control.dataset.checkout)
  })
  root.addEventListener('change',event=>{
    if(event.target.matches('[data-risk]'))root.querySelector('[data-checkout="prepare"]').disabled=!event.target.checked
    if(event.target.name==='route')root.querySelector('[data-lace-warning]').hidden=event.target.value!=='direct'
  })
  root.addEventListener('submit',async event=>{
    event.preventDefault()
    if(busy||stopPreview||!state)return
    const draft=Object.fromEntries(new FormData(event.target))
    if(draft.amount)draft.amount=draft.amount.trim().replace(',','.')
    if(draft.email)draft.email=draft.email.trim()
    const ver=epoch,form=event.target
    busy=true
    form.inert=true
    form.setAttribute('aria-busy','true')
    try{
      if(state.customer&&state.phase==='start'){
        if(draft.confirmEmail?.trim().toLowerCase()!==draft.email.toLowerCase())
          throw new Notice('Email addresses must match.')
        delete draft.confirmEmail
      }
      let summary=orderSummary(state,draft)
      if(draft.route==='direct'){
        // Read balances and get an estimate before opening a single-method
        // invoice. No wallet address or payment details leave the browser here.
        const {wallet,balance}=await openWallet('lace')
        if(!current(ver))return
        if(balance.network!==1)throw new Notice('Select Mainnet in Lace. No invoice was created.')
        const estimate=await api('price',{amount:draft.amount??(state.pricing.issue/100).toFixed(2)})
        if(!current(ver))return
        const [whole,part='']=estimate.maxAda.split('.')
        const minimum=BigInt(whole+part.padEnd(6,'0'))+1500000n
        const required=decimal(minimum)
        const missing=shortfall(balance,{asset:'0',ada:required,expiry:estimate.expiresAt})
        if(missing.length)throw new Notice('Keep at least '+required+' ADA in Lace, including 1.5 ADA for change and fees. No invoice was created.')
        await checkLaceInputs(wallet,minimum)
        if(!current(ver))return
        estimateExpiry=Date.parse(estimate.expiresAt)
        summary=orderSummary(state,draft,estimate.maxAda)
      }
      display(layout(state,summary))
      values=draft
      root.querySelector('.checkout-step').scrollIntoView({block:'nearest'})
    }catch(error){
      if(current(ver))notice(error instanceof Notice||error.status===422?error.message:'Check your Lace connection and try the quote again. No invoice was created.')
    }finally{
      form.inert=false
      form.removeAttribute('aria-busy')
      busy=false
      if(!current(ver)&&!root.hidden)open()
    }
  })
  function close(){
    epoch++
    stopPreview?.()
    stopPreview=null
    details.hide()
    clearTimeout(timer)
    profile=state=values=null
    root.replaceChildren()
  }
  function open(){
    close()
    display('<p role="status">Opening card…</p>')
    run('view',true)
  }
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden&&!root.hidden&&['processing','submitted'].includes(state?.phase))run('view',true)
  })
  return {open,close,get signing(){return signing}}
}
