import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'
};
const files = new Map([
  ['/reserve-receipts.js','../cardano/contract/receipts.js'],
  ['/plan', '../web/plan.html'], ['/plan.js','../web/plan.js'], ['/plan.css','../web/plan.css'],
  ['/checkout.js','../web/checkout.js'], ['/catalog.js','./catalog.js'],
  ['/symbol.svg','../landing/a-sala-oscura/public/brand/cardo-symbol.svg'],
  ['/lab-art.webp','../landing/a-sala-oscura/public/media/valle.webp'],
  ['/wallet.js', '../web/wallet.js'],
  ['/', '../web/index.html'], ['/styles.css', '../web/styles.css'], ['/app.js', '../web/app.js'],
  ['/icons.js', '../web/icons.js'], ['/manrope.woff2', '../web/manrope.woff2'],
  ['/studio.js', './studio.js'], ['/permissions.js', './permissions.js']
]);
const product = process.argv.includes('--product');
const lab = process.argv.includes('--lab');
const yaci = process.argv.includes('--yaci');
const lace = process.argv.includes('--lace');
const sharedLive = process.argv.includes('--shared-preprod');
const shared = process.argv.includes('--shared');
const unified = process.argv.includes('--account') && !sharedLive && !yaci && !lace;
const port = Number(process.env.PORT || (unified ? 4191 : sharedLive ? 4188 : shared ? 4187 : lace ? 4186 : yaci ? 4185 : lab ? 4184 : product ? 4182 : process.argv.includes('--wallet') ? 4180 : 4178));
if (product) files.set('/', '../web/plan.html');
if (lab) {
  files.set('/', '../web/lab.html');
  files.set('/lab', '../web/lab.html');
  files.set('/lab.js', '../web/lab.js');
  files.set('/lab.css', '../web/lab.css');
  files.set('/checkout', '../web/checkout.html');
  files.set('/checkout.css', '../web/checkout.css');
  files.set('/merchant-checkout.js', '../web/merchant-checkout.js');
  files.set('/kado-sdk.js', '../web/kado-sdk.js');
  files.set('/lace', '../web/lace-start.html');
  files.set('/proof.json', '../cardano/lab/proof.json');
  types['.json'] = 'application/json; charset=utf-8';
}
if (lace) {
  files.set('/', '../web/lace.html');
  files.set('/lace', '../web/lace.html');
  files.set('/lace.js', '../web/lace.js');
  files.set('/lace.css', '../web/lace.css');
}
if (shared || sharedLive || yaci) {
  for (const file of ['shared.js', 'shared.css', 'shared-wallet.js']) files.set('/' + file, '../web/' + file);
  files.set('/shared', '../web/shared.html');
  if (!yaci) files.set('/', '../web/shared.html');
}
if (shared) {
  files.set('/tarjeta', '../web/card-demo.html');
  for (const file of ['card-demo.js', 'card-demo.css']) files.set('/' + file, '../web/' + file);
}
files.set('/dashboard','../web/index.html');
if (unified) {
  files.set('/', '../web/account.html');
  files.set('/account', '../web/account.html');
  for (const file of ['account.css', 'account.js'])
    files.set('/' + file, '../web/' + file);
}
types['.webp']='image/webp';
const wallet = process.argv.includes('--wallet') ? (await import('../cardano/wallet-server.js')).walletHandler(port) : null;
const payments = lab ? (await import('../cardano/lab/http.js')).labHandler(port, yaci) : null;
const preprod = lace ? (await import('../cardano/lab/lace-http.js')).laceHandler(port) : null;
const sharedApi = (shared || sharedLive || yaci) && (await import('../cardano/shared/http.js'))
  .sharedHandler(port, sharedLive ? 'preprod' : yaci ? 'yaci' : 'emulator');
const cardApi = shared && (await import('./card-demo.js')).cardDemoHandler(port);
const accountApi = unified && (await import('../cardano/shared/http.js')).sharedHandler(
  port, 'emulator', (await import('./unified.js')).loadUnified, '/api/account');
createServer(async (req, res) => {
  if (accountApi && req.url === '/api/account') return accountApi(req, res);
  if (sharedApi && req.url.startsWith('/api/shared')) return sharedApi(req, res);
  if (cardApi && req.url === '/api/card-demo') return cardApi(req, res);
  if (req.url === '/favicon.ico') return res.writeHead(204).end();
  if (payments && req.url.startsWith('/api/lab/')) return payments(req,res);
  if (preprod && req.url.startsWith('/api/lace/')) return preprod(req,res);
  if (wallet && req.url.startsWith('/api/wallet/')) return wallet(req,res);
  const file = files.get(req.url.split('?')[0]);
  if (!file || !['GET', 'HEAD'].includes(req.method)) return res.writeHead(404).end();
  try {
    const data = await readFile(new URL(file, import.meta.url));
    res.writeHead(200, {
      'Content-Type': types[extname(file)], 'Cache-Control': 'no-cache',
      'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; connect-src 'self'",
      'X-Content-Type-Options': 'nosniff'
    }).end(data);
  } catch {
    res.writeHead(500).end();
  }
}).listen(port, '127.0.0.1', () => console.log('Cardo · http://127.0.0.1:' + port));
