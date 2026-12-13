import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises'
import { usd } from '../amounts.js'
import { sandboxClient } from '../izipay.js'
import { check } from '../errors.js'
import { journal } from './journal.js'
import { personalFlow } from './flow.js'
import { personalServer } from './http.js'
import { preprod } from './networks.js'

const mode=process.argv[2]?.slice(2)??'preview'
const port=4194
const home=join(homedir(),'.kado','personal')
const read=async file=>JSON.parse(await readFile(join(home,mode,file),'utf8'))
let db,app,shortcut,launch
async function start() {
  check(process.argv.length===3 && process.argv[2]==='--sandbox','invalid_mode','Use --sandbox.')
  const env=process.env
  const api=sandboxClient({key:env.IZIPAY_SANDBOX_KEY,secret:env.IZIPAY_SANDBOX_SECRET})
  delete env.IZIPAY_SANDBOX_KEY
  delete env.IZIPAY_SANDBOX_SECRET
  const policy={mode}
  if(env.CARDO_TARGET_USD) policy.target=usd(env.CARDO_TARGET_USD,500)
  if(env.CARDO_PURCHASE_USD) policy.purchase=usd(env.CARDO_PURCHASE_USD)
  const dir=join(home,mode)
  const account=await api.accountName()
  await mkdir(dir,{recursive:true,mode:0o700})
  db=journal(join(dir,'session.sqlite'),{policy,account})
  const flow=personalFlow({policy,api,ledger:db,chain:preprod(env.KOIOS_API_KEY),
    receipt:async()=>read('recovery.json').catch(error=>{if(error.code==='ENOENT')return null;throw error})})
  const token=randomBytes(32).toString('hex')
  app=personalServer(flow,mode,token)
  app.listen(port,'127.0.0.1')
  await once(app,'listening')
  const url='http://localhost:'+port+'/'
  {
    // Short-lived, local launch capability. Never use a query parameter,
    // command-line argument, console log, server access log or git file.
    shortcut=join(home,mode,'open.html')
    launch='<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">'+
      '<title>Cardo</title><script>location.replace("'+url+'#'+token+'")</script>'
    await writeFile(shortcut,launch,{mode:0o600})
  }
  console.log('Cardo personal',mode,'· Open in your browser',shortcut)
}
async function close() {
  if(app?.listening) {
    await new Promise(resolve=>app.close(resolve))
  }
  db?.close()
  if(shortcut && (await readFile(shortcut,'utf8').catch(()=>null))===launch) await unlink(shortcut)
}
try {
  await start()
  process.once('SIGINT',close)
  process.once('SIGTERM',close)
} catch(error) {
  await close()
  console.error('Cardo could not start. Check the local mode, credentials, permissions and port.',
    ['EADDRINUSE','ENOENT','invalid_mode','sandbox_required','live_policy','live_key','wrong_account','issuer_uncertain']
      .includes(error.code)?error.code:'')
  process.exitCode=1
}
