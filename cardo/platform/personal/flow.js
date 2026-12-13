import { randomUUID } from 'node:crypto'
import { buildPayment, attachWitness, walletOwner, walletHex, selectInputs, signUntil } from '../../cardano/lace-payment.js'
import { terms } from './terms.js'
import { check } from '../errors.js'
import { topupTransaction } from '../issuer-records.js'
import { testMerchant } from '../izipay.js'
import { digest } from './journal.js'
import { validatePolicy } from './issuer.js'
import { example } from '../sandbox-example.js'

const mismatch='The account changed. Check the original payment with the issuer before continuing.'

function sameTerms(a,b) {
  check(Object.keys(a).every(key=>a[key]===b[key]),'pricing_changed',
    'The issuer changed its fees. Review the original payment before continuing.')
}

function matches(receipt,{gross,target},card) {
  check(receipt.gross===gross && receipt.net>=target && receipt.net<=target+1 &&
    (!card || receipt.net===card.available),'topup_mismatch',mismatch)
}

function proofFor(s,policy,receipt) {
  if(!receipt) return null
  // A chain transfer alone is not an account credit. The operator must
  // independently match a provider record in the private issuer dashboard.
  check(receipt.polygonTx===s.polygonTx && receipt.rail===policy.rail && receipt.recipient===policy.recipient &&
    receipt.paidCents===s.terms.deposit && receipt.creditedCents===s.terms.credit &&
    typeof receipt.issuerReference==='string' && /^[a-zA-Z0-9_-]{6,128}$/.test(receipt.issuerReference),
    'credit_mismatch',mismatch)
  return digest(receipt.issuerReference)
}

// Only the public projection reaches the browser. Unsigned CBOR is necessary
// for CIP-30. Neither a signature nor a signed transaction enters the journal.
function publicView(s,mode) {
  const {phase,revision,terms,card,rows,payment,polygonTx,block}=s
  const live=mode==='live'
  const result={mode,network:live?'Mainnet':'Preprod',phase,revision,terms}
  if(payment) {
    result.payment={id:payment.id,fee:payment.fee,expires:payment.expires,block,
      amount:s.lovelace,to:s.destination,owner:s.owner,polygonTx}
    if(phase==='review') {
      result.payment.cbor=payment.cbor
      result.payment.ownerHex=walletHex(s.owner)
      result.payment.signUntil=signUntil(payment)
    }
    if(s.order) result.payment.recipient=s.order.request.recipient
  }
  if(card) result.card={tail:card.tail,available:card.available}
  if(rows) result.rows=rows.map(({kind,amount,status,merchant})=>({kind,amount,status,merchant}))
  if(live && rows && card) {
    const settled=rows.reduce((sum,r)=>r.status && r.status!=='SUCCESS'?sum:
      sum+(r.kind==='purchase'?-r.amount:r.amount),0)
    result.statementDifference=settled-card.available
  }
  return result
}

export function personalFlow({policy,api,chain,swap,ledger,receipt,clock=Date.now}) {
  const mode=policy.mode,live=mode==='live',network=live?'Mainnet':'Preprod'
  check(['live','sandbox'].includes(mode) && api.mode===mode,'wrong_issuer_environment')
  if(live) validatePolicy(policy)
  const store=(s,patch)=>ledger.save(s,patch)
  async function account(s,offset=0,beforeIssue=false) {
    const a=await api.account()
    const price=terms(a.pricing,policy)
    if(s.terms) sameTerms(s.terms,price)
    check(a.available!==null && a.available===(s.baseline??(live?0:a.available))+offset,
      'balance_mismatch',mismatch)
    if(live && beforeIssue) check(a.cards===0 && a.canIssue,'dedicated_account',mismatch)
    if(!live && beforeIssue) check(a.available>=price.credit,'test_balance',
      'The sandbox needs more test funds before this session can start.')
    return {price,available:a.available}
  }
  async function review(s,input) {
    check(s.phase==='start' || (s.phase==='review' && clock()>=signUntil(s.payment)),'wrong_step')
    check(input.networkId===(live?1:0),'wrong_network','Switch Lace to '+network+'.')
    const owner=walletOwner(input.owner,network)
    if(live) check(owner===policy.owner,'wrong_wallet','Connect the approved Cardano wallet.')
    const {price,available}=await account({},0,true)
    const reference='kado_'+randomUUID().replaceAll('-','')
    const params=await chain.parameters()
    // Test ADA only returns to the same owner. No test address, test token
    // or simulated amount is ever passed to a bridge or a live issuer.
    if(live) await swap.ready()
    const order=live?await swap.create(price.deposit,owner,policy.recipient):null
    const destination=live?order.address:owner
    const lovelace=live?order.lovelace:2_000_000
    if(live) check(order.mode==='execution' && order.units===price.deposit*10000 &&
      order.request.refundTo===owner && order.request.recipient===policy.recipient,'wrong_swap')
    const inputs=selectInputs(input.utxos,owner,network,lovelace)
    await chain.unspent(inputs)
    const now=clock()
    const payment=buildPayment({network,owner,recipient:destination,inputs,lovelace,params,now,
      expires:live?order.expires:now+600000,digest:order?.digest??digest(JSON.stringify({reference,price}))})
    if(live) check(lovelace+payment.fee<=policy.maxLovelace,'payment_limit',
      'The payment exceeds the approved ADA limit, including the network fee.')
    return store(s,{phase:'review',terms:price,reference,order,owner,lovelace,destination,payment,inputs,
      baseline:live?0:available-price.credit})
  }
  async function chainCheck(s) {
    const block=await chain.confirmed(s.payment)
    if(!block) {
      // The browser may have lost the signed response before calling Lace.
      // Keep checking the same hash. Expiry alone is never proof of failure.
      if(s.phase==='submitted' && !s.block && clock()>=s.payment.expires+300000)
        return store(s,{phase:'submission_review'})
      return s
    }
    if(!live) {
      await account(s,s.terms.credit,true)
      return store(s,{block,phase:'funded'})
    }
    const status=await swap.status(s.order,s.payment.id)
    if(status.state==='review') return store(s,{block,phase:'support'})
    if(status.state==='pending') return s.block===block?s:store(s,{block,phase:'submitted'})
    check(status.state==='sent' && (!s.polygonTx || s.polygonTx===status.hash),'wrong_swap')
    if(!await swap.delivered(status.hash,policy.recipient,s.order.units))
      return s.polygonTx?s:store(s,{block,polygonTx:status.hash})
    const evidence=proofFor({...s,polygonTx:status.hash},policy,await receipt())
    if(!evidence) return s.phase==='credit'?s:store(s,{block,phase:'credit',polygonTx:status.hash})
    await account(s,s.terms.credit,true)
    return store(s,{block,phase:'funded',polygonTx:status.hash,creditProof:evidence})
  }
  async function issuing(s) {
    let expected=s.issuedId
    if(live && !expected) {
      const evidence=await receipt()
      if(!evidence?.confirmedCardId) return s.phase==='issue_review'?s:store(s,{phase:'issue_review'})
      check(proofFor(s,policy,evidence)===s.creditProof,'credit_mismatch',mismatch)
      expected=evidence.confirmedCardId
    }
    const card=await api.findCard(s.reference)
    if(!card) return s
    check((!expected || card.card===expected) && card.available===0,'issue_review',mismatch)
    await account(s,s.terms.gross)
    return store(s,{phase:'issued',issuedId:card.card,card})
  }
  async function statement(s) {
    // A lost response has no safe retry window. Accept a private recovery
    // record only after an operator identifies the original order at the issuer.
    if(!s.load && !live && s.phase==='loading') {
      const proof=await receipt?.()
      if(proof?.topupId) {
        check(proof.order===s.reference+'_load' && proof.card===s.card.card &&
          typeof proof.topupId==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(proof.topupId),
          'topup_mismatch',mismatch)
        const original=await api.lookup(proof.topupId,s.card.card)
        check(original.id===proof.topupId,'topup_mismatch',mismatch)
        if(original.state!=='credited') return s
        matches(original,s.terms)
        s={...s,load:original}
      }
    }
    check(s.load,'unconfirmed_load','Check the original top-up with the issuer. Do not send another.')
    const credit=await api.lookup(s.load.id,s.card.card)
    if(['pending','paid_pending_credit'].includes(credit.state)) return s
    check(credit.state==='credited','topup_mismatch',mismatch)
    const transaction=topupTransaction(s.load,credit)
    matches(credit,s.terms)
    const card=await api.findCard(s.reference)
    check(card?.card===s.card.card && card.tail===s.card.tail,'wrong_card',mismatch)
    const rows=await api.history(card.card)
    const topups=rows.filter(r=>r.kind==='topup')
    const entry=topups[0]
    if(!entry) return s
    check(new Set(rows.map(r=>r.id)).size===rows.length && topups.length===1 &&
      (entry.status??'SUCCESS')==='SUCCESS' && entry.amount===credit.net &&
      entry.id===transaction,'statement_review',mismatch)
    if(s.phase==='loading') {
      await account(s)
      if(card.available===0 && rows.length===1) return s
      matches(credit,s.terms,card)
    }
    let phase='active',paid=s.paid
    if(!live) {
      if(s.phase==='purchasing' && rows.length===1) return s
      const spend=s.terms.purchase??example.purchase
      const purchased=['purchasing','spent'].includes(s.phase)
      const debit=rows.find(t=>t.kind==='purchase')
      check(purchased?rows.length===2 && debit?.amount===spend && debit.merchant===testMerchant &&
        (!s.paid || debit.id===s.paid.id) &&
        card.available===credit.net-spend && (!s.paid || s.paid.balance===card.available):
        rows.length===1 && card.available===credit.net,'statement_review',mismatch)
      if(purchased) {
        phase='spent'
        paid={id:debit.id,balance:card.available}
      }
    }
    return store(s,{phase,card,rows,paid,load:{...s.load,transaction}})
  }
  async function action(s,input) {
    switch(input.op) {
      case 'review': return review(s,input)
      case 'discard':
        check(s.phase==='review','wrong_step')
        return store(s,{phase:'start',terms:null,payment:null,order:null,inputs:null,owner:null,
          reference:null,baseline:null,destination:null,lovelace:null})
      case 'check':
        if(['submitted','submission_review','credit'].includes(s.phase)) return chainCheck(s)
        if(['issuing','issue_review'].includes(s.phase)) return issuing(s)
        if(['loading','active','purchasing','spent'].includes(s.phase)) return statement(s)
        break
      case 'issue': {
        check(s.phase==='funded' && (!live || s.creditProof),'wrong_step')
        if(live) {
          check(await chain.confirmed(s.payment)===s.block &&
            await swap.delivered(s.polygonTx,policy.recipient,s.order.units) &&
            proofFor(s,policy,await receipt())===s.creditProof,'credit_mismatch',mismatch)
        }
        await account(s,s.terms.credit,true)
        const intent=store(s,{phase:'issuing'})
        const issued=await api.issue(s.reference,s.terms.issue)
        return issuing(store(intent,{issuedId:issued.card}))
      }
      case 'load': {
        check(s.phase==='issued','wrong_step')
        await account(s,s.terms.gross)
        const card=await api.findCard(s.reference)
        check(card?.card===s.card.card && card.tail===s.card.tail && card.available===0,'wrong_card',mismatch)
        const intent=store(s,{phase:'loading'})
        const load=await api.topup(card.card,s.terms.gross,'balance',s.reference+'_load')
        return statement(store(intent,{load}))
      }
      case 'purchase': {
        check(!live && s.phase==='active','wrong_step')
        const intent=store(s,{phase:'purchasing'})
        const paid=await api.purchase(s.card.card,s.terms.purchase??example.purchase,s.reference+'_spend')
        return statement(store(intent,{paid}))
      }
    }
    check(false,'wrong_step','Refresh to see the current payment.')
  }
  return {
    async view() {
      const s=ledger.current()
      if(s.phase==='start') s.terms=(await account({},0,true)).price
      return publicView(s,mode)
    },
    async act(input) {
      const s=ledger.current()
      check(input?.revision===s.revision,'stale_view','Payment updated. Refresh to continue.')
      if(input.op==='sign') {
        check(s.phase==='review' && input.id===s.payment.id,'wrong_step')
        await Promise.all([chain.unspent(s.inputs),account(s,live?0:s.terms.credit,true)])
        const signed=attachWitness(s.payment,input.witness,clock())
        const state=store(s,{phase:'submitted'})
        return {...publicView(state,mode),signed}
      }
      const state=await action(s,input)
      return state.phase==='start'?this.view():publicView(state,mode)
    }
  }
}
