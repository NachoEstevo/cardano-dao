import {readdirSync} from 'node:fs'
import {join} from 'node:path'
import {check,allowed} from '../errors.js'
import {privateStore} from './private-store.js'
import {purchase,validateEmail} from './purchase.js'

// Single persistent volume, single issuer process. A slot is reserved for
// the lifetime of a customer, even when an invoice expires without payment.
// Only an authenticated, consented issue can allocate a new file.
export function customerOrders({dir,limit,owner,company,key,create,rail,pricing}){
  if(!Number.isInteger(limit)||limit<0||limit>5)throw Error('Invalid public card limit')
  const existing=new Set(readdirSync(dir).filter(f=>/^customer-[a-f0-9]{64}\.sqlite$/.test(f)))
  const accounts=new Map()
  const accepting=()=>existing.size<limit
  function open(subject,file){
    const store=privateStore(join(dir,file),{owner,company,network:'Mainnet',subject},key)
    try{
      store.current()
      const processOrder=purchase({store,issuer:create(store),rail})
      accounts.set(subject,{processOrder,store})
      existing.add(file)
      return processOrder
    }catch(error){store.close();throw error}
  }
  async function execute(subject,action,body){
    allowed(limit>0 && typeof subject==='string' && /^[a-f0-9]{64}$/.test(subject) && subject!==owner)
    const issue=action==='issue'
    if(issue||action==='load')allowed(['polygon','direct'].includes(body.route))
    if(issue)allowed(body.termsAccepted===true)
    const file='customer-'+subject+'.sqlite'
    if(!existing.has(file)){
      if(action==='view'){
        const live=await pricing()
        return {revision:0,phase:'start',pricing:{...live,available:0,canIssue:live.canIssue&&accepting()}}
      }
      allowed(issue && body.revision===0)
      validateEmail(body.email)
      check(accepting(),'issue_limit','All card slots are in use.',409)
    }
    // No await between capacity check and reservation. Each checkout owns
    // its receipt callback, busy state and compare-and-swap revision.
    const processOrder=accounts.get(subject)?.processOrder??open(subject,file)
    const result=await processOrder(action,body)
    if(result.pricing)result.pricing={...result.pricing,available:0}
    return result
  }
  return {execute,accepting,close(){for(const {store} of accounts.values())store.close();accounts.clear()}}
}
