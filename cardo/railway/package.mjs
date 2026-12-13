// Build isolated upload directories from a positive list. Never deploy a checkout.
import { mkdtemp, mkdir, copyFile, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { screenFiles } from '../platform/mainnet/screens.js'
const service = process.argv[2]
if (!['db','web','issuer'].includes(service)) throw Error('Choose db, issuer or web')
const dir = await mkdtemp(join(tmpdir(),'cardo-'+service+'-'))
const hash = createHash('sha256')
async function add(source, dest=source) {
  const path = new URL('../'+source,import.meta.url)
  await mkdir(dirname(join(dir,dest)),{recursive:true})
  await copyFile(path,join(dir,dest))
  hash.update(dest+'\0').update(createHash('sha256').update(await readFile(join(dir,dest))).digest())
}
await add('railway/'+service+'/Dockerfile','Dockerfile')
if (service==='db') {
  await add('platform/sql/001_cards.sql','001_cards.sql')
  await add('railway/db/initialize.sql','initialize.sql')
} else if(service==='issuer') {
  await add('railway/web/railway.json','railway.json')
  for(const file of [
    'package.json','cardano/package-lock.json','cardano/package.json','cardano/lace-payment.js',
    'platform/amounts.js','platform/errors.js','platform/near.js','platform/http-shared.js',
    'platform/personal/networks.js','platform/personal/journal.js','platform/issuer-http.js','platform/issuer-records.js',
    'platform/mainnet/issuer.js','platform/mainnet/rail.js','platform/mainnet/purchase.js','platform/mainnet/customers.js',
    'platform/mainnet/rates.js',
    'platform/mainnet/private-start.js','platform/mainnet/private-store.js','platform/mainnet/private-http.js'
  ])await add(file)
  await writeFile(join(dir,'revision.txt'),hash.digest('hex'))
} else {
  await add('railway/web/railway.json','railway.json')
  for (const name of ['cardano','platform']) {
    for (const file of ['package-lock.json','package.json']) await add(name+'/'+file)
  }
  for (const file of [
    'package.json','cardano/lace-payment.js','web/icons.js',
    'platform/amounts.js','platform/near.js','platform/personal/networks.js','platform/errors.js',
    'platform/auth.js','platform/db.js','platform/people.js','platform/http-shared.js',
    'platform/web/ui.js','platform/web/wallet.js','platform/web/style.css',
    'platform/mainnet/server.js','platform/mainnet/start.js','platform/mainnet/plans.js',
    'platform/mainnet/card-access.js','platform/mainnet/web/checkout.js','platform/mainnet/web/checkout.css',
    'platform/mainnet/web/index.html','platform/mainnet/web/app.js','platform/mainnet/web/account.js',
    'platform/mainnet/web/style.css','platform/mainnet/web/receive.js','platform/mainnet/web/team.css',
    'platform/mainnet/web/details.js','platform/mainnet/web/home-tour.js','platform/mainnet/screens.js',
    'platform/mainnet/web/explore.js','platform/mainnet/rates.js'
  ]) await add(file)
  const landing='landing/a-sala-oscura/'
  await add('platform/mainnet/web/home.html')
  await add(landing+'src/styles.css')
  await add(landing+'src/tour.js')
  for(const file of screenFiles)await add(landing+'public/'+file)
  for (const file of ['ascent.js','cardo-card.js','cardo.css','home.css',
    'media/valle.webp','media/valle-portrait.webp','media/valle-tablet.webp',
    'brand/cardo-symbol.svg','brand/butterfly-fill.svg','brand/PHOSPHOR-LICENSE.txt',
    'brand/favicon.svg','brand/favicon.ico','brand/apple-touch-icon.png',
    'fonts/chivo-latin.woff2','fonts/newsreader-display.woff2','fonts/OFL-Chivo.txt','fonts/OFL-Newsreader.txt'
  ]) await add(landing+'public/'+file)
  await writeFile(join(dir,'revision.txt'),hash.digest('hex'))
}
console.log(dir)
