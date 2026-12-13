import { database } from './db.js'
import { processQueue } from './worker.js'
import { releaseTestFunds } from '../cardano/treasury/release.js'

if (!process.send) throw Error('Start through npm run cards')
let db, active, timer, treasury, stopping=false
let queued=false
function drain() {
  if (stopping || !db) return
  if (active) { queued=true; return }
  active=(async()=>{
    do {
      queued=false
      if (await processQueue(db,treasury)===64) queued=true
    } while (queued && !stopping)
  })().catch(()=>console.error('Queue unavailable. Reconciliation required.')).finally(()=>{active=null})
}

async function close() {
  if (stopping) return
  stopping=true
  clearInterval(timer)
  await active
  await db?.close()
  if (process.connected) process.disconnect()
}

process.on('message',msg=>{
  if (msg.start && !db) {
    if(!['emulator','yaci'].includes(msg.network)) throw Error('Invalid test network')
    treasury=(request,target)=>releaseTestFunds(request,target,msg.network)
    db=database(msg.start)
    timer=setInterval(drain,30000)
    drain()
    process.send({ready:true})
  } else if (msg.work) drain()
  else if (msg.stop) close()
})
process.on('disconnect',close)
process.on('SIGTERM',close)
process.on('SIGINT',close)
