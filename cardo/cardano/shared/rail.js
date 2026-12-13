import { Emulator, Lucid, generateEmulatorAccountFromPrivateKey } from '@lucid-evolution/lucid';

const lovelacePerCent = 10_000n;
const outputFloor = 2_000_000n;
const demoSupply = 10_000_000_000n;
const feeSupply = 5_000_000_000n;

function wallet(lovelace) {
  return generateEmulatorAccountFromPrivateKey({ lovelace });
}

export async function createRail() {
  // Each demo wallet retains its minimum-output funding so even one cent can move.
  const external = wallet(outputFloor + demoSupply);
  const treasury = wallet(outputFloor);
  const clearing = wallet(outputFloor);
  const merchant = wallet(outputFloor);
  const fees = wallet(feeSupply);
  const provider = new Emulator([external, treasury, clearing, merchant, fees]);
  const lucid = await Lucid(provider, 'Custom');
  return settlementRail({ provider, lucid, external, treasury, clearing, merchant, fees,
    async confirm(hash) {
      provider.awaitBlock();
      const status = await provider.getTransactionStatus(hash);
      if (status.status !== 'confirmed') throw Error('Missing confirmation');
      return status.confirmation.blockHeight;
    }
  });
}

export function settlementRail({ provider, lucid, external, treasury, clearing, merchant, fees, confirm }) {
  lucid.selectWallet.fromPrivateKey(fees.privateKey);
  const routes = {
    deposit: [external, treasury], withdraw: [treasury, external],
    settle: [treasury, clearing], direct: [treasury, merchant]
  };

  async function pot(address) {
    const entries = await provider.getUtxos(address);
    const [entry] = entries;
    const coins = entry?.assets.lovelace;
    if (entries.length !== 1 || typeof coins !== 'bigint' || Object.keys(entry.assets).length !== 1 ||
        coins < outputFloor || (coins - outputFloor) % lovelacePerCent !== 0n) {
      throw new Error('Unexpected settlement wallet balance');
    }
    return entry;
  }

  async function move([source, destination], amount) {
    const [debit, credit] = await Promise.all([pot(source.address), pot(destination.address)]);
    const remaining = debit.assets.lovelace - amount;
    if (remaining < outputFloor) throw new RangeError('Insufficient settlement funds');
    const received = credit.assets.lovelace + amount;
    const transaction = await lucid.newTx().collectFrom([debit, credit])
      .pay.ToAddress(source.address, { lovelace: remaining })
      .pay.ToAddress(destination.address, { lovelace: received }).complete();
    const signed = await transaction.sign.withWallet()
      .sign.withPrivateKey(source.privateKey).sign.withPrivateKey(destination.privateKey).complete();
    const hash = await signed.submit();
    const block = await confirm(hash);
    const [debitOutput, creditOutput] = await Promise.all([pot(source.address), pot(destination.address)]);
    if (!Number.isSafeInteger(block) || block < 1 || signed.toHash() !== hash || debitOutput.txHash !== hash ||
        creditOutput.txHash !== hash || debitOutput.assets.lovelace !== remaining ||
        creditOutput.assets.lovelace !== received) {
      throw new Error('Settlement transaction did not reconcile');
    }
    return { hash, feeLovelace: Number(signed.toTransaction().body().fee()), block };
  }

  // Only one operation may select the current pot and fee inputs at a time.
  let pending = Promise.resolve();
  return {
    async transfer(kind, amountCents) {
      if (typeof kind !== 'string' || !Object.hasOwn(routes, kind)) throw new RangeError('Unknown settlement transfer');
      if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new RangeError('Amount must be a positive integer in cents');
      const result = pending.then(() => move(routes[kind], BigInt(amountCents) * lovelacePerCent));
      pending = result.then(() => undefined, () => undefined);
      return result;
    },
    async balance() {
      await pending;
      const entry = await pot(treasury.address);
      return Number((entry.assets.lovelace - outputFloor) / lovelacePerCent);
    }
  };
}
