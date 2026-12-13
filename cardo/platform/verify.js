import { readdirSync,readFileSync } from 'node:fs'
import { join } from 'node:path'
import { run } from 'node:test'
import { build,root,runTool } from './dev/build.js'

const id=process.argv[2] ?? 'K51'
const full=id==='K51'

async function main() {
  if(!/^K\d{2}$/.test(id)||process.argv.length>3) throw Error('Use one exact task ID, for example K33.')
  const files=[]
  const expected=new Set()
  for(const dir of ['platform/test','cardano/treasury']) {
    for(const file of readdirSync(join(root,dir)).filter(f=>/\.test\.m?js$/.test(f))) {
      const path=join(root,dir,file)
      const tests=[...readFileSync(path,'utf8').matchAll(/^test\('((?:K\d{2} )+\| [^']+)'/gm)]
      if(!tests.length) throw Error('Missing task tags in '+path)
      const relevant=tests.filter(m=>full || m[1].split(' | ')[0].split(' ').includes(id))
      if(!relevant.length) continue
      files.push(path)
      for(const m of relevant) expected.add(m[1])
    }
  }
  if(!expected.size) throw Error('No executable local tests mapped to '+id+'. External evidence cannot be simulated.')
  if(full) for(const name of ['contract','lab']) build(name,true)
  // Company creation opens a budget even in targeted platform tests.
  build('treasury',full || files.some(f=>f.includes('treasury')))
  let failed=false, total=0
  const tests=run({files,concurrency:2,...(full?{}:{testNamePatterns:[new RegExp('^.*\\b'+id+'\\b.*\\|')]})})
  tests.on('test:pass',data=>{
    if(data.skip || data.todo) return
    total++
    console.log('PASS',data.name)
    expected.delete(data.name)
  })
  tests.on('test:fail',data=>{
    failed=true
    console.error('FAIL',data.name,String(data.details?.error?.message ?? 'Unexpected failure').replace(/[A-Za-z0-9_]{64,}/g,'[redacted]').slice(0,350))
  })
  for await(const _ of tests) { /* Drain test events before checking the exact task set. */ }
  if(!total || failed || expected.size) throw Error('Failed or missing tests. Remaining: '+[...expected].join(', '))
  console.log(id,total,'local tests passed. Provider and production checks remain separate.')
  if(full) {
    for(const group of [['test/*.test.js'],
      ['cardano/emulator.mjs','cardano/committed.test.mjs','cardano/wallet-api.test.mjs',
        'cardano/plan-status.test.mjs','cardano/product-sign.test.mjs'],
      ['cardano/lab/*.test.mjs'],['cardano/shared/*.test.mjs']]) {
      const output=runTool(process.execPath,['--test','--test-reporter=tap',...group])
      const passed=Number(output.match(/^# pass (\d+)$/m)?.[1])
      if(!passed || !/^# fail 0$/m.test(output) || !/^# skipped 0$/m.test(output)) throw Error('Incomplete '+group[0])
      console.log('Baseline',group[0],passed,'passed')
    }
  }
  if(full) process.stdout.write(runTool(process.execPath,['cardano/shared/race.mjs','emulator']))
  if(full || id==='K36') process.stdout.write(runTool(process.execPath,['platform/dev/yaci.js','emulator']))
}

main().catch(err=>{console.error(err.message);process.exitCode=1})
