import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Constr, Emulator, Lucid, generateEmulatorAccountFromPrivateKey as account, validatorToAddress
} from '@lucid-evolution/lucid';
import {
  action, closeOffer, cycle, funds, inline, key, listingFor, none, price, publish, twoCycles
} from './payments.js';

const some = value => new Constr(0, [value]);
const rejected = /failed script execution Spend\[\d+\]/i;

async function setup(t) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-06T12:00:00Z') });
  const merchant = account({ lovelace: 100_000_000n });
  const owner = account({ lovelace: 100_000_000n });
  const chain = new Emulator([merchant, owner]);
  const lucid = await Lucid(chain, 'Custom');
  const select = wallet => lucid.selectWallet.fromPrivateKey(wallet.privateKey);
  const submit = async tx => {
    const signed = await (await tx.complete()).sign.withWallet().complete();
    const hash = await signed.submit();
    chain.awaitBlock();
    return hash;
  };
  select(merchant);
  const [seed] = await lucid.wallet().getUtxos();
  const config = listingFor(seed, merchant, 'Custom');
  await submit(publish(lucid, seed, merchant, config)
    .pay.ToAddress(merchant.address, { lovelace: 10_000_000n }));
  const offerRef = () => lucid.utxoByUnit(config.unit);
  const vault = validatorToAddress('Custom', cycle);
  const start = chain.now();
  const period = 300_000;
  select(owner);
  const plan = twoCycles(lucid, vault, owner, merchant, config.policy, start, period);
  await submit(plan.pay.ToAddress(owner.address, { lovelace: 10_000_000n }));
  const [first, second] = (await lucid.utxosAt(vault)).sort((a, b) => a.outputIndex - b.outputIndex);
  select(merchant);
  const collect = (input, ref, recipient = merchant) => lucid.newTx()
    .collectFrom([input], action(0)).readFrom([ref]).attach.SpendingValidator(cycle)
    .addSignerKey(key(merchant)).validFrom(chain.now() - 1000).validTo(chain.now() + 60_000)
    .pay.ToAddress(recipient.address, funds);
  return { chain, lucid, select, submit, config, offerRef, vault, owner, merchant, first, second, collect, start, period };
}

test('cancelar el ciclo futuro deja cobrable solo la reserva vigente', async t => {
  const { chain, lucid, select, submit, offerRef, vault, owner, merchant, first, second, collect, start, period } = await setup(t);
  select(owner);
  const reclaim = input => lucid.newTx().collectFrom([input], action(1))
    .attach.SpendingValidator(cycle).addSignerKey(key(owner))
    .validTo(start + period).pay.ToAddress(owner.address, funds);
  await assert.rejects(reclaim(first).complete(), rejected);
  const cancel = await submit(reclaim(second));
  assert.ok(chain.now() < start + period);
  assert.ok((await lucid.utxosAt(owner.address)).some(u => u.txHash === cancel && u.assets.lovelace === price));
  assert.deepEqual(await lucid.utxosAt(vault), [first]);
  select(merchant);
  const paid = await submit(collect(first, await offerRef()));
  assert.ok((await lucid.utxosAt(merchant.address)).some(u => u.txHash === paid && u.assets.lovelace === price));
  assert.deepEqual(await lucid.utxosAt(vault), []);
});

test('una firma para dos ciclos, cobro directo y devolución si cambia la tarifa', async t => {
  const { chain, lucid, select, submit, config, offerRef, vault, owner, merchant, first, second, collect, start, period } = await setup(t);
  const { offer, listing, publication } = config;
  const raised = price + 1n;
  const update = (ref, index, datum) => lucid.newTx().collectFrom([ref], action(index, 0n))
    .attach.SpendingValidator(offer).addSignerKey(key(merchant))
    .pay.ToContract(listing, datum, publication);
  const until = chain.now() + 60_000;
  await submit(update(await offerRef(), 0, inline([price, some(raised), some(BigInt(until + 60_000))]))
    .validTo(until));
  const proposed = await offerRef();
  const apply = () => update(proposed, 1, inline([raised, none, none])).validFrom(chain.now() - 1000);
  await assert.rejects(apply().complete(), rejected);
  await assert.rejects(collect(first, proposed, owner).complete(), rejected);
  await assert.rejects(collect(second, proposed).complete(), rejected);
  const paid = await submit(collect(first, proposed));
  assert.ok((await lucid.utxosAt(merchant.address)).some(u => u.txHash === paid && u.assets.lovelace === price));
  chain.awaitSlot(300);
  // Same renewal can still be built at the old price. Do not submit it.
  await collect(second, proposed).complete();
  await submit(apply());
  assert.deepEqual(await lucid.utxosAt(vault), [second]);
  assert.equal((await offerRef()).datum, inline([raised, none, none]).value);
  assert.ok(chain.now() > start + period && chain.now() + 60_000 < start + 2 * period);
  await assert.rejects(collect(second, await offerRef()).complete(), rejected);
  await submit(closeOffer(lucid, await offerRef(), merchant, config));
  assert.deepEqual(await lucid.utxosAt(listing), []);
  select(owner);
  const refund = () => lucid.newTx().collectFrom([second], action(1))
    .attach.SpendingValidator(cycle).addSignerKey(key(owner))
    .validFrom(chain.now() - 1000).pay.ToAddress(owner.address, funds);
  await assert.rejects(refund().complete(), rejected);
  chain.awaitSlot(300);
  const returned = await submit(refund());
  assert.ok((await lucid.utxosAt(owner.address)).some(u => u.txHash === returned && u.assets.lovelace === price));
  assert.deepEqual(await lucid.utxosAt(vault), []);
});
