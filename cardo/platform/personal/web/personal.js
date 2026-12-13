import { e, btn, cash, amount, line, tag } from '/ui.js'

const $=id=>document.getElementById(id)
const root=$('content')
let state,wallet,busy=false,poll
const token=location.hash.slice(1)
if(location.hash) {
  history.replaceState(null,'','/')
  if(/^[0-9a-f]{64}$/.test(token)) sessionStorage.setItem('kado.personal',token)
}

async function call(data) {
  const key=sessionStorage.getItem('kado.personal')
  const r=await fetch('/session',{method:data?'POST':'GET',redirect:'error',cache:'no-store',
    signal:AbortSignal.timeout(50000),body:data?JSON.stringify(data):undefined,
    headers:{'Content-Type':'application/json','X-Kado-Client':'personal',...(key?{Authorization:'Bearer '+key}:{})}})
  const result=await r.json()
  if(!r.ok) {
    if(r.status===401) sessionStorage.removeItem('kado.personal')
    throw new Notice(result.message)
  }
  return result
}

class Notice extends Error {}
const primary=(op,text,icon='')=>btn(op,text,'pill primary wide',icon)
const secondary=(op,text)=>btn(op,text,'pill wide')
const note=(value,warn=false)=>'<p class="notice'+(warn?' warning':'')+'">'+e(value)+'</p>'
const heading=value=>'<h1>'+e(value)+'</h1>'
const hash=(label,value,link)=>'<small>'+e(label)+'</small><div class="hash">'+
  (link?'<a target="_blank" rel="noopener noreferrer" href="'+e(link)+'">'+e(value)+'</a>':e(value))+'</div>'
const busyPhases=['submitted','credit','issuing','loading','purchasing']
const check=()=>primary('check','Check status','activity')

function receipt(p,live,review) {
  if(!p) return ''
  const explorer='https://'+(live?'':'preprod.')+'cardanoscan.io/transaction/'
  return '<details'+(review && live?' open':'')+'><summary>Payment details</summary>'+
    hash(live?'Cardano deposit address':'Your Lace address',p.to)+
    (live?hash('USDT on Polygon',p.recipient)+hash('Refund address',p.owner):'')+
    hash('Cardano transaction',p.id,review?null:explorer+p.id)+
    (p.block?line('Block',p.block):'')+
    (p.polygonTx?hash('Polygon transaction',p.polygonTx,'https://polygonscan.com/tx/'+p.polygonTx):'')+
    '</details>'
}

function prices(t) {
  return line('Virtual card',cash(t.issue))+line('First top-up',cash(t.gross))+
    (t.fee?line('Deposit fee',cash(t.fee)):'')+
    line('Total',cash(t.deposit))+
    '<small>At least '+cash(t.target)+' on your card after fees.</small>'
}

function statement(s) {
  const items=(s.rows??[]).map(r=>{
    const label=r.kind==='topup'?'Top-up':r.merchant||(r.kind==='refund'?'Refund':'Purchase')
    const status=r.status && r.status!=='SUCCESS'?' · '+r.status.toLowerCase():''
    return line(label+status,(r.kind==='purchase'?'−':'+')+cash(r.amount))
  }).join('')
  const difference=s.statementDifference?note('Reported balance differs from settled activity by '+
    cash(Math.abs(s.statementDifference))+'. Check pending payments and fees in IZIPAY.',true):''
  return heading('Transactions')+items+difference+
    (s.mode==='sandbox'?(s.phase==='active'?primary('purchase','Test purchase · '+cash(s.terms.purchase),'shop'):''):
      '<small class="actions-copy">Issuer balance may be delayed. Bank fees can apply.</small>'+
      '<a class="pill primary wide link-out" href="https://izipay.me/clients/" target="_blank" rel="noopener noreferrer">Open IZIPAY</a>')+
    secondary('check','Refresh')
}

function panel(s) {
  const {phase,terms:t,payment:p,mode}=s
  const live=mode==='live'
  const unit=live?'ADA':'tADA'
  switch(phase) {
    case 'start':
      return heading('Add money')+prices(t)+
        note(live?'Mainnet · You will review the ADA payment before signing.':
          'Send 2 tADA back to your own wallet on Preprod. Card funds come from IZIPAY sandbox.',live)+
        primary('review','Connect Lace','wallet')
    case 'review': {
      const expired=p.signUntil<=Date.now()
      return heading('Review')+
        (live?note('Mainnet · This payment uses real ADA.',true)+line('USDT on Polygon',cash(t.deposit)):
          note('Both outputs go to your Lace wallet. You pay only the network fee.'))+
        line(live?'Send':'To yourself',amount(p.amount,unit))+line('Network fee',amount(p.fee,unit))+
        (live?line('Total',amount(p.amount+p.fee,unit)):line('Test balance',cash(t.credit)))+
        line('Sign before',new Date(p.signUntil).toLocaleTimeString('en-US'))+
        receipt(p,live,true)+(expired?primary('review','Refresh payment'):primary('sign','Sign in Lace','wallet'))+
        secondary('discard','Back')
    }
    case 'submitted':
      return heading(p.polygonTx?'Checking Polygon':p.block?'Checking the swap':'Confirming payment')+
        note('Keep this payment open or return later. Do not send again.')+check()
    case 'credit':
      return heading('Matching deposit')+note('Waiting for the issuer receipt. Do not send again.')+check()
    case 'submission_review':
      return heading('Payment review')+note('The signing window closed without a confirmed payment. Check the original transaction in Lace. Do not send again.',true)+check()
    case 'issue_review':
      return heading('Check card')+note('Confirm the original card ID in IZIPAY before continuing. Do not order another card.',true)+check()
    case 'funded':
      return heading('Virtual card')+line('Test balance',cash(t.credit))+line('One-time fee',cash(t.issue))+
        line('Balance after',cash(t.gross))+primary('issue','Get card · '+cash(t.issue),'card')
    case 'issued':
      return heading('Add to card')+line('Test balance',cash(t.gross))+
        line('Fees up to',cash(t.gross-t.target))+line('Card receives','At least '+cash(t.target))+
        primary('load','Top up · '+cash(t.gross),'plus')
    case 'issuing':
    case 'loading':
    case 'purchasing':
      return heading(({issuing:'Issuing card',loading:'Checking top-up',purchasing:'Checking purchase'})[phase])+
        note('The issuer is confirming your request. Do not repeat it.')+check()
    case 'active':
    case 'spent': return statement(s)
    default: return heading('Payment review')+note('Check the original payment with the provider. Do not send again.',true)
  }
}

function render(s) {
  clearTimeout(poll)
  const {card,phase,mode,payment:p}=s
  state=s
  $('mode').textContent=({live:'Mainnet · Live',sandbox:'Preprod · Sandbox',preview:'Price preview'})[mode]
  root.className=phase
  const title=card?'Available':phase==='funded'?'Test balance':'Virtual card'
  const balance=card?card.available:phase==='funded'?s.terms.credit:null
  root.innerHTML='<section class="tile hero"><div class="pair"><b>'+title+'</b>'+
    (card?tag(phase==='issued'?'issued':'active'):'<small>USD</small>')+'</div>'+
    (balance===null?'':'<div class="display">'+cash(balance)+'</div>')+
    '<cardo-card'+(card?' tail="'+e(card.tail)+'"':'')+'></cardo-card></section>'+
    '<section class="tile data">'+panel(s)+(phase==='review'?'':receipt(p,mode==='live',false))+'</section>'
  $('status').textContent=root.querySelector('h1').textContent
  if(phase==='review' && p.signUntil>Date.now())
    poll=setTimeout(()=>{if(!busy) render(s)},p.signUntil-Date.now()+100)
  if(phase==='submitted' && Date.now()<p.expires+300000) poll=setTimeout(()=>{
    if(!document.hidden && !busy) act('check',true)
  },15000)
}

async function lace(s) {
  if(!window.cardano?.lace) throw new Notice('Open Cardo in the browser with Lace installed.')
  const api=wallet??await window.cardano.lace.enable()
  wallet=api
  const id=await api.getNetworkId()
  if(id!==(s.mode==='live'?1:0)) throw new Notice('Choose '+s.network+' in Lace, then reconnect.')
  return api
}

async function run(op) {
  if(op==='refresh') return call()
  const {revision,payment:p}=state
  if(op==='review') {
    const api=await lace(state)
    const [owner,utxos,networkId]=await Promise.all([api.getChangeAddress(),api.getUtxos(),api.getNetworkId()])
    return call({revision,op,owner,utxos,networkId})
  }
  if(op==='sign') {
    const api=await lace(state)
    if((await api.getChangeAddress()).toLowerCase()!==p.ownerHex) {
      wallet=null
      throw new Notice('Lace changed accounts. Go back and reconnect.')
    }
    if(Date.now()>=p.signUntil) throw new Notice('Payment expired. Refresh the payment.')
    const witness=await api.signTx(p.cbor,true)
    const {signed,...submitted}=await call({op,revision,witness,id:p.id})
    render(submitted)
    try {
      if(await api.submitTx(signed)!==p.id) throw Error()
    } catch {
      throw new Notice('Submission unconfirmed. Check the same transaction before taking any other action.')
    }
    return submitted
  }
  return call({revision,op})
}

async function act(op,background=false) {
  if(busy) return
  busy=true
  if(!background) $('note').textContent=''
  root.setAttribute('aria-busy','true')
  try {
    const result=await run(op)
    $('note').textContent=''
    render(result)
    if(!background) root.focus({preventScroll:true})
  } catch(error) {
    const notice=error instanceof Notice?error.message:
      ['sign','review'].includes(op)?'Lace did not complete this request. Check the current payment.':
        'Connection interrupted. Check the existing payment before continuing.'
    if(op!=='refresh') {
      try { render(await call()) } catch { state=null }
    } else state=null
    if(!state) {
      root.className=''
      root.innerHTML='<section class="tile single">'+heading('Card')+
        '<p>Open the private Cardo shortcut in the browser with Lace.</p>'+primary('refresh','Refresh')+'</section>'
    }
    $('note').textContent=notice
    if(!background) $('note').scrollIntoView({block:'nearest'})
  } finally {
    root.setAttribute('aria-busy','false')
    busy=false
  }
}
root.addEventListener('click',event=>{
  const button=event.target.closest('[data-act]')
  if(button) act(button.dataset.act)
})
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden && busyPhases.includes(state?.phase) && !busy) act('check',true)
})
act('refresh')
