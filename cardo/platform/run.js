import { fork } from 'node:child_process'
import { once } from 'node:events'
import { parseArgs } from 'node:util'
import { postgres } from './dev/postgres.js'
import { database, migrate } from './db.js'
import { server } from './http.js'
import { build } from './dev/build.js'

const port=Number(process.env.KADO_CARDS_PORT || 4192)
const {values:{saved,yaci,landing}}=parseArgs({options:{
  saved:{type:'boolean'}, yaci:{type:'boolean'}, landing:{type:'boolean'}
}})
if(saved && yaci) throw Error('Saved profiles cannot be used with a disposable devnet')
const network=yaci?'yaci':'emulator'
if (!Number.isInteger(port) || port<1024 || port>65535) throw Error('Invalid port')
if (landing && port===4301) throw Error('Port 4301 is reserved for the landing')
if (process.env.NODE_ENV==='production' ||
    Object.keys(process.env).some(n=>/^(?:IZIPAY|LITHIC|KADO_LIVE|NEAR_API|KOIOS|BLOCKFROST)_/i.test(n)))
  throw Error('Use a clean shell. The local trial cannot accept provider credentials or live mode.')

let app,cluster,worker,db,site,closing=false
async function close(code=0) {
  if (closing) return
  closing=true
  process.stdin.pause()
  // An open parent pipe can keep Node alive on Windows after shutdown.
  process.stdin.unref?.()
  process.exitCode=code
  try {
    if (app?.listening) {
      const stopped=once(app,'close')
      app.close()
      // A browser can preconnect and leave a partial request behind. Node
      // stops its header timeout sweep when close() stops accepting traffic.
      const drain=setTimeout(()=>app.closeAllConnections(),1800)
      try { await stopped } finally { clearTimeout(drain) }
    }
    if (worker?.connected) {
      const stopped=once(worker,'exit')
      worker.send({stop:true})
      await stopped
    }
    await db?.close()
  } finally {
    try { await site?.close() } finally { cluster?.stop() }
  }
}
process.on('SIGINT',()=>close())
process.on('SIGTERM',()=>close())
process.stdin.on('data',msg=>{ if(String(msg).trim()==='stop') close() })

try {
  build()
  if(yaci) {
    const {connectYaci}=await import('../cardano/yaci/network.js')
    await connectYaci()
  }
  cluster=await postgres(saved?{profile:process.env.KADO_CARDS_PROFILE??'local'}:{})
  if (closing) { cluster.stop(); process.exit(0) }
  const config=await migrate(cluster.config)
  if (closing) { cluster.stop(); process.exit(0) }
  db=database(config)
  worker=fork(new URL('./worker-entry.js',import.meta.url),[],{
    env:{ SYSTEMROOT:process.env.SYSTEMROOT, NODE_ENV:'test',
      ...(yaci?{INDEXER_URL:process.env.INDEXER_URL,YACI_ADMIN_URL:process.env.YACI_ADMIN_URL}:{}) },
    windowsHide:true
  })
  worker.on('exit',()=>{if (!closing) close(1)})
  const ready=Promise.race([once(worker,'message'),once(worker,'exit')])
  worker.send({start:config,network})
  const [status]=await ready
  if (closing || !status?.ready) throw Error('Worker unavailable')
  app=server(db,{network,onWork:()=>worker.send({work:true})})
  app.listen(port,'127.0.0.1')
  await once(app,'listening')
  if(landing) {
    const {present}=await import('../landing/a-sala-oscura/present.js')
    if(!closing) site=await present(port)
    if(closing) await site?.close()
    else console.log('Landing · http://127.0.0.1:4301/ · Choose Open Cardo')
  }
  console.log(`Cardo · http://localhost:${port} · Local trial · Simulated funds`)
  if(yaci) console.log('Cardano funding on Yaci. Monthly company budgets use the emulator.')
  console.log(saved?'Saved locally. Type stop or press Ctrl+C to quit and keep this profile.':
    'Type stop or press Ctrl+C to quit and discard the private database.')
} catch (error) {
  console.error(landing && app?.listening ? 'Cannot open the landing. Check landing dependencies and port 4301.' :
    error.code==='EADDRINUSE' ? 'Port in use. Choose another KADO_CARDS_PORT.' :
    'Cannot start Cardo. Check Aiken 1.1.24, local dependencies and Docker Desktop.')
  await close(1)
}
