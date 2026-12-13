import { randomBytes, createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { check, found } from './errors.js'

export const hash = value => createHash('sha256').update(value).digest('hex')
export const token = () => randomBytes(32).toString('base64url')

export async function migrate(config, password=randomBytes(32).toString('hex')) {
  if (typeof password!=='string' || !/^[0-9a-f]{64}$/.test(password)) throw Error('Invalid app credential')
  if (config.host !== '127.0.0.1' || config.database !== 'kado_lab') throw Error('Expected isolated local database')
  const owner = new pg.Client(config)
  await owner.connect()
  try {
    await owner.query('BEGIN')
    await owner.query('SELECT pg_advisory_xact_lock(21408760)')
    await owner.query('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY, digest text NOT NULL)')
    for (const name of ['001_cards.sql','002_budgets.sql']) {
      const sql = await readFile(new URL('./sql/' + name, import.meta.url), 'utf8')
      const before = (await owner.query('SELECT digest FROM migrations WHERE name=$1', [name])).rows[0]
      if (!before) {
        await owner.query(sql)
        await owner.query('INSERT INTO migrations VALUES ($1,$2)', [name, hash(sql)])
      } else if (before.digest !== hash(sql)) throw Error('Migration checksum changed')
    }
    // The role name is fixed and the password is strictly 32 hex-encoded bytes.
    await owner.query(`ALTER ROLE kado_app LOGIN PASSWORD '${password}'`)
    await owner.query('COMMIT')
    return { ...config, user: 'kado_app', password }
  } catch (e) {
    await owner.query('ROLLBACK')
    throw e
  } finally {
    await owner.end()
  }
}

export function database(config, max = 8) {
  check(config.user === 'kado_app' && config.database === 'kado_lab' && config.host === '127.0.0.1', 'wrong_database')
  return connect(config,max)
}

export function planningDatabase(password) {
  check(typeof password==='string' && /^[a-f0-9]{64}$/.test(password),'wrong_database')
  return connect({host:'cardo-db.railway.internal',port:5432,database:'cardo',user:'kado_app',
    password,connectionTimeoutMillis:4500,application_name:'cardo-web'},8)
}

function connect(config, max) {
  const pool = new pg.Pool({ ...config, max, idleTimeoutMillis: 10000 })
  pool.on('error', () => console.error('Cardo database connection lost'))
  async function transaction(scope, fn) {
    const c = await pool.connect()
    try {
      await c.query(scope.read ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN')
      await c.query(`SET LOCAL statement_timeout = '6s'; SET LOCAL lock_timeout = '4s';
        SET LOCAL idle_in_transaction_session_timeout = '8s'`)
      await c.query("SELECT set_config('kado.scope',$1,true), set_config('kado.actor',$2,true)",
        [scope.workspace ?? '', scope.actor ?? ''])
      const run = async (sql, args = []) => (await c.query(sql, args)).rows
      const one = async (sql, args) => (await run(sql, args))[0]
      const tx = { ...scope, run, one }
      if (scope.workspace) {
        // One financial writer per workspace. Read under READ COMMITTED
        // after obtaining the lock so a waiting writer sees the latest commit.
        tx.space = found(await one('SELECT * FROM workspaces WHERE id=$1' +
          (scope.read ? '' : ' FOR UPDATE'), [scope.workspace]))
        if (scope.actor) tx.member = found(await one(
          "SELECT * FROM members WHERE workspace=$1 AND person=$2 AND status='active'",
          [scope.workspace, scope.actor]))
      }
      const value = await fn(tx)
      await c.query('COMMIT')
      return value
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      c.release()
    }
  }
  return { transaction, close: () => pool.end() }
}

export async function audit(tx, action, object, note = '') {
  await tx.run('INSERT INTO audit (workspace,actor,action,object_id,note) VALUES ($1,$2,$3,$4,$5)',
    [tx.workspace,tx.actor ?? null,action,object,note])
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]))
  return value
}

export const fingerprint = value => hash(JSON.stringify(canonical(value)))

// Replays always recheck current membership. Never cache a data-bearing
// response here. Command results contain references and dispositions only.
export async function command(db, who, key, action, body, execute) {
  check(typeof key === 'string' && /^[A-Za-z0-9_-]{12,96}$/.test(key), 'idempotency_required', 'Missing operation key.', 400)
  const digest = fingerprint([action, body])
  return db.transaction({ actor: who.actor, workspace: who.workspace }, async tx => {
    const binding = [tx.workspace, tx.actor, key]
    const old = await tx.one('SELECT * FROM commands WHERE workspace=$1 AND actor=$2 AND command_key=$3', binding)
    if (old) {
      check(old.digest === digest, 'key_reused', 'This action was already used for a different request.')
      return { ...old.result, replay: true }
    }
    const result = await execute(tx)
    await audit(tx, action, result.id)
    await tx.run('INSERT INTO commands(workspace,actor,command_key,digest,result) VALUES ($1,$2,$3,$4,$5)',
      [...binding,digest,result])
    return result
  })
}
