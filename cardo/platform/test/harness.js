import { after } from 'node:test'
import { postgres } from '../dev/postgres.js'
import { database, migrate } from '../db.js'

let cluster, pool
export async function lab() {
  if (!cluster) {
    cluster = await postgres()
    pool = database(await migrate(cluster.config))
  }
  return pool
}
after(async () => {
  try { await pool?.close() } finally { cluster?.stop() }
})
