import { pathToFileURL } from 'node:url'
import { check } from '../errors.js'
import { sandboxHistory } from '../izipay.js'
import { topupReceipt, topupTransaction } from '../issuer-records.js'
import { reconcile } from '../issuer-rehearsal.js'

// Reconstructed from the December 12 rehearsal. All references are
// fictional. These observations never set the price of a new order.
export function records() {
  const card='card_test_example'
  const receipt={card_id:card,topup_id:'sample_load',transaction_id:'sample_credit',
    status:'credited',amount_usd:10.42,amount_on_card:10.01}
  return {
    issue:{card,tail:'4242',available:0},issueCents:1000,debitedCents:2042,
    load:{...receipt},lookup:{...receipt},
    purchase:899,paid:{id:'sample_debit',balance:102},after:{card,tail:'4242',available:102},
    history:{card_id:card,transactions:[
      {id:'sample_credit',currency:'USD',type:'topup',is_credit:true,status:'SUCCESS',amount:10.01},
      {id:'sample_debit',currency:'USD',type:'purchase',is_credit:false,status:'SUCCESS',merchant:'OpenAI',amount:-8.99}
    ]}
  }
}

export function exampleStatement(sample=records()) {
  const {issue,issueCents,purchase,paid,after}=sample
  check([sample.load.card_id,sample.lookup.card_id,after.card].every(card=>card===issue.card) &&
    issue.available===0,'wrong_card')
  const load=topupReceipt(sample.load)
  const credit=topupReceipt(sample.lookup)
  check(credit.state==='credited','unconfirmed_load')
  check(credit.gross+issueCents===sample.debitedCents,'statement_review')
  const entry=topupTransaction(load,credit)
  const history=sandboxHistory(sample.history,issue.card)
  const {historyMatched,grossCents,creditedCents,spentCents,remainingCents}=
    reconcile({route:'balance',issue,load,credit,entry,paid,purchase,history,after})
  return {source:'fixture',historyMatched,issueCents,grossCents,creditedCents,spentCents,remainingCents}
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  console.log('Reconstructed sandbox example in USD cents. No network requests.')
  console.table(exampleStatement())
}
