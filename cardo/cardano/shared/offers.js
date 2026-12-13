import { setTimeout as delay } from 'node:timers/promises';
import { listingFor, publish } from '../lab/payments.js';
import { waitFor } from '../yaci/network.js';
import { read, save } from './store.js';
import { expired } from './settlement.js';

export async function prepareOffers(net, network, provision = false) {
  const live = network === 'preprod';
  const { lucid, merchants } = net;
  const offers = [];
  for (const [i, merchant] of merchants.entries()) {
    const name = 'offer-' + i;
    let record = live && await read(name);
    if (record && provision && !await net.confirmed(record.hash)) {
      const outcome = await expired(record, net.now());
      if (outcome === 'conflict') throw Error('Another operation spent the offer input. Review its origin.');
      if (outcome === 'expired') record = null;
      else if (net.now() < record.expiresAt && await net.submit(record.cbor) !== record.hash)
        throw Error('Unexpected offer hash');
    }
    if (!record) {
      if (live && !provision) throw Error('Prepare test offers before starting the server.');
      lucid.selectWallet.fromPrivateKey(merchant.privateKey);
      const seed = merchant.utxos.find(u => u.assets.lovelace >= 15_000_000n);
      if (!seed) throw Error('The test merchant needs test funds and collateral.');
      const config = listingFor(seed, merchant, lucid.config().network);
      const expiresAt = net.now() + 240_000;
      const tx = await publish(lucid, seed, merchant, config)
        .pay.ToAddress(merchant.address, { lovelace: 5_000_000n })
        .validTo(expiresAt).complete({ setCollateral: 5_000_000n });
      const signed = await tx.sign.withWallet().complete();
      record = { seed: { txHash: seed.txHash, outputIndex: seed.outputIndex }, hash: tx.toHash(), cbor: signed.toCBOR(), expiresAt };
      if (live) await save(name, record);
      if (await net.submit(record.cbor) !== record.hash) throw Error('Unexpected offer hash');
    }
    const config = listingFor(record.seed, merchant, lucid.config().network);
    const { block } = await waitFor('Offer confirmation', async () => {
      const result = await net.confirmed(record.hash);
      if (live && !result) await delay(4000);
      return result;
    });
    const offer = (await net.provider.getUtxos(config.listing)).find(u =>
      u.txHash === record.hash && u.assets[config.unit] === 1n);
    if (!offer) throw Error('No matching active offer for this merchant.');
    offers.push({ offer, policy: config.policy, block });
  }
  await net.refresh();
  return offers;
}
