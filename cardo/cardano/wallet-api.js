import { randomBytes } from 'node:crypto';
import { editorMandate } from './editor.js';
import { CML, coreToTxOutput, Lucid } from '@lucid-evolution/lucid';
import { committedTerms, committedVault, commitTx, decodeCommitment, matches, useTx } from './committed.js';
import { cycleLovelace as amount, cycleMs as windowMs, planTerms } from './plan.js';
import { assembleOwner, walletAddress } from './shared/wallet.js';

export { walletAddress };

const collateral = 5_000_000n;
const txHash = /^[a-f0-9]{64}$/;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function findReserve(provider, funding, owner, outputIndex) {
  check(typeof funding === 'string' && txHash.test(funding), 'Invalid funding transaction hash.');
  check(outputIndex === undefined || (Number.isSafeInteger(outputIndex) && outputIndex >= 0),
    'Invalid output index.');
  const candidates = (await provider.getUtxos(committedVault))
    .filter(u => u.address === committedVault && u.txHash === funding &&
      (outputIndex === undefined || u.outputIndex === outputIndex));
  check(candidates.length === 1, 'The reserve is missing, already spent, or cannot be uniquely identified.');
  const [input] = candidates;
  const terms = decodeCommitment(input, owner);
  check(terms.owner === owner && terms.lovelace === amount &&
    input.assets.lovelace === amount && Object.keys(input.assets).length === 1,
    'The reserve does not match this wallet or the test amount.');
  return { terms, input };
}

function planReceipt(cbor, reserves, { merchantId, amountCents, purchaseId, totalMonths }) {
  const outputs = CML.Transaction.from_cbor_hex(cbor).body().outputs();
  const locked = [];
  for (let outputIndex = 0; outputIndex < outputs.len(); outputIndex++) {
    const output = coreToTxOutput(outputs.get(outputIndex));
    if (output.address === committedVault) locked.push({ ...output, outputIndex });
  }
  check(locked.length === reserves.length, 'Unexpected number of reserves.');
  const cycles = reserves.map(terms => {
    const found = locked.filter(output => matches(output, terms));
    check(found.length === 1, 'Could not identify a unique output for this cycle.');
    const { cycle, start, authEnd, deadline } = terms;
    return { cycle, outputIndex: found[0].outputIndex, start, authEnd, deadline };
  });
  return { merchantId, amountCents, purchaseId, totalMonths, cycles,
    amount: (amount * BigInt(cycles.length)).toString(), deadline: cycles.at(-1).deadline };
}

export function assemble(record, hash, witness) {
  return { signed: assembleOwner(record, hash, witness) };
}

export function createWalletApi({ provider, operator, attestor, now = Date.now, onPlanSigned }) {
  const prepared = new Map();
  return async (path, body) => {
    const current = now();
    for (const [hash, item] of prepared) if (current >= item.until) prepared.delete(hash);
    if (path === '/api/wallet/assemble') {
      const item = prepared.get(body.hash);
      check(item && item.cbor === body.cbor, 'Unknown, expired, or modified transaction.');
      const result = assemble(item, body.hash, body.witness);
      if (item.plan) await onPlanSigned?.({ ...item.plan, signed: result.signed });
      return result;
    }
    check(path === '/api/wallet/prepare', 'Route not found.');
    const { action, addressHex, funding } = body;
    check(['fund', 'reclaim', 'plan'].includes(action), 'Invalid wallet action.');
    const owner = walletAddress(addressHex);
    const start = Math.floor(current / 1000) * 1000;
    const until = start + windowMs;
    const editor = action === 'fund' && body.editor === true;
    let terms, input, reserves;
    if (action === 'reclaim') {
      ({ terms, input } = await findReserve(provider, funding, owner, body.outputIndex));
      check(start >= terms.deadline, 'The reserve has not expired yet.');
    } else if (action === 'plan') {
      reserves = planTerms({ ...body, owner, operator, attestor, start });
      terms = reserves[0];
    } else {
      terms = committedTerms({ owner, operator, attestor, mandate: editor ? editorMandate(owner,start) : randomBytes(32).toString('hex'),
        start, authEnd: until, deadline: until + windowMs, lovelace: amount });
    }

    const wallet = (await provider.getUtxos(owner)).filter(u => u.address === owner &&
      Object.keys(u.assets).length === 1 && u.assets.lovelace > 0n &&
      !u.scriptRef && !u.datum && !u.datumHash);
    check(wallet.length, 'This Preprod address has no spendable tADA-only outputs.');
    const lucid = await Lucid(provider, 'Preprod');
    lucid.selectWallet.fromAddress(owner, wallet);
    const builder = input
      ? useTx(lucid, input, terms, 'Reclaim', terms.deadline, until)
      : commitTx(lucid, terms);
    if (!input) {
      for (const next of reserves?.slice(1) ?? [])
        builder.pay.ToContract(committedVault, { kind: 'inline', value: next.datum }, { lovelace: next.lovelace });
      builder.pay.ToAddress(owner, { lovelace: collateral }).validTo(until);
    }
    const tx = await builder.complete({ setCollateral: collateral });
    const ledger = tx.toTransaction().body();
    const fee = ledger.fee();
    check(fee > 0n && fee <= 1_000_000n, 'The fee is outside the 1 tADA limit.');
    if (input) {
      const refs = ledger.collateral_inputs();
      check(refs?.len() && ledger.total_collateral() <= collateral, 'Collateral is missing or exceeds the limit.');
      for (let i = 0; i < refs.len(); i++) {
        const ref = refs.get(i);
        check(wallet.some(u => u.txHash === ref.transaction_id().to_hex() &&
          u.outputIndex === Number(ref.index())), 'The collateral does not belong to this wallet.');
      }
    }
    check(now() < until, 'The prepared transaction has expired.');
    const cbor = tx.toCBOR();
    const hash = tx.toHash();
    const receipt = reserves ? planReceipt(cbor, reserves, body) :
      input ? { funding, outputIndex: input.outputIndex } : {};
    if (prepared.size >= 64) prepared.delete(prepared.keys().next().value);
    prepared.set(hash, { cbor, owner, until, plan:reserves && {...receipt,addressHex,start,hash,expiresAt:until} });
    return {
      cbor, hash, owner, editor, operator: terms.operator, attestor: terms.attestor,
      amount: amount.toString(), start: terms.start, authEnd: terms.authEnd,
      deadline: terms.deadline, fee: fee.toString(), action, expiresAt: until, ...receipt
    };
  };
}
