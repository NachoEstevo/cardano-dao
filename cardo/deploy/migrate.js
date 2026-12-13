import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { migrate } from '../platform/db.js'

// The HTTP service never mounts the owner secret. Keep the runtime password
// stable across repeated Compose starts so an existing connection pool survives.
try {
  const path='/run/cardo/app'
  try {
    writeFileSync(path,randomBytes(32).toString('hex'),{flag:'wx',mode:0o444})
  } catch (error) {
    if (error.code!=='EEXIST') throw error
  }
  const password=readFileSync('/run/secrets/postgres','utf8').trim()
  if (!/^[a-f0-9]{64}$/.test(password)) throw Error('Invalid owner credential')
  await migrate({host:'127.0.0.1',port:5432,database:'kado_lab',user:'postgres',
    password,connectionTimeoutMillis:5000},readFileSync(path,'utf8'))
  console.log('Cardo trial schema verified.')
} catch {
  console.error('Cannot prepare the trial database. Check credentials, volume ownership and SQL checksums.')
  process.exitCode=1
}
