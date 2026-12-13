import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Emulator, Lucid, generateEmulatorAccountFromPrivateKey as account, getAddressDetails
} from '@lucid-evolution/lucid';
import {
  committedTerms, committedVault, commitTx, decodeCommitment, matches, useTx
} from './committed.js';

const epoch = Date.parse('2026-12-03T12:00:00Z');
const rejectedByValidator = /failed script execution Spend\[\d+\]/i;

async function setup(t) {
  t.mock.timers.enable({ apis: ['Date'], now: epoch });
  const owner = account({ lovelace: 100_000_000n });
  const operator = account({ lovelace: 50_000_000n });
  const attestor = account({ lovelace: 0n });
  const provider = new Emulator([owner, operator]);
  const lucid = await Lucid(provider, 'Custom');
  const terms = committedTerms({
    owner: owner.address, operator: operator.address, attestor: attestor.address,
    mandate: 'ae'.repeat(32), start: epoch, authEnd: epoch + 600_000,
    deadline: epoch + 900_000, lovelace: 3_000_000n
  });
  const select = wallet => lucid.selectWallet.fromPrivateKey(wallet.privateKey);
  const submit = async signed => {
    const hash = await signed.submit();
    provider.awaitBlock();
    return hash;
  };
  select(owner);
  // Both spenders need separate funds for fees and collateral.
  const funding = await commitTx(lucid, terms)
    .pay.ToAddress(owner.address, { lovelace: 10_000_000n })
    .pay.ToAddress(operator.address, { lovelace: 10_000_000n }).complete();
  const hash = await submit(await funding.sign.withWallet().complete());
  const outputs = await lucid.utxosAt(committedVault);
  assert.equal(outputs.length, 1);
  const input = outputs[0];
  assert.equal(input.txHash, hash);
  assert.ok(matches(input, terms));
  const spend = (action, from = provider.now(), until = from + 120_000) =>
    useTx(lucid, input, terms, action, from, until).complete();
  async function verifyPayment(txHash, recipient) {
    const paid = (await lucid.utxosAt(recipient.address))
      .filter(u => u.txHash === txHash && u.assets.lovelace === terms.lovelace);
    assert.equal(paid.length, 1);
    assert.equal((await lucid.utxosAt(committedVault)).length, 0);
  }
  return { lucid, provider, terms, owner, operator, attestor, select, submit, spend, input, verifyPayment };
}

test('V2 · el titular no rescata antes, ni con un intervalo que cruce la fecha límite', async t => {
  const { lucid, terms, spend, input } = await setup(t);
  await assert.rejects(spend('Reclaim'), rejectedByValidator);
  await assert.rejects(spend('Reclaim', terms.deadline - 1000, terms.deadline + 1000), rejectedByValidator);
  assert.deepEqual((await lucid.utxosAt(committedVault)).map(u => u.txHash), [input.txHash]);
});

test('V2 · el ledger exige el testigo del atestador y permite el cobro firmado por ambos', async t => {
  const { lucid, terms, operator, attestor, select, submit, spend, verifyPayment } = await setup(t);
  select(operator);
  const unsigned = await spend('Collect');
  const incomplete = await unsigned.sign.withWallet().complete();
  const attestorHash = getAddressDetails(attestor.address).paymentCredential.hash;
  await assert.rejects(incomplete.submit(), new RegExp('Missing vkey witness.*' + attestorHash));
  assert.equal((await lucid.utxosAt(committedVault)).length, 1);
  const payable = await spend('Collect', terms.start, terms.deadline);
  const signed = await payable.sign.withWallet().sign.withPrivateKey(attestor.privateKey).complete();
  await verifyPayment(await submit(signed), operator);
});

test('V2 · el plazo de liquidación permite cobrar después del corte de autorizaciones', async t => {
  const { provider, terms, operator, attestor, select, submit, spend, verifyPayment } = await setup(t);
  provider.awaitSlot((terms.authEnd - provider.now()) / 1000);
  assert.equal(provider.now(), terms.authEnd);
  await assert.rejects(spend('Reclaim'), rejectedByValidator);
  select(operator);
  const payable = await spend('Collect', provider.now(), terms.deadline);
  const signed = await payable.sign.withWallet().sign.withPrivateKey(attestor.privateKey).complete();
  await verifyPayment(await submit(signed), operator);
});

test('V2 · al llegar al vencimiento cesa el cobro y el titular recupera el importe exacto', async t => {
  const { provider, input, terms, owner, operator, select, submit, spend, verifyPayment } = await setup(t);
  const recovered = decodeCommitment(input, owner.address);
  const {authEnd, ...onChain} = terms;
  assert.deepEqual(recovered, onChain);
  provider.awaitSlot((terms.deadline - provider.now()) / 1000);
  assert.equal(provider.now(), terms.deadline);
  select(operator);
  await assert.rejects(spend('Collect'), rejectedByValidator);
  select(owner);
  const refund = await spend('Reclaim');
  await verifyPayment(await submit(await refund.sign.withWallet().complete()), owner);
});

test('V2 · ni otra cuenta ni una salida con valor alterado coinciden con la reserva', async t => {
  const { input, terms, owner, operator, lucid } = await setup(t);
  assert.throws(() => decodeCommitment(input, operator.address));
  assert.throws(() => committedTerms({ ...terms, attestor: owner.address }));
  assert.throws(() => committedTerms({ ...terms, operator: terms.attestor }));
  assert.throws(() => committedTerms({ ...terms, owner: operator.address }));
  assert.throws(() => committedTerms({ ...terms, mandate: '00' }));
  assert.throws(() => committedTerms({ ...terms, start: terms.authEnd }));
  assert.throws(() => committedTerms({ ...terms, deadline: terms.authEnd }));
  const incorrect = { ...input, assets: { lovelace: terms.lovelace - 1n } };
  assert.equal(matches(incorrect, terms), false);
  assert.throws(() => useTx(lucid, incorrect, terms, 'Collect', terms.start, terms.deadline));
  assert.throws(() => decodeCommitment(incorrect, owner.address));
});
