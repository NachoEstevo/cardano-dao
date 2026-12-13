import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const root=fileURLToPath(new URL('../../',import.meta.url))
const local=process.platform==='win32' && process.env.LOCALAPPDATA &&
  join(process.env.LOCALAPPDATA,'Kado','tools','Aiken-1.1.24','aiken.exe')
const compiler=local && existsSync(local) ? local : 'aiken'

export function runTool(binary,args) {
  const result=spawnSync(binary,args,{cwd:root,windowsHide:true,encoding:'utf8',
    maxBuffer:10_000_000,timeout:300000,stdio:['ignore','pipe','pipe']})
  if(result.error || result.status!==0) {
    process.stderr.write((result.stderr??'').slice(-2000))
    throw Error('Failed '+args.slice(0,2).join(' ')+' ('+(result.error?.code ?? result.status)+')')
  }
  return result.stdout
}

export function build(name='treasury',test=false) {
  if(!/^aiken v1\.1\.24\b/.test(runTool(compiler,['--version'])))
    throw Error('Aiken 1.1.24 is required.')
  const path='cardano/'+name
  runTool(compiler,['build',path])
  if(test) {
    const report=JSON.parse(runTool(compiler,['check','-D',path]))
    const {total,passed,failed}=report.summary
    if(!passed || failed || total!==passed) throw Error('Missing or failed Aiken tests for '+path)
    console.log('Aiken',name,passed,'passed')
  }
}
