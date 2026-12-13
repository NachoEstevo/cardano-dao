import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { check } from '../errors.js'

export const digest=text=>createHash('sha256').update(text).digest('hex')

// One owner, one dedicated run. Persist a compare-and-swap snapshot before
// any irreversible call. A new API key can replace a rotated key, but the
// account, network and funding policy must remain the same across restarts.
export function journal(file,scope) {
  const db=new DatabaseSync(file)
  const binding=digest(JSON.stringify(scope))
  db.exec('PRAGMA busy_timeout=4500; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS personal_order (id INTEGER PRIMARY KEY CHECK(id=1), binding TEXT, revision INTEGER, body TEXT)')
  db.prepare("INSERT OR IGNORE INTO personal_order VALUES (1,?,0,'{}')").run(binding)
  const read=db.prepare('SELECT * FROM personal_order WHERE id=1')
  const write=db.prepare('UPDATE personal_order SET revision=revision+1,body=? WHERE id=1 AND binding=? AND revision=?')
  if(read.get().binding!==binding) {
    db.close()
    throw Error('Account or environment changed. Preserve the existing journal for review.')
  }
  function current() {
    const row=read.get()
    check(row?.binding===binding,'journal_mismatch')
    return {phase:'start',...JSON.parse(row.body),revision:row.revision}
  }
  function save(previous,patch) {
    const {revision,...data}=previous
    const body={...data,...patch}
    check(write.run(JSON.stringify(body),binding,revision).changes===1,'stale_view',
      'This payment has changed. Refresh to see its status.')
    return {...body,revision:revision+1}
  }
  return {current,save,close:()=>db.close()}
}
