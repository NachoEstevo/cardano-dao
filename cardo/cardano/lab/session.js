import {
  Constr, Data, Emulator, Lucid, generateEmulatorAccountFromPrivateKey as account, validatorToAddress
} from '@lucid-evolution/lucid';
import { action, closeOffer, cycle, funds, inline, key, listingFor, none, price, publish, twoCycles } from './payments.js';
import { connectYaci, json, waitFor } from '../yaci/network.js';

const period = 300_000;
const validity = 60_000;
const priceChangeDelay = 60_000;
const raisedPrice = price + 1n;
const collateral = { lovelace: 10_000_000n };
const some = value => new Constr(0, [value]);

export async function createSession(yaci = false) {
  const net = yaci ? await connectYaci() : null;
  const wallet = () => net ? net.topup() : account({ lovelace: 100_000_000n });
  const merchant = await wallet();
  const owner = await wallet();
  const chain = net ? null : new Emulator([merchant, owner]);
  const lucid = net ? net.lucid : await Lucid(chain, 'Custom');
  let tipTime;
  const nowMs = () => net ? tipTime : chain.now();
  async function refresh() {
    if (net) tipTime = lucid.slotToUnixTime((await json(net.indexer, '/blocks/latest')).slot);
  }
  const blocks = new Map();
  const select = wallet => lucid.selectWallet.fromPrivateKey(wallet.privateKey);
  const vault = validatorToAddress('Custom', cycle);
  select(merchant);
  const [seed] = await lucid.wallet().getUtxos();
  const listing = listingFor(seed, merchant, 'Custom');

  const cycles = [{ index: 1 }, { index: 2 }];
  const events = [];
  let offerRef;
  let submitted;
  let pending = Promise.resolve();

  const offerDatum = () => offerRef ? Data.from(offerRef.datum).fields : [price, none, none];

  function status(reservation) {
    if (!reservation.input) return 'available';
    if (reservation.spent) return reservation.spent;
    const now = nowMs();
    if (now < reservation.start) return 'future';
    if (now >= reservation.end) return 'expired';
    return offerDatum()[0] === price ? 'available' : 'locked';
  }

  function snapshot() {
    const stage = !cycles[0].input ? 'ready'
      : cycles.every(reservation => reservation.spent) ? 'finished' : 'funded';
    const statuses = cycles.map(status);
    const offerPrice = offerDatum()[0];
    const actions = [];

    if (stage === 'ready') actions.push('fund');
    if (stage === 'funded') {
      const current = statuses.includes('available');
      const future = statuses.includes('future');
      const locked = statuses.includes('locked');
      if (future) actions.push('cancel');
      if (current || locked) actions.push('collect');
      if (!net && (current || future) && offerPrice === price) actions.push('raise');
      if (!net && (current || future || locked)) actions.push('advance');
      if (statuses.includes('expired')) actions.push('refund');
      if (current) actions.push('redirect');
    }

    if (net && stage === 'finished' && offerRef) actions.push('close');
    return {
      stage,
      price: Number(price),
      offerPrice: Number(offerPrice),
      cycles: cycles.map(({ index }, position) => ({ index, status: statuses[position], amount: Number(price) })),
      events: events.map(event => blocks.has(event.hash) ? { ...event, block: blocks.get(event.hash) } : { ...event }),
      ...(submitted && { pendingHash: submitted.hash }),
      actions: submitted ? ['confirm'] : actions
    };
  }

  async function confirm() {
    const { hash, apply } = submitted;
    const row = await waitFor(hash, () => json(net.indexer, '/txs/' + hash, { pending404: true }));
    if (row.hash !== hash || row.invalid !== false || !Number.isSafeInteger(row.block_height))
      throw new Error('Invalid devnet transaction');
    blocks.set(hash, row.block_height);
    tipTime = lucid.slotToUnixTime(row.slot);
    await apply(hash);
    submitted = undefined;
  }

  async function submit(tx, apply) {
    const signed = await (await tx.complete()).sign.withWallet().complete();
    const hash = signed.toHash();
    // A missing response must never trigger a second funding transaction.
    if (net) submitted = { hash, apply };
    if (await signed.submit() !== hash) throw new Error('Unexpected submission hash');
    if (net) return confirm();
    chain.awaitBlock();
    await apply(hash);
  }

  async function outputs(address, hash, count) {
    const read = async () => (await lucid.utxosAt(address)).filter(u => u.txHash === hash);
    const rows = net ? await waitFor(hash, async () => {
      const found = await read();
      return found.length >= count && found;
    }) : await read();
    if (rows.length !== count) throw new Error('Unexpected number of outputs');
    return rows.sort((a, b) => a.outputIndex - b.outputIndex);
  }

  async function recordOffer(tx, kind) {
    await submit(tx, async hash => {
      const [ref] = await outputs(listing.listing, hash, 1);
      if (ref.assets[listing.unit] !== 1n) throw new Error('The offer is missing its NFT');
      offerRef = ref;
      events.push({ kind, hash });
    });
  }

  async function fund() {
    if (!offerRef) {
      select(merchant);
      await recordOffer(publish(lucid, seed, merchant, listing).pay.ToAddress(merchant.address, collateral), 'published');
    }
    select(owner);
    const start = nowMs();
    const plan = twoCycles(lucid, vault, owner, merchant, listing.policy, start, period);
    await submit(plan.pay.ToAddress(owner.address, collateral), async hash => {
      const inputs = await outputs(vault, hash, 2);
      for (const [position, reservation] of cycles.entries()) {
        reservation.input = inputs[position];
        reservation.start = start + position * period;
        reservation.end = reservation.start + period;
      }
      events.push({ kind: 'funded', hash });
    });
  }

  async function spend(tx, reservation, kind) {
    await submit(tx, hash => {
      reservation.spent = kind;
      events.push({ kind, hash });
    });
  }

  async function collect(reservation, recipient, reason) {
    select(merchant);
    const tx = lucid.newTx().collectFrom([reservation.input], action(0)).readFrom([offerRef])
      .attach.SpendingValidator(cycle).addSignerKey(key(merchant))
      .validFrom(reservation.start).validTo(reservation.end)
      .pay.ToAddress(recipient.address, funds);
    if (!reason) {
      await spend(tx, reservation, 'paid');
      return;
    }

    // Lucid ejecuta Plutus al completar la transacción, antes de firmar o enviar.
    try {
      await tx.complete();
    } catch (error) {
      if (!/failed script execution Spend\[\d+\]/i.test(error.message)) throw error;
      events.push({ kind: 'rejected', reason });
      return;
    }
    throw new Error('The validator accepted a payment it should have rejected.');
  }

  function reclaim(reservation) {
    select(owner);
    return lucid.newTx().collectFrom([reservation.input], action(1))
      .attach.SpendingValidator(cycle).addSignerKey(key(owner)).pay.ToAddress(owner.address, funds);
  }

  function advanceTo(time) {
    const slots = Math.ceil((time - chain.now()) / 1_000);
    if (slots > 0) chain.awaitSlot(slots);
  }

  async function raise() {
    select(merchant);
    const update = (redeemer, datum) => lucid.newTx().collectFrom([offerRef], action(redeemer, 0n))
      .attach.SpendingValidator(listing.offer).addSignerKey(key(merchant))
      .pay.ToContract(listing.listing, datum, listing.publication);
    if (offerDatum()[1].index === none.index) {
      const until = chain.now() + validity;
      const proposal = inline([price, some(raisedPrice), some(BigInt(until + priceChangeDelay))]);
      await recordOffer(update(0, proposal).validTo(until), 'price-proposed');
    }
    const [, , applyAfter] = offerDatum();
    advanceTo(Number(applyAfter.fields[0]));
    await recordOffer(update(1, inline([raisedPrice, none, none])).validFrom(chain.now()), 'price-raised');
  }

  const handlers = {
    fund,
    raise,
    confirm,
    async close() {
      select(merchant);
      await submit(closeOffer(lucid, offerRef, merchant, listing), hash => {
        offerRef = null;
        events.push({ kind: 'closed', hash });
      });
    },
    cancel() {
      const reservation = cycles.find(reservation => status(reservation) === 'future');
      return spend(reclaim(reservation).validTo(reservation.start), reservation, 'cancelled');
    },
    collect() {
      const reservation = cycles.find(reservation => ['available', 'locked'].includes(status(reservation)));
      const reason = status(reservation) === 'locked'
        ? 'The current price differs from the amount authorized for this cycle.' : undefined;
      return collect(reservation, merchant, reason);
    },
    redirect() {
      const reservation = cycles.find(reservation => status(reservation) === 'available');
      return collect(reservation, owner, 'The payment must go to the merchant address authorized in the reserve.');
    },
    advance() {
      const now = chain.now();
      const boundaries = cycles.filter(reservation => !reservation.spent && now < reservation.end)
        .map(reservation => now < reservation.start ? reservation.start : reservation.end);
      advanceTo(Math.min(...boundaries));
      events.push({ kind: 'advanced' });
    },
    refund() {
      const reservation = cycles.find(reservation => status(reservation) === 'expired');
      return spend(reclaim(reservation).validFrom(reservation.end), reservation, 'refunded');
    }
  };

  function act(name) {
    const result = pending.then(async () => {
      if (!snapshot().actions.includes(name)) throw new RangeError('This action is unavailable in the current state.');
      await handlers[name]();
      return snapshot();
    });
    // Una acción fallida no bloquea las siguientes solicitudes.
    pending = result.then(() => undefined, () => undefined);
    return result;
  }

  return { snapshot, act, refresh };
}
