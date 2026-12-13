import { Koios } from '@lucid-evolution/lucid';
import { createWalletApi } from './wallet-api.js';
import { query, walletStatus, url } from './preprod-index.js';
import { planStatus } from './plan-status.js';
import { collectionCandidate, planActivity } from './plan-activity.js';
import { verifyOnPreprod } from './verify-signatures.js';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { sandbox } from '../src/lithic.js';
import { createFirstPayment } from '../src/first-payment.js';
import { checkoutStore } from '../src/checkout-store.js';

// Public roles for the Preprod demo only. No signing material on the web server.
export function walletHandler(port) {
  const koiosToken=process.env.KOIOS_PREPROD_API_KEY?.trim();
  const read=(path,body)=>query(path,body,koiosToken);
  const options={
    provider:new Koios(url,koiosToken),
    operator:'addr_test1vqcpgqurwcl5ah4r4mt0nn5sdx4936gn0x5r4uneacu3c4sq7fs2u',
    attestor:'addr_test1vzkfepc687awnsjdu8pzv4zqww7exqy4t9zy3dr832zkswcq2cs37'
  };
  const dir=join(process.env.LOCALAPPDATA || homedir(),'Kado','preprod');
  const key=process.env.LITHIC_SANDBOX_API_KEY;
  const store=checkoutStore(join(dir,'plans'),key ? createFirstPayment(sandbox(key),join(dir,'purchases')) : null);
  const api=createWalletApi({...options,onPlanSigned:store.bind});
  async function handle(path,body){
    if(path==='/api/wallet/mode')return {mode:store.mode};
    if(path==='/api/wallet/checkout')return store.checkout(body);
    if(path==='/api/wallet/resume')return store.resume(body);
    if(path==='/api/wallet/status')return walletStatus(body,read);
    if(path==='/api/wallet/plan-status'){
      const status=await planStatus(body,{...options,read});
      const activity=await planActivity(status,body,{operator:options.operator,read,
        candidate:(funding,index)=>collectionCandidate(dir,funding,index)}).catch(()=>status);
      if(activity.state==='CONFIRMED' && activity.cycles.every(c=>c.outcome==='COLLECTED')){
        const hashes=[body.funding,...activity.cycles.map(c=>c.transaction)];
        // Keep the observed spend even when the separate CBOR index lags.
        activity.proof=await verifyOnPreprod(hashes,read).catch(()=>null);
      }
      return activity;
    }
    if(path==='/api/wallet/prepare' && body.action==='plan'){
      store.paid(body);
      if(store.current(body.purchaseId))throw new Error('This purchase already has a signed reserve.');
    }
    return api(path,body);
  }
  const host='127.0.0.1:'+port;
  return async (req,res)=>{
    const reply=(status,data)=>res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(data));
    if(req.method!=='POST' || req.headers.host!==host || req.headers.origin!=='http://'+host ||
        req.headers['content-type']!=='application/json')return reply(403,{error:'Open the local app to continue.'});
    try{
      let size=0;
      const chunks=[];
      for await(const chunk of req){
        size+=chunk.length;
        if(size>131072)return reply(413,{error:'The request is too large.'});
        chunks.push(chunk);
      }
      const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      reply(200,await handle(req.url,body));
    }catch(e){
      const message=String(e.message);
      const safe=message.length<150 && !/[{}<>]/.test(message) && !(koiosToken && message.includes(koiosToken));
      reply(400,{error:safe ? message : 'Check the network, balance, and reserve details.'});
    }
  };
}
