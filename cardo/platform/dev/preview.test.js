import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { test } from 'node:test'
import { root } from './build.js'

// The two launchers own the same two ports. Keep this smoke test separate
// from the unit suite so it can also run in a clean CI checkout.
for (const mode of ['preview', 'preprod']) {
  test(mode+' starts both pages and exits on stop with stdin still open', {timeout:30000}, async t => {
    const child=spawn(process.execPath,['platform/personal/run.js',...(mode==='preprod'?['--preprod']:[])],{
      cwd:root, windowsHide:true, stdio:['pipe','pipe','inherit']
    })
    const exited=once(child,'exit')
    t.after(async()=>{
      if(child.exitCode===null && child.signalCode===null) {
        child.kill('SIGKILL')
        await exited
      }
    })
    let output=''
    const ready=new Promise(resolve=>child.stdout.on('data',chunk=>{
      output+=chunk
      if(output.includes('Type stop to quit')) resolve()
    }))
    await Promise.race([ready,exited.then(()=>assert.fail('Server exited before startup'))])
    const site=await fetch('http://127.0.0.1:4301/')
    assert.equal(site.status,200)
    assert.match(await site.text(),/data-open-app/)
    const url='http://localhost:4194'
    const health=await fetch(url+'/health')
    assert.deepEqual(await health.json(),{mode:'preview',preprod:mode==='preprod'})
    const personal=await fetch(url+'/')
    assert.match(await personal.text(),/Personal card estimate · Cardo/)
    const write=await fetch(url+'/session',{
      method:'POST',headers:{'X-Kado-Client':'personal',Origin:url,'Content-Type':'application/json'},
      body:JSON.stringify({op:'issue',revision:0})
    })
    assert.equal(write.status,403)
    child.stdin.write('stop\n')
    assert.deepEqual(await exited,[0,null])
  })
}

test('Card UI labels and historical tools use the current product name',()=>{
  for(const dir of ['web','platform/web','platform/personal/web','landing/a-sala-oscura','landing/a-sala-oscura/public','landing/a-sala-oscura/src']) {
    for(const file of readdirSync(join(root,dir)).filter(name=>/\.(html|js|css)$/.test(name))) {
      // Keep compatibility headers, storage names, SDK exports and deployed identifiers.
      const source=readFileSync(join(root,dir,file),'utf8').replace(/X-Kado-(Client|Actor)/g,'')
      assert.doesNotMatch(source,/\b(?:Kado|KADO)\b|\/(?:card\.png|switzer\.woff2|panchang\.woff2)/,dir+'/'+file)
    }
  }
})
