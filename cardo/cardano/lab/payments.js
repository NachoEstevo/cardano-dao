import { readFileSync } from 'node:fs';
import {
  Constr, Data, applyParamsToScript, fromText, getAddressDetails,
  validatorToAddress, validatorToScriptHash
} from '@lucid-evolution/lucid';

const blueprint = JSON.parse(readFileSync(new URL('./plutus.json', import.meta.url)));
const code = title => blueprint.validators.find(v => v.title === title).compiledCode;
export const key = wallet => getAddressDetails(wallet.address).paymentCredential.hash;
export const inline = fields => ({ kind: 'inline', value: Data.to(new Constr(0, fields)) });
export const none = new Constr(1, []);
export const action = (index, ...fields) => Data.to(new Constr(index, fields));
export const price = 3_000_000n;
export const funds = { lovelace: price };
export const cycle = { type: 'PlutusV3', script: code('cycle.cycle.spend') };

export function listingFor(seed, merchant, network) {
  const offer = {
    type: 'PlutusV3',
    script: applyParamsToScript(code('offer.offer.mint'), [
      new Constr(0, [seed.txHash, BigInt(seed.outputIndex)]), key(merchant)
    ])
  };
  const policy = validatorToScriptHash(offer);
  const unit = policy + fromText('KadoOffer');
  const listing = validatorToAddress(network, offer);
  const publication = { lovelace: 4_000_000n, [unit]: 1n };
  return { offer, policy, unit, listing, publication };
}

export function publish(lucid, seed, merchant, { offer, unit, listing, publication }) {
  return lucid.newTx().collectFrom([seed]).attach.MintingPolicy(offer)
    .mintAssets({ [unit]: 1n }, action(0, 0n)).addSignerKey(key(merchant))
    .pay.ToContract(listing, inline([price, none, none]), publication);
}

export function twoCycles(lucid, vault, owner, merchant, policy, start, period) {
  const plan = lucid.newTx();
  for (const from of [start, start + period]) {
    plan.pay.ToContract(vault, inline([
      key(owner), key(merchant), policy, price, BigInt(from), BigInt(from + period)
    ]), funds);
  }
  return plan;
}

export function closeOffer(lucid, ref, merchant, { offer, unit }) {
  return lucid.newTx().collectFrom([ref], action(2)).attach.SpendingValidator(offer)
    .mintAssets({ [unit]: -1n }, action(1)).addSignerKey(key(merchant));
}
