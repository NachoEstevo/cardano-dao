import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { test } from 'node:test'
import { root } from './build.js'

// Run sequentially. Each presenter owns port 4301. Only the clean-clone
// check reinstalls locked dependencies and starts a temporary database.
const recipes=process.env.CARDO_TEST_RECIPES==='1'
for (const mode of recipes?['preprod','present']:['preview','preprod']) {
  test(mode+' starts both pages and exits on stop with stdin still open', {timeout:recipes?300000:30000}, async t => {
    const trial=mode==='present'
    const args=recipes ? ['-f','cardo/justfile',mode] :
      ['platform/personal/run.js',...(mode==='preprod'?['--preprod']:[])]
    const child=spawn(recipes?'just':process.execPath,args,{
      cwd:recipes?join(root,'..'):root, windowsHide:true, stdio:['pipe','pipe','inherit']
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
      if(output.includes('Type stop')) resolve()
    }))
    await Promise.race([ready,exited.then(()=>assert.fail('Server exited before startup'))])
    const site=await fetch('http://127.0.0.1:4301/')
    assert.equal(site.status,200)
    assert.match(await site.text(),/data-open-app/)
    const url=trial?'http://localhost:4192':'http://localhost:4194'
    const health=await fetch(url+'/health')
    const app=await fetch(url+'/')
    assert.equal(app.status,200)
    if (trial) {
      assert.deepEqual(await health.json(),{mode:'trial',funds:'simulated',network:'emulator'})
      assert.match(await app.text(),/<title>Cardo<\/title>/)
      assert.equal((await fetch(url+'/routes.js')).status,200)
      assert.match(await (await fetch(url+'/preview/')).text(),/id="personal-estimate"/)
      assert.deepEqual(await (await fetch(url+'/preview/health')).json(),{
        mode:'preview',preprod:true,home:'http://127.0.0.1:4301/',wallet:false
      })
      assert.equal((await fetch(url+'/preview/session',{method:'POST'})).status,403)
    } else {
      assert.deepEqual(await health.json(),{mode:'preview',preprod:mode==='preprod',
        home:'http://127.0.0.1:4301/',wallet:mode==='preprod'})
      assert.match(await app.text(),/Personal card estimate · Cardo/)
      const write=await fetch(url+'/session',{
        method:'POST',headers:{'X-Kado-Client':'personal',Origin:url,'Content-Type':'application/json'},
        body:JSON.stringify({op:'issue',revision:0})
      })
      assert.equal(write.status,403)
    }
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
