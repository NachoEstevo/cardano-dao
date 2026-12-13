import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CML, Emulator, Lucid, credentialToAddress, generateEmulatorAccountFromPrivateKey as account, getAddressDetails
} from '@lucid-evolution/lucid';
import { listingFor, publish } from '../lab/payments.js';
import { authorize, capture, close, open, protocolFor, readAccount, readPending, reclaim, revoke, withdraw } from './protocol.js';

const network = 'Custom';
const ada = 1_000_000n;
const rejected = /failed script execution Spend\[\d+\]/i;

test('el saldo común financia permisos independientes y se puede recuperar después de cerrar', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-06T12:00:00Z') });
  const credential = wallet => getAddressDetails(wallet.address).paymentCredential;
  const [owner, editor, music] = Array.from({ length: 3 }, () => {
    const wallet = account({ lovelace: 100n * ada });
    return { ...wallet, address: credentialToAddress(network, credential(wallet), credential(wallet)) };
  });
  const chain = new Emulator([owner, editor, music]);
  const lucid = await Lucid(chain, network);
  const select = async wallet => lucid.selectWallet.fromAddress(wallet.address, await lucid.utxosAt(wallet.address));

  async function submit(tx, wallet) {
    const unsigned = await tx.complete();
    assert.equal(unsigned.toTransaction().witness_set().vkeywitnesses()?.len() ?? 0, 0);
    const witness = await unsigned.partialSign.withPrivateKey(wallet.privateKey);
    const signed = await unsigned.assemble([witness]).complete();
    const hash = signed.toHash();
    const signatures = signed.toTransaction().witness_set().vkeywitnesses();
    assert.equal(signatures.len(), 1);
    assert.equal(signatures.get(0).vkey().hash().to_hex(), credential(wallet).hash);
    assert.ok(signatures.get(0).vkey().verify(CML.TransactionHash.from_hex(hash).to_raw_bytes(), signatures.get(0).ed25519_signature()));
    assert.equal(await signed.submit(), hash);
    chain.awaitBlock();
    return hash;
  }

  async function offerFor(wallet) {
    await select(wallet);
    const [seed] = await lucid.wallet().getUtxos();
    const merchant = { address: wallet.address };
    const offer = listingFor(seed, merchant, network);
    await submit(publish(lucid, seed, merchant, offer), wallet);
    return { merchant, policy: offer.policy, offer: await lucid.utxoByUnit(offer.unit) };
  }

  async function paid(address, hash, amount) {
    assert.ok((await lucid.utxosAt(address)).some(utxo => utxo.txHash === hash && utxo.assets.lovelace === amount));
  }

  const editorOffer = await offerFor(editor);
  const musicOffer = await offerFor(music);
  const start = chain.now();
  const windows = Array.from({ length: 3 }, (_, i) => ({ start: start + i * 300_000, end: start + (i + 1) * 300_000 }));
  const permits = [editorOffer, musicOffer].map(offer => ({ ...offer, windows }));

  await select(owner);
  const [seed] = await lucid.wallet().getUtxos();
  const protocol = protocolFor(seed, owner, network);
  const current = () => lucid.utxoByUnit(protocol.unit);
  const pendingFrom = async hash => {
    const [pending, ...extra] = (await lucid.utxosAt(protocol.pendingAddress)).filter(utxo => utxo.txHash === hash);
    assert.ok(pending && !extra.length);
    return pending;
  };
  const opened = await submit(open(lucid, protocol, { seed, owner, permits, balance: 8n * ada }), owner);
  await paid(owner.address, opened, 5n * ada);
  const initial = readAccount(await current());
  assert.equal(initial.floor, 3_500_000n);
  assert.equal(initial.balance, 8n * ada);
  assert.deepEqual(initial.permits.map(({ recipient, amount, next, revoked }) => [recipient, amount, next, revoked]), [
    [editor.address, 3n * ada, 0, false], [music.address, 3n * ada, 0, false]
  ]);
  assert.deepEqual(await lucid.utxosAt(protocol.pendingAddress), []);

  await select(owner);
  const withdrawn = await submit(withdraw(lucid, protocol, { account: await current(), recipient: owner.address, amount: 2n * ada }), owner);
  await paid(owner.address, withdrawn, 2n * ada);
  const funded = await current();
  assert.deepEqual(readAccount(funded), { ...initial, balance: 6n * ada });

  await select(editor);
  const firstRange = { validFrom: windows[0].start, validTo: windows[0].end };
  const authorized = await submit(authorize(lucid, protocol, {
    account: funded, permitIndex: 0, periodIndex: 0, offer: editorOffer.offer, ...firstRange
  }), editor);
  const editorPending = await pendingFrom(authorized);
  assert.deepEqual(readPending(editorPending), {
    owner: credential(owner).hash, merchant: credential(editor).hash, recipient: editor.address,
    source: { txHash: funded.txHash, outputIndex: funded.outputIndex }, amount: 3n * ada,
    permitIndex: 0, periodIndex: 0, ...windows[0]
  });
  assert.deepEqual(readAccount(await current()), {
    ...initial, balance: 3n * ada, permits: [{ ...initial.permits[0], next: 1 }, initial.permits[1]]
  });

  await select(owner);
  await submit(revoke(lucid, protocol, { account: await current(), permitIndex: 0 }), owner);
  const revoked = await current();
  assert.deepEqual(readAccount(revoked), {
    ...initial, balance: 3n * ada, permits: [{ ...initial.permits[0], next: 1, revoked: true }, initial.permits[1]]
  });

  await select(editor);
  await assert.rejects(capture(lucid, protocol, { pending: editorPending, recipient: owner.address, ...firstRange }).complete(), rejected);
  assert.deepEqual(await pendingFrom(authorized), editorPending);
  const captured = await submit(capture(lucid, protocol, { pending: editorPending, ...firstRange }), editor);
  await paid(editor.address, captured, 3n * ada);
  assert.deepEqual(await current(), revoked);

  chain.awaitSlot((windows[1].start - chain.now()) / 1000);
  const secondRange = { validFrom: windows[1].start, validTo: windows[1].end };
  await assert.rejects(authorize(lucid, protocol, {
    account: revoked, permitIndex: 0, periodIndex: 1, offer: editorOffer.offer, ...secondRange
  }).complete(), rejected);

  await select(music);
  const otherAuthorization = await submit(authorize(lucid, protocol, {
    account: revoked, permitIndex: 1, periodIndex: 1, offer: musicOffer.offer, ...secondRange
  }), music);
  const musicPending = await pendingFrom(otherAuthorization);
  assert.equal(readAccount(await current()).balance, 0n);
  assert.deepEqual(readAccount(await current()).permits.map(permit => permit.next), [1, 2]);

  await select(owner);
  const closed = await submit(close(lucid, protocol, { account: await current(), recipient: owner.address }), owner);
  await paid(owner.address, closed, initial.floor);
  assert.deepEqual(await lucid.utxosAt(protocol.accountAddress), []);

  await select(owner);
  await assert.rejects(reclaim(lucid, protocol, { pending: musicPending, recipient: owner.address, validFrom: windows[1].end - 1000 }).complete(), rejected);
  chain.awaitSlot((windows[1].end - chain.now()) / 1000);
  const recovered = await submit(reclaim(lucid, protocol, { pending: musicPending, recipient: owner.address, validFrom: windows[1].end }), owner);
  await paid(owner.address, recovered, 3n * ada);
  assert.deepEqual(await lucid.utxosAt(protocol.pendingAddress), []);
});
