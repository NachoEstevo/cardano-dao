// Exercise the exact deployment images with throwaway credentials, without
// a published socket, a Railway login or a connection to a provider.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'

const here=dirname(fileURLToPath(import.meta.url))
const run='cardo-check-'+randomBytes(6).toString('hex')
const labels=['--label','project=cardo','--label','run='+run]
const env={...process.env,POSTGRES_PASSWORD:randomBytes(32).toString('hex'),
  CARDO_DB_PASSWORD:randomBytes(32).toString('hex')}
const docker=(...args)=>execFileSync('docker',args,{env,encoding:'utf8',stdio:['ignore','pipe','inherit']}).trim()
const images=[]
let network,id
const stage=realpathSync(mkdtempSync(join(tmpdir(),run+'-')))
function build(service) {
  const dir=execFileSync(process.execPath,[join(here,'package.mjs'),service],{
    encoding:'utf8',env:{...process.env,TEMP:stage,TMP:stage,TMPDIR:stage}}).trim()
  assert.equal(dirname(realpathSync(dir)),stage)
  const tag=run+':'+service
  docker('build','-t',tag,...labels,dir)
  images.push(tag)
  return tag
}
const exec=(...args)=>docker('exec',id,...args)
const sql=(name,q)=>exec('psql','-U','postgres','-d',name,'-At','-v','ON_ERROR_STOP=1','-c',q)

function restoreDrill() {
  // Same cluster for this drill. A replacement cluster must also have the
  // restricted login role and database permissions before accepting traffic.
  const snapshot="SELECT (SELECT count(*) FROM passkeys),count(*),sum(amount),md5(string_agg(id::text,',' ORDER BY id)) FROM expenses"
  const before=sql('cardo',snapshot)
  assert.match(before,/^[1-9]\d*\|[1-9]\d*\|/)
  exec('pg_dump','-U','postgres','-Fc','--exclude-table-data=public.sessions',
    '--exclude-table-data=public.challenges','-f','/tmp/cardo.dump','cardo')
  exec('createdb','-U','postgres','-T','template0','recovered')
  exec('pg_restore','-U','postgres','--single-transaction','-d','recovered','/tmp/cardo.dump')
  assert.equal(sql('recovered',snapshot),before)
  assert.equal(sql('recovered',`SELECT NOT EXISTS(SELECT FROM sessions)
    AND NOT EXISTS(SELECT FROM challenges)
    AND has_table_privilege('kado_app','expenses','INSERT')
    AND NOT has_table_privilege('kado_app','entries','INSERT')
    AND (SELECT relrowsecurity FROM pg_class WHERE oid='expenses'::regclass)`),'t')
  console.log('Recovery verified. Data, role grants and isolation survived. Sessions and challenges excluded.')
}

function runTests(image,options,files) {
  const paths=files.map(f=>'platform/mainnet/'+f+'.test.js')
  const mounts=paths.flatMap(f=>['--mount','type=bind,source='+join(here,'..',f)+',target=/opt/cardo/'+f+',readonly'])
  execFileSync('docker',['run','--rm',...labels,...options,...mounts,image,'node','--test',...paths],{env,stdio:'inherit'})
}

try {
  const db=build('db'),web=build('web'),issuer=build('issuer')
  runTests(issuer,['--network','none','--user','1000:1000','--read-only','--tmpfs','/tmp:mode=1777'],
    ['issuer','rail','purchase','private','customers'])
  const subnet=process.env.CARDO_QA_SUBNET
  network=docker('network','create','--internal',...labels,...(subnet?['--subnet',subnet]:[]),run)
  const database=['--network',run,'-e','CARDO_DB_PASSWORD']
  id=docker('run','--rm',...labels,...database,'-d','--tmpfs','/var/lib/postgresql/data','--network-alias','cardo-db.railway.internal',
    '-e','POSTGRES_PASSWORD',db)
  assert.match(id,/^[a-f0-9]{64}$/)
  for(let tries=0;;tries++) {
    try { exec('pg_isready','-q','-h','127.0.0.1','-d','cardo','-U','kado_app'); break }
    catch(error) { if(tries>=40) throw error }
    await wait(500)
  }
  runTests(web,[...database,'-e','CARDO_DISPOSABLE=1'],['integration','http','receive','details'])
  restoreDrill()
} finally {
  const clean=(...args)=>{try{docker(...args)}catch{console.error('Check remaining resources for',run);process.exitCode=1}}
  if(id)clean('stop','--timeout','5',id)
  if(network)clean('network','rm',network)
  for(const tag of images)clean('image','rm',tag)
  if(dirname(stage)===realpathSync(tmpdir()) && realpathSync(stage)===stage)rmSync(stage,{recursive:true})
}
