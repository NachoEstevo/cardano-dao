import { claim } from './requests.js'
import { simulateDispatch, simulatedConversion } from './simulator.js'
import { settle, recover } from './settlement.js'
import { review } from './safety.js'

export async function processOne(db, workspace, id, treasury) {
  const run = fn => db.transaction({workspace},fn)
  const task = await run(tx=>claim(tx,id))
  if (!task) return null
  try {
    const { op,request } = task
    if (request && request.route!=='balance') {
      if (!await simulatedConversion(db,workspace,op,request,treasury)) return { id,state:'review' }
    }
    const receipt = await run(tx=>simulateDispatch(tx,id))
    // Rehearse a lost response after the processor committed its movement.
    // Only the observer is allowed to read the existing receipt from here.
    if (request?.terms.scenario==='lost-reply')
      return await run(tx=>review(tx,op,'confirmation_missing'))
    return await run(tx=>settle(tx,id,receipt))
  } catch {
    // A crash or a timeout cannot trigger a new send.
    return run(async tx => {
      const current = await tx.one('SELECT * FROM operations WHERE id=$1',[id])
      return current.state==='sent' ? review(tx,current,'confirmation_missing') : {id,state:current.state}
    })
  }
}

export async function processQueue(db, treasury) {
  const tasks = await db.transaction({},async tx=>{
    await tx.run('SELECT purge_expired_offers()')
    return tx.run('SELECT * FROM pending_work()')
  })
  for (const item of tasks) {
    if (item.observer) await db.transaction({workspace:item.workspace},tx=>recover(tx,item.id))
    else await processOne(db,item.workspace,item.id,treasury)
  }
  return tasks.length
}
