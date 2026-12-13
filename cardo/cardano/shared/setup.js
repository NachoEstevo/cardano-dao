import { address } from '../reserve.js';
import { Koios } from '@lucid-evolution/lucid';
import { url } from '../preprod-index.js';
import { save, read } from './store.js';

const actors = [process.env.KADO_LAB_MERCHANT_KEY, process.env.KADO_SHARED_SECOND_KEY, process.env.KADO_SHARED_DEMO].map(address);
if (new Set(actors).size !== 3) throw Error('Test keys must be distinct.');
if (process.argv[2] === 'addresses') {
  const previous = await read('addresses');
  if (previous && actors.some((a, i) => a !== previous[i])) throw Error('These addresses do not match the test setup.');
  await save('addresses', actors);
  const koios = new Koios(url, process.env.KOIOS_PREPROD_API_KEY);
  for (const addr of actors) {
    const coins = await koios.getUtxos(addr);
    console.log(addr, coins.map(c => Number(c.assets.lovelace) / 1e6), 'tADA');
  }
} else if (process.argv[2] === 'setup') {
  const { connect } = await import('./network.js');
  const { prepareOffers } = await import('./offers.js');
  console.log((await prepareOffers(await connect('preprod'), 'preprod', true)).map(r => r.offer.txHash));
}
