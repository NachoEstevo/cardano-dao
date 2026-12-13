import {readFileSync,mkdirSync,chownSync} from 'node:fs'
import {privateServer} from './private-http.js'
import {privateStore} from './private-store.js'
import {createIssuer} from './issuer.js'
import {purchase} from './purchase.js'
import {mainnetRail} from './rail.js'
import {customerOrders} from './customers.js'

const {RAILWAY_PUBLIC_DOMAIN,RAILWAY_VOLUME_MOUNT_PATH,NODE_ENV,CARDO_INTERNAL:token,CARDO_OWNER_HASH:owner,
  CARDO_JOURNAL_KEY,IZIPAY_COMPANY:company,IZIPAY_API_KEY:key,IZIPAY_SECRET:secret}=process.env
if(NODE_ENV!=='production'||RAILWAY_PUBLIC_DOMAIN||RAILWAY_VOLUME_MOUNT_PATH!=='/data')
  throw Error('Private service requires persistent storage and no public domain.')
process.umask(0o077)
const dir='/data/orders'
mkdirSync(dir,{recursive:true})
if(process.getuid()===0){
  chownSync(dir,1000,1000)
  process.setgroups([])
  process.setgid(1000)
  process.setuid(1000)
}
const revision=readFileSync(new URL('../../revision.txt',import.meta.url),'utf8')
const store=privateStore(dir+'/operator.sqlite',{owner,company,network:'Mainnet'},CARDO_JOURNAL_KEY)
store.current()
const create=journal=>createIssuer({key,secret,company,onReceipt:receipt=>{
  const s=journal.current()
  if(s.phase!=='support'||!s.operation||s.receipt)throw Error('Unexpected receipt')
  journal.save(s,{receipt})
}})
const issuer=create(store)
// An actual, signed, non-mutating account check before accepting requests.
try{await issuer.account()}catch(error){
  console.error('Issuer account check failed',error.code??'unavailable')
  process.exit(1)
}
const execute=purchase({store,issuer,rail:mainnetRail})
const customers=customerOrders({dir,limit:Number(process.env.CARDO_PUBLIC_CARD_LIMIT??0),owner,company,
  key:CARDO_JOURNAL_KEY,create,rail:mainnetRail,pricing:issuer.account})
const app=privateServer({token,owner,execute,revision,customer:customers.execute,accepting:customers.accepting})
app.listen(8081,'::',()=>console.log('Private issuing ready',revision))
function stop(){app.close(()=>{customers.close();store.close()})}
process.once('SIGTERM',stop)
process.once('SIGINT',stop)
