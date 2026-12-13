import { randomUUID } from 'node:crypto'
import { audit } from './db.js'
import { check } from './errors.js'
import { createSpace, person, invite, accept, enrollCompany } from './people.js'
import { request, decide, claim } from './requests.js'
import { simulatePurchase } from './transactions.js'
import { provisionTestFunds, simulateDispatch } from './simulator.js'
import { settle } from './settlement.js'
import { tariff, cardLoad } from './amounts.js'

// Every trial belongs to its own browser session family. The actors below can
// never switch into a passkey account or a different visitor's company.
export async function trial(db) {
  const family=randomUUID()
  const [lead,approver,staff,design,dev,guest]=await Promise.all(
    ['Maya Chen','Noah Reed','Alex Morgan','June Park','Leo Serra','Sam Rivers'].map(name=>person(db,name,family)))
  const space=await createSpace(db,lead.id,'company','Orbit Studio')
  const run=(actor,fn,workspace=space.id)=>db.transaction({actor:actor.id,workspace},fn)
  const issue={kind:'issue',fee:tariff.issue,product:'online',acceptFee:true,purpose:'Online expenses'}
  async function execute(actor,details,workspace=space.id) {
    // Complete balance-only seed data before another worker can observe a
    // queued order. Interactive actions always use the separate worker.
    async function finish(tx,{operation}) {
      const task=await claim(tx,operation)
      check(task?.request.route==='balance','trial_unavailable')
      const done=await settle(tx,operation,await simulateDispatch(tx,operation))
      check(done.state==='done','trial_unavailable')
      return done.card
    }
    if(workspace!==space.id)
      return run(actor,async tx=>finish(tx,await request(tx,details)),workspace)
    const pending=await run(actor,tx=>request(tx,details))
    return run(approver,async tx=>finish(tx,await decide(tx,{id:pending.id,decision:'approve'})))
  }
  for(const [user,role,cap] of [[approver,'approver','0'],[staff,'employee','100'],
    [design,'employee','300'],[dev,'employee','400']]) {
    const grant=await run(lead,tx=>invite(tx,{handle:user.handle,role,cap}))
    await accept(db,user.id,space.id,grant.id,true)
  }
  await run(lead,tx=>enrollCompany(tx,'submit'))
  await run(approver,tx=>enrollCompany(tx,'approve'))
  await run(lead,tx=>provisionTestFunds(tx,240000))
  async function populate(actor, amount, items, workspace=space.id) {
    const card=await execute(actor,issue,workspace)
    if (amount) await execute(actor,{kind:'load',amount,card,version:1,purpose:'Monthly tools',
      fee:amount-cardLoad(amount).net},workspace)
    for (const [merchant,value,action='purchase'] of items) {
      const result=await run(actor,tx=>simulatePurchase(tx,{card,amount:value,merchant,action}),workspace)
      check(result.state!=='declined','bad_trial_fixture')
    }
    return card
  }
  await populate(dev,12500,[['GitHub',1800],['Vercel',2000],['Cursor',4000],['Linear',3600]])
  await populate(design,11500,[['Figma',1700],['Dropbox',1999],['Adobe',5999,'hold']])
  await populate(lead,6000,[['OpenAI',2000],['Notion',3200]])
  const card=await populate(staff,0,[])
  await run(staff,tx=>request(tx,{kind:'load',card,amount:6000,fee:160,version:1,purpose:'Design software'}))
  await run(lead,tx=>audit(tx,'trial.open',space.id))
  await run(lead,tx=>provisionTestFunds(tx),lead.personal)
  await run(staff,tx=>provisionTestFunds(tx,12000),staff.personal)
  await populate(staff,9000,[['Spotify',1099]],staff.personal)
  const outside=await createSpace(db,staff.id,'company','North Labs')
  await run(staff,tx=>provisionTestFunds(tx),outside.id)
  return {actor:lead.id,workspace:space.id,reviewer:approver.id,employee:staff.id,guest:guest.id}
}
