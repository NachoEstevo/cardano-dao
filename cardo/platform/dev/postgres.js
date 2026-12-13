import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import pg from 'pg'

const image = 'postgres:16.16-alpine@sha256:1d5b02d3a9941fbd52437db4107f8c52d6297dac553ca1e5c299ebb3756b4857'
function docker(args, env = process.env, input) {
  return execFileSync('docker', args, { env, input, windowsHide: true, encoding: 'utf8', timeout: 60000,
    stdio: [input?'pipe':'ignore', 'pipe', 'pipe'] }).trim()
}

const dataPath='/var/lib/postgresql/data'

// A dedicated local volume. Never accept a host path, existing database URL,
// volume driver options, a second server, or a volume from another project.
function savedVolume(profile) {
  if(!/^[a-z][a-z0-9-]{0,30}$/.test(profile)) throw Error('Invalid local profile')
  const volume='kado-cards-pg16-'+profile
  docker(['volume','create','--label','project=kado','--label','run='+volume,
    '--label','storage=cards-pg16',volume])
  const [v]=JSON.parse(docker(['volume','inspect',volume]))
  if(v.Name!==volume || v.Driver!=='local' || v.Scope!=='local' || Object.keys(v.Options??{}).length ||
    v.Labels?.project!=='kado' || v.Labels?.run!==volume || v.Labels?.storage!=='cards-pg16')
    throw Error('Unexpected local store')
  if(docker(['ps','-aq','--filter','volume='+volume])) throw Error('This local store is already in use')
  return volume
}

async function rotateOwner(id,password,deadline) {
  // The official image only sets POSTGRES_PASSWORD on first boot. Wait for
  // final TCP readiness before using the container's local postgres socket.
  while(true) {
    try {
      docker(['exec','--user','postgres',id,'pg_isready','-q','-h','127.0.0.1','-d','kado_lab'])
      break
    } catch(error) {
      if(Date.now()>=deadline) throw error
      await wait(200)
    }
  }
  docker(['exec','-i','--user','postgres',id,'psql','-Xq','-v','ON_ERROR_STOP=1','-d','kado_lab'],
    process.env,`ALTER ROLE postgres PASSWORD '${password}';\n`)
}

// Disposable unless explicitly saved. Credentials stay off the command line.
export async function postgres({profile}={}) {
  const password = randomBytes(32).toString('hex')
  const volume=profile===undefined?null:savedVolume(profile)
  const name = volume ?? 'kado-pg-' + randomBytes(6).toString('hex')
  const storage=volume?['--mount',`type=volume,src=${volume},dst=${dataPath}`]:['--tmpfs',dataPath]
  const id = docker(['run', '--rm', '--detach', '--name', name, '--label', 'project=kado',
    '--label', 'run=' + name, '--publish', '127.0.0.1::5432', ...storage,
    '--env', 'POSTGRES_PASSWORD', '--env', 'POSTGRES_DB=kado_lab', image],
    { ...process.env, POSTGRES_PASSWORD: password })
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error('PostgreSQL container not identified')
  let stopped = false
  function stop() {
    if (stopped) return
    const owned = docker(['inspect', '--format', '{{index .Config.Labels "run"}}', id])
    if (owned !== name) throw Error('Container ownership mismatch')
    docker(['stop', '--time', '4', id])
    stopped = true
    process.off('exit', stop)
  }
  process.on('exit', stop)
  try {
    const binding = docker(['port', id, '5432/tcp'])
    if (!/^127\.0\.0\.1:\d+$/.test(binding)) throw Error('Database must be loopback only')
    const config = { host: '127.0.0.1', port: Number(binding.split(':')[1]), database: 'kado_lab',
      user: 'postgres', password, ssl: false, connectionTimeoutMillis: 1800, application_name: name }
    const deadline = Date.now() + 45000
    if(volume) await rotateOwner(id,password,deadline)
    while (true) {
      const client = new pg.Client(config)
      try {
        await client.connect()
        await client.query('SELECT 1')
        break
      } catch (e) {
        if (Date.now() >= deadline) throw e
        await wait(150)
      } finally {
        await client.end().catch(() => {})
      }
    }
    return { config, stop, id }
  } catch (error) {
    stop()
    throw error
  }
}
