import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { CML, utxoToCore, credentialToAddress } from '@lucid-evolution/lucid';
import { connect } from './network.js';
import { loadSession } from './session.js';
import { read, save } from './store.js';
import { reachedSlot } from './settlement.js';

const network = process.argv[2] ?? 'emulator';
const live = network === 'preprod';
const key = live && CML.PrivateKey.from_bech32(process.env.KADO_SHARED_DEMO);
const address = live && credentialToAddress('Preprod', { type: 'Key', hash: key.to_public().hash().to_hex() });
async function run() {
  const net = await connect(network);
  const existing = live && await read('rehearsal');
  const id = existing?.id ?? randomUUID();
  const s = await loadSession(network, id, { create: true, connection: net, periodMs: live ? 360000 : undefined });
  if (live && !existing) await save('rehearsal', { id });
  async function wait() {
    const until = Date.now() + 280000;
    while (s.snapshot().pendingHash) {
      if (Date.now() > until) throw Error('No confirmation. Resume the same exercise.');
      await delay(6500);
      await s.act({ action: 'confirm' });
    }
    await s.refresh();
  }
  await wait();
  async function step(action) {
    if (s.snapshot().events.some(e => e.action === action && (e.hash || action.startsWith('redirect:')))) return;
    let wallet;
    if (live && /^(create|withdraw|revoke|close|reclaim)/.test(action)) {
      const inputs = await net.provider.getUtxos(address);
      wallet = { addressHex: CML.Address.from_bech32(address).to_hex(), utxos: inputs.map(u => utxoToCore(u).to_cbor_hex()) };
    }
    console.log('Preparing', action);
    const q = await s.act({ action, wallet });
    if (q) {
      assert.ok(live && wallet);
      const tx = CML.Transaction.from_cbor_hex(q.cbor);
      const hash = CML.hash_transaction(tx.body());
      assert.equal(hash.to_hex(), q.hash);
      const set = CML.TransactionWitnessSet.new();
      const list = CML.VkeywitnessList.new();
      list.add(CML.make_vkey_witness(hash, key));
      set.set_vkeywitnesses(list);
      await s.act({ action: 'submit', hash: q.hash, witness: set.to_cbor_hex() });
    }
    await wait();
    const { events, free, locked, paid, returned } = s.snapshot();
    const last = events.at(-1);
    assert.equal(last.action, action);
    if (!action.startsWith('redirect:') && action !== 'advance') assert.ok(last.hash && last.block != null);
    console.log(action, last.hash ?? last.reason ?? '', last.block ?? '', { free, locked, paid, returned });
  }
  for (const action of ['create','withdraw','authorize:0','revoke:0','redirect:0-0','capture:0-0','authorize:1','close'])
    await step(action);
  if (network === 'yaci') await step('capture:1-0');
  else {
    if (live && s.snapshot().holds[1].status !== 'reclaimed') {
      const end = s.snapshot().holds[1].end;
      await delay(Math.max(0, end - Date.now()));
      while (!await reachedSlot(net.lucid, end)) {
        if (Date.now() - end > 300000) throw Error('The network has yet to reach expiry. Resume the exercise.');
        await delay(8000);
      }
    } else if (!live) await step('advance');
    await step('reclaim:1-0');
  }
  const result = s.snapshot();
  assert.equal(result.stage, 'closed');
  assert.equal(result.locked, 0);
  assert.equal(result.paid, network === 'yaci' ? 6000000 : 3000000);
  assert.equal(result.returned + result.paid, 8000000);
  console.log('OK', network, result.events.reduce((sum,e) => sum + (e.fee ?? 0), 0), 'lovelace in account fees');
}
run().catch(e => {
  console.error(String(e.stack).replace(/[a-zA-Z0-9_]{80,}/g, '[redacted]').slice(0, 1600));
  process.exitCode = 1;
});
