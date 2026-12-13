import { readFileSync } from 'node:fs'
import { planningDatabase } from '../db.js'
import { productionOrigin,server } from './server.js'
import { cardAccess } from './card-access.js'

const {PORT,CARDO_ORIGIN,CARDO_DB_PASSWORD}=process.env
if(process.env.NODE_ENV!=='production' || CARDO_ORIGIN!==productionOrigin ||
   !Number.isInteger(Number(PORT)) || Number(PORT)<1024 || Number(PORT)>65535 ||
   Object.keys(process.env).some(k=>/^(IZIPAY|LITHIC|KADO_LIVE|POSTGRES|PGPASSWORD|DATABASE_URL|WALLET|PRIVATE_KEY)/i.test(k)))
  throw Error('Check the deployment domain, port and credential scope.')
const revision=readFileSync(new URL('../../revision.txt',import.meta.url),'utf8')
const db=planningDatabase(CARDO_DB_PASSWORD)
const publicLimit=Number(process.env.CARDO_PUBLIC_CARD_LIMIT??0)
const cards=cardAccess({ownerHash:process.env.CARDO_OWNER_HASH,internal:process.env.CARDO_INTERNAL,publicLimit})
const app=server({db,origin:CARDO_ORIGIN,revision,cards})
app.listen(Number(PORT),'0.0.0.0',()=>console.log('Cardo · '+revision+' · Mainnet'))
function stop() {
  const timer=setTimeout(()=>app.closeAllConnections(),5000)
  app.close(async()=>{clearTimeout(timer);await db.close()})
}
process.once('SIGTERM',stop)
process.once('SIGINT',stop)
