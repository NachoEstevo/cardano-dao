import assert from 'node:assert/strict';
import { expired, spentInputs, reachedSlot } from './settlement.js';
import { connect } from './network.js';
import { prepareOffers } from './offers.js';
import { read, save } from './store.js';
import { selectOwner, assembleOwner } from './wallet.js';
import { open, close, withdraw, revoke, authorize, capture, reclaim, protocolFor, readAccount, readPending } from './protocol.js';
import { key, price } from '../lab/payments.js';
import { waitFor } from '../yaci/network.js';

const balance = 8_000_000n;
const withdrawal = 2_000_000n;
const ref = u => u && u.txHash + '#' + u.outputIndex;
const names = ['Studio Pro', 'Music'];
const conflictReason = 'Another transaction spent an input. Refresh before continuing.';
const expiredReason = 'The transaction expired without confirmation. Your funds are still available.';
const recipientReason = 'The contract rejected the different recipient during local evaluation.';
const savedReasons = new Map([
  ['Another transaction spent an input. Refresh before continuing.', conflictReason],
  ['Expired without confirmation. Funds are still available.', expiredReason],
  ['The contract rejected the recipient change during local evaluation.', recipientReason]
]);
const fail = publicMessage => { throw Object.assign(Error(publicMessage), { publicMessage }); };
const windowsFor = (start, period) => [0, 1, 2].map(i => ({ start: start + i * period, end: start + (i + 1) * period }));

export async function loadSession(network, id, { create, connection, periodMs } = {}) {
  const live = network === 'preprod';
  const file = 'session-' + id;
  const stored = live && await read(file);
  if (!create && !stored) return null;
  const net = connection ?? await connect(network);
  const { lucid, merchants } = net;
  const offers = stored?.offers ?? await prepareOffers(net, network);
  const period = stored?.period ?? periodMs ?? (live ? 900000 : 300000);
  let state = stored || {
    period, offers, revision: 0, stage: 'ready', holds: [], returned: 0, windows: [],
    events: offers.map(({ offer, block }, i) => ({ action: 'offer:' + i, hash: offer.txHash, block, at: net.now() }))
  };
  const commit = async next => {
    if (live) await save(file, next);
    state = next;
  };
  let spent = [];
  async function refresh() {
    await net.refresh();
    if (!live || state.pending) return;
    const refs = [ref(state.account), ...state.holds.filter(h => !h.status).map(h => ref(h.input)),
      ...offers.map(o => ref(o.offer))].filter(Boolean);
    spent = await spentInputs(refs);
  }
  function protocol({ seed, owner }) { return protocolFor(seed, { address: owner }, lucid.config().network); }
  function snapshot(s = state) {
    const now = net.now();
    const periodIndex = s.windows.findIndex(w => w.start <= now && now < w.end);
    const info = s.account && readAccount(s.account);
    const free = Number(info?.balance ?? 0);
    const holds = s.holds.map(({ input, ...h }) => ({
      ...h, status: h.status ?? (now >= h.end ? 'expired' : 'pending')
    }));
    const total = statuses => holds.reduce((a, h) => a + (statuses.includes(h.status) ? h.amount : 0), 0);
    const locked = total(['pending', 'expired']);
    const paid = total(['paid']);
    if (s.stage !== 'ready') assert.equal(free + locked + paid + s.returned, Number(balance));
    const permits = names.map((name, i) => ({
      name, price: Number(price), revoked: info?.permits[i].revoked ?? s.stage === 'closed',
      used: holds.filter(h => h.permitIndex === i).map(h => h.periodIndex), windows: s.windows
    }));
    const actions = [];
    if (s.stage === 'ready' && offers.every(o => !spent.includes(ref(o.offer)))) actions.push('create');
    if (live && actions.includes('create')) actions.push('inspect');
    if (s.account && !spent.includes(ref(s.account))) {
      if (free >= Number(withdrawal)) actions.push('withdraw');
      for (const [i, permit] of info.permits.entries()) {
        if (permit.revoked) continue;
        actions.push('revoke:' + i);
        if (periodIndex >= permit.next && info.balance >= permit.amount && !spent.includes(ref(offers[i].offer)))
          actions.push('authorize:' + i);
      }
      actions.push('close');
    }
    for (const [i, h] of holds.entries()) {
      if (spent.includes(ref(s.holds[i].input))) continue;
      if (h.status === 'pending') actions.push('capture:' + h.id, 'redirect:' + h.id);
      if (h.status === 'expired') actions.push('reclaim:' + h.id);
    }
    if (network === 'emulator' && periodIndex >= 0 && (s.account || locked)) actions.push('advance');
    const revision = s.revision * 5 + (s.stage === 'ready' ? 0 : periodIndex < 0 ? 4 : periodIndex + 1);
    return { id, network, revision, stage: s.stage, now, period, periodIndex, permits, holds,
      free, locked, returned: s.returned, paid, floor: Number(info?.floor ?? 0),
      actions: s.pending ? ['confirm'] : actions, pendingHash: s.pending?.hash,
      warning: spent.length ? 'Activity outside this session changed some outputs. The last recorded balances are shown and affected actions are disabled.' : undefined,
      events: s.events.map(event => savedReasons.has(event.reason) ? { ...event, reason: savedReasons.get(event.reason) } : event),
      recovery: s.seed && { owner: s.owner, seed: ref(s.seed), account: ref(s.account),
        holds: s.holds.filter(h => !h.status).map(h => ({ id: h.id, ref: ref(h.input) })) } };
  }

  async function confirm() {
    const intent = state.pending;
    if (!intent) return;
    const { action, hash, fee } = intent;
    const check = () => net.confirmed(hash);
    const receipt = live ? await check() : await waitFor('Transaction inclusion', check);
    if (!receipt) {
      const outcome = await expired(intent, net.now());
      if (outcome) {
        await commit({ ...state, revision: state.revision + 1, pending: null,
          events: [...state.events, { action, at: net.now(), reason: outcome === 'conflict' ? conflictReason : expiredReason }] });
        await refresh();
      }
      return;
    }
    const outputs = await net.outputs(hash);
    const next = structuredClone(state);
    const [op, arg] = action.split(':');
    const p = protocol(intent);
    const previous = state.account;
    if (op === 'create') Object.assign(next, { owner: intent.owner, seed: intent.seed, stage: 'active' });
    if (['create', 'withdraw', 'revoke', 'authorize'].includes(op)) {
      const accounts = outputs.filter(u => u.address === p.accountAddress && u.assets[p.unit] === 1n);
      assert.equal(accounts.length, 1);
      next.account = accounts[0];
      const data = readAccount(next.account);
      assert.equal(data.owner, p.owner);
      next.windows = data.permits[0].windows;
    }
    if (op === 'withdraw') next.returned += Number(withdrawal);
    if (op === 'close') {
      next.returned += Number(readAccount(previous).balance);
      next.account = null;
      next.stage = 'closed';
    }
    if (op === 'authorize') {
      const pending = outputs.filter(u => u.address === p.pendingAddress);
      assert.equal(pending.length, 1);
      const input = pending[0];
      const h = readPending(input);
      assert.equal(ref(h.source), ref(previous));
      assert.equal(h.permitIndex, Number(arg));
      assert.equal(h.owner, p.owner);
      assert.equal(h.recipient, merchants[h.permitIndex].address);
      assert.equal(input.assets.lovelace, h.amount);
      next.holds.push({ id: h.permitIndex + '-' + h.periodIndex, input, permitIndex: h.permitIndex,
        periodIndex: h.periodIndex, amount: Number(h.amount), end: h.end });
    }
    if (op === 'capture' || op === 'reclaim') {
      const h = next.holds.find(h => h.id === arg);
      assert.ok(!h.status);
      h.status = op === 'capture' ? 'paid' : 'reclaimed';
      if (op === 'reclaim') next.returned += h.amount;
    }
    next.pending = null;
    next.revision++;
    next.events.push({ action, hash, block: receipt.block, fee, at: net.now() });
    snapshot(next);
    await commit(next);
  }

  async function send(intent) {
    await commit({ ...state, pending: intent, quote: null, revision: state.revision + 1 });
    assert.equal(await net.submit(intent.cbor), intent.hash);
    await net.refresh();
    if (!live) await confirm();
  }

  async function act({ action, wallet, hash, witness, revision }) {
    if (revision !== undefined && revision !== snapshot().revision)
      fail('The payment period changed. Refresh before continuing.');
    if (action === 'confirm') return confirm();
    const current = snapshot();
    if (action === 'submit') {
      const q = state.quote;
      if (!live || !q || q.hash !== hash || q.expiresAt <= net.now() || !current.actions.includes(q.action))
        fail('The signing request expired or changed. Prepare a new transaction.');
      let cbor;
      try { cbor = assembleOwner(q, hash, witness); } catch { fail('The signature does not match the account holder or transaction.'); }
      return send({ ...q, cbor });
    }
    if (!current.actions.includes(action)) fail('This action is unavailable with the current balance or period.');
    const now = net.now();
    if (action === 'advance') {
      net.advance(state.windows[current.periodIndex].end - now);
      return commit({ ...state, revision: state.revision + 1, events: [...state.events, { action, at: net.now() }] });
    }
    const [op, arg] = action.split(':');
    const hold = state.holds.find(h => h.id === arg);
    if (live && op === 'reclaim' && !await reachedSlot(lucid, hold.end))
      fail('Preprod has not reached the payment deadline. Refresh after the next block. No signature was requested.');
    const isOwner = ['inspect', 'create', 'withdraw', 'revoke', 'reclaim', 'close'].includes(op);
    const merchant = merchants[hold?.permitIndex ?? Number(arg)];
    let owner = net.owner;
    if (live && isOwner) {
      try { owner = await selectOwner(lucid, net.provider, wallet ?? {}, state.owner && key({ address: state.owner })); }
      catch (error) { fail(/^(You need at least 18 tADA|This payment key needs|Lace needs confirmed tADA)/.test(error.message) ? error.message :
        'Could not verify the account holder balance on Preprod. Check your wallet and refresh.'); }
    } else lucid.selectWallet.fromPrivateKey((isOwner ? owner : merchant).privateKey);
    if (op === 'inspect') {
      const available = Number(owner.utxos.reduce((sum, input) => sum + input.assets.lovelace, 0n));
      assert.ok(Number.isSafeInteger(available));
      return { available, address: owner.address };
    }
    const recipient = state.owner ?? owner.address;
    const seed = state.seed ?? owner.utxos[0];
    const p = protocol({ seed, owner: recipient });
    const { account } = state;
    let builder;
    let expiresAt = now + 180000;
    if (op === 'create') {
      const windows = windowsFor(now, period);
      const permits = offers.map((offer, i) => ({ ...offer, merchant: merchants[i], windows }));
      builder = open(lucid, p, { seed, owner, permits, balance });
    } else if (op === 'withdraw') builder = withdraw(lucid, p, { account, amount: withdrawal, recipient });
    else if (op === 'close') builder = close(lucid, p, { account, recipient });
    else if (op === 'revoke') builder = revoke(lucid, p, { account, permitIndex: Number(arg) });
    else if (op === 'reclaim') builder = reclaim(lucid, p, { pending: hold.input, recipient, validFrom: hold.end });
    else {
      const periodIndex = current.periodIndex;
      const { start, end } = state.windows[periodIndex];
      expiresAt = Math.min(expiresAt, end);
      const validFrom = network === 'emulator' ? now : start;
      if (live && !await reachedSlot(lucid, validFrom))
        fail('Preprod has not reached the start of the period. Refresh after the next block.');
      const range = { validFrom, validTo: expiresAt };
      builder = op === 'authorize' ? authorize(lucid, p, { account, permitIndex: Number(arg), periodIndex,
        offer: offers[Number(arg)].offer, ...range }) :
        capture(lucid, p, { pending: hold.input, ...range, recipient: op === 'redirect' ? recipient : undefined });
    }
    if (op === 'redirect') {
      try { await builder.complete({ setCollateral: 5000000n }); }
      catch (error) {
        if (!/failed script execution Spend\[\d+\]/i.test(error.message)) throw error;
        return commit({ ...state, quote: null, revision: state.revision + 1, events: [...state.events,
          { action, at: now, reason: recipientReason }] });
      }
      throw Error('The validator allowed an incorrect recipient');
    }
    const tx = await builder.validTo(expiresAt).complete({ setCollateral: 5000000n });
    const fee = Number(tx.toTransaction().body().fee());
    assert.ok(fee > 0 && fee < 1000000);
    const quote = { cbor: tx.toCBOR(), hash: tx.toHash(), fee, expiresAt };
    if (op === 'create') quote.windows = windowsFor(now, period);
    const intent = { action, owner: recipient, seed: p.seed, ...quote };
    if (live && isOwner) {
      await commit({ ...state, quote: intent });
      return quote;
    }
    const signed = await tx.sign.withWallet().complete();
    return send({ ...intent, cbor: signed.toCBOR() });
  }
  return { snapshot, act, refresh };
}
