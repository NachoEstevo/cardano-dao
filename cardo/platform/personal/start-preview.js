import { once } from 'node:events'
import { present } from '../../landing/a-sala-oscura/present.js'
import { personalServer } from './http.js'
import { estimate } from './preview.js'

const port = 4194
const flow = estimate()
if (process.argv[2] === '--preprod') {
  const {inspectPreprod} = await import('./preprod.js')
  const {preprod} = await import('./networks.js')
  flow.inspect = inspectPreprod(preprod(process.env.KOIOS_API_KEY))
}
const app = personalServer(flow,'preview')
let site
async function close() {
  process.stdin.pause()
  // An open parent pipe can keep Node alive on Windows after shutdown.
  process.stdin.unref?.()
  await site?.close()
  app.close()
  app.closeAllConnections()
}
try {
  app.listen(port, '127.0.0.1')
  await once(app, 'listening')
  site = await present(port, true)
  console.log('Cardo · http://127.0.0.1:4301/ · Choose Preview costs')
  console.log('Personal preview · http://localhost:4194/ · Type stop to quit.')
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
  process.stdin.on('data', msg => { if(String(msg).trim()==='stop') close() })
} catch(error) {
  await close()
  console.error('Cardo could not start. Check ports 4194 and 4301 and the landing dependencies.', error.code)
  process.exitCode = 1
}
