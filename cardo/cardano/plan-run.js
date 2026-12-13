import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { coreToTxOutput, Koios, Lucid } from '@lucid-evolution/lucid';
import { cursorMid } from '../src/first-payment.js';
import { runClearing } from '../src/asa-run.js';
import { settledEvent } from '../src/asa-clearing.js';
import { sandbox } from '../src/lithic.js';
import { openPermissionStore } from '../src/permission-store.js';
import { permissionAt } from '../src/permissions.js';
import { createReserveBridge } from '../src/reserve-bridge.js';
import { address, assertOrder } from './reserve.js';
import { committedVault, matches, useTx } from './committed.js';
import { cycleLovelace, planTerms } from './plan.js';
import { planStatus } from './plan-status.js';
import { walletAddress } from './wallet-api.js';
import { query, url } from './preprod-index.js';

const dir = join(process.env.LOCALAPPDATA, 'Kado', 'preprod');
class Stop extends Error {}
function check(ok, message) { if (!ok) throw new Stop(message); }

function verifyPurchase(plan) {
  const { merchantId, purchaseId, amountCents, status, reference, mode } = plan;
  check(merchantId === 'cursor' && amountCents === 2000 && status === 'SETTLED' &&
    (mode === undefined || mode === 'Lithic Sandbox') && typeof reference === 'string' &&
    /^[a-f0-9]{8}$/i.test(reference), 'A Cursor first payment in Lithic Sandbox is required.');
  const hash = createHash('sha256').update('kado-first:' + purchaseId).digest('hex');
  const lines = readFileSync(join(dir, 'purchases', hash + '.jsonl'), 'utf8').trim().split('\n');
  const [intent, result] = lines.map(line => JSON.parse(line));
  check(lines.length === 2 && [intent, result].every(r => r.purchaseId === purchaseId &&
    r.merchantId === merchantId && r.amountCents === amountCents) &&
    result.status === status && result.reference === reference, 'The first payment does not match the plan.');
}

// Only the calendar anchor is synthetic. ASA and the validator use real time.
function firstPaidAt(now, cycle) {
  const date = new Date(now);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1 - cycle, 1)).toISOString();
}

async function prepare(provider, input, terms) {
  const lucid = await Lucid(provider, 'Preprod');
  const wallet = (await provider.getUtxos(terms.operator)).filter(u =>
    u.address === terms.operator && u.txHash !== input.txHash && !u.scriptRef && !u.datum && !u.datumHash &&
    Object.keys(u.assets).length === 1 && u.assets.lovelace > 0n);
  lucid.selectWallet.fromAddress(terms.operator, wallet);
  const tx = await useTx(lucid, input, terms, 'Collect', terms.start, terms.deadline).complete();
  const body = tx.toTransaction().body();
  const refs = body.inputs();
  const outputs = body.outputs();
  let selected = 0, paid = 0;
  for (let i = 0; i < refs.len(); i++) {
    const ref = refs.get(i);
    const same = u => ref.transaction_id().to_hex() === u.txHash && Number(ref.index()) === u.outputIndex;
    if (same(input)) selected++;
    else check(wallet.some(same), 'The operator does not control this input.');
  }
  for (let i = 0; i < outputs.len(); i++) {
    const output = coreToTxOutput(outputs.get(i));
    check(output.address === terms.operator, 'The operator does not control the destination.');
    if (output.assets.lovelace === cycleLovelace) paid++;
  }
  check(selected === 1 && paid === 1 && body.fee() > 0n && body.fee() <= 1_000_000n &&
    body.total_collateral() <= 5_000_000n, 'Spend or fee outside the test limits.');
  return { lucid, tx };
}

async function main() {
  const plan = JSON.parse(readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, ''));
  const cycle = Number(process.argv[3]);
  const index = cycle - 2;
  const [operatorKey, certKey] = readFileSync(0, 'utf8').trim().split(',');
  // The owner already signed the funding transaction. An extension wallet never
  // has to export a key or sign a renewal.
  const roles = { owner: walletAddress(plan.addressHex), operator: address(operatorKey), attestor: address(certKey) };
  const terms = planTerms({ ...plan, ...roles });
  const t = terms[index];
  const { funding, amountCents, totalMonths } = plan;
  check(t?.cycle === cycle && typeof funding === 'string' && /^[a-f0-9]{64}$/.test(funding),
    'Invalid funding or cycle.');
  verifyPurchase(plan);
  const api = sandbox(process.env.LITHIC_SANDBOX_API_KEY);
  const file = join(dir, 'renewal-' + funding + '-' + index + '.jsonl');
  check(!existsSync(file), 'This output already has an attempt. Review the record without collecting again.');
  function record(step, data) {
    const line = JSON.stringify({ step, at: Date.now(), ...data }, (_, v) => typeof v === 'bigint' ? String(v) : v);
    writeFileSync(file, line + '\n', { flag: step === 'INTENT' ? 'wx' : 'a', flush: true, mode: 0o600 });
  }
  async function verifyChain() {
    const status = await planStatus(plan, roles);
    const u = status.cycles[index];
    check(status.state === 'CONFIRMED' && status.depth >= 3 && u?.cycle === cycle &&
      u.outputIndex === index && !u.spent, 'Three confirmations and an unspent output are required.');
    return status.depth;
  }
  function windowOpen(margin) {
    const now = Date.now();
    check(t.start <= now && now + margin < t.authEnd, 'Outside the authorization window for this cycle.');
  }
  windowOpen(90_000);
  const provider = new Koios(url);
  const [, txs, utxos] = await Promise.all([verifyChain(),
    query('tx_info', { _tx_hashes: [funding], _inputs: true }),
    provider.getUtxos(committedVault)]);
  const funded = txs[0];
  check(txs.length === 1 && funded.tx_hash === funding && funded.inputs.length &&
    funded.inputs.every(i => i.payment_addr.bech32 === roles.owner) &&
    funded.outputs.filter(o => o.payment_addr.bech32 === committedVault).length === terms.length,
    'Only the holder address may fund the plan.');
  const inputs = utxos.filter(u => u.txHash === funding && u.outputIndex === index);
  const [input] = inputs;
  check(inputs.length === 1 && matches(input, t), 'Missing or incompatible cycle output.');
  // Evaluate the exact spend and operator liquidity before requesting a debit.
  const { lucid, tx } = await prepare(provider, input, t);
  windowOpen(90_000);
  const store = openPermissionStore(join(dir, 'v2.sqlite'));
  try {
    const bridge = createReserveBridge(store);
    let scope, reference, coverage;
    const result = await runClearing({
      bridge, merchantId: cursorMid,
      async register(cardToken, merchantId) {
        check(merchantId === cursorMid, 'Unexpected merchant.');
        const depth = await verifyChain();
        windowOpen(30_000);
        record('INTENT', { funding, index, cycle, depth, mandate: t.mandate, amountCents, collection: tx.toHash() });
        const now = Date.now();
        scope = { cardToken, merchantId };
        const permission = store.create({ ...scope, firstPaidAt: firstPaidAt(now, cycle), totalMonths, maxCents: amountCents });
        check(permissionAt(permission, new Date(now).toISOString()).cycle === cycle, 'The permission does not cover this cycle.');
        coverage = bridge.confirm({ ...scope, cycle, mandate: t.mandate, txHash: funding, outputIndex: index,
          amountCents, lovelace: cycleLovelace, commitment: { start: t.start, authEnd: t.authEnd,
            deadline: t.deadline, checkedAt: now, depth } });
        record('COVERED', { coverage });
      },
      beforeClearing(ref) {
        check(ref.cardToken === scope.cardToken && ref.merchantId === cursorMid &&
          Date.now() + 90_000 < t.deadline, 'Authorization mismatch or late authorization.');
        reference = ref;
        record('AUTHORIZED', { reference });
      },
      onSettled(receipt) { record('SETTLED', receipt); }
    });
    const { order, token, clearingToken } = result;
    assertOrder(order, input, t);
    const entry = store.get(scope.cardToken, cursorMid)?.attempts.find(a => a.id === token);
    const at = Date.parse(entry?.at);
    check(token === reference.token && order.id === token && order.cardToken === scope.cardToken &&
      order.merchantId === cursorMid && order.amountCents === amountCents && order.commitment === coverage.commitment &&
      entry?.outcome === 'SETTLED' && entry.reason === 'APPROVED' && entry.amountCents === amountCents &&
      entry.currency === 'USD' && entry.cycle === cycle && coverage.commitment.checkedAt <= at &&
      at - coverage.commitment.checkedAt <= 120_000 && at < t.authEnd, 'Settlement outside the reserve.');
    await verifyChain();
    const event = settledEvent(await api('GET', '/v1/transactions/' + token), reference, amountCents);
    check(event.token === clearingToken && Date.now() + 60_000 < t.deadline, 'Late or unconfirmed settlement.');
    const operator = await tx.partialSign.withPrivateKey(operatorKey);
    const cert = await tx.partialSign.withPrivateKey(certKey);
    const signed = await lucid.fromTx(tx.toCBOR()).assemble([operator, cert]).complete();
    const collection = signed.toHash();
    check(collection === tx.toHash() && Date.now() + 60_000 < t.deadline, 'The body changed or too little time remains.');
    record('SUBMITTING', { collection, deadline: t.deadline });
    console.log('Preprod', funding + '#' + index, 'cycle', cycle, '3 tADA', collection);
    check(await signed.submit() === collection, 'Submission uncertain. Check the hash on Preprod.');
    record('SUBMITTED', { collection });
    console.log('Submitted to Preprod. Waiting for confirmation.');
  } finally { store.close(); }
}

main().catch(error => {
  console.error(error instanceof Stop || /^(Tunnel unavailable|Cloudflared did not start|Could not get a test tunnel)/.test(error.message)
    ? error.message : 'Renewal incomplete. Review the private evidence.',
    error.code ?? error.status ?? error.name);
  process.exitCode = 1;
});
