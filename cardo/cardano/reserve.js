import { readFileSync } from 'node:fs';
import { CML, Constr, Data, credentialToAddress, getAddressDetails, validatorToAddress, validatorToScriptHash } from '@lucid-evolution/lucid';
import { renewalWindow } from '../src/permissions.js';

const blueprint = JSON.parse(readFileSync(new URL('./contract/plutus.json', import.meta.url)));
const spend = blueprint.validators.find(v => v.title === 'reserve.reserve.spend');
const script = { type: 'PlutusV3', script: spend.compiledCode };
export const scriptHash = validatorToScriptHash(script);
if (scriptHash !== spend.hash) throw new Error('The contract hash does not match the blueprint');
export const vault = validatorToAddress('Preprod', script);

export function address(key) {
  const hash = CML.PrivateKey.from_bech32(key).to_public().hash().to_hex();
  return credentialToAddress('Preprod', { type: 'Key', hash });
}
const pkh = addr => getAddressDetails(addr).paymentCredential.hash;

export function terms(permission, cycle, { owner, operator, mandate, lovelace }) {
  if (owner === operator || !/^[a-f0-9]{64}$/.test(mandate) ||
      typeof lovelace !== 'bigint' || lovelace <= 0n) throw new Error('Invalid terms');
  for (const addr of [owner, operator]) {
    if (credentialToAddress('Preprod', { type:'Key', hash:pkh(addr) }) !== addr)
      throw new Error('Testnet enterprise addresses are required');
  }
  const window = renewalWindow(permission, cycle);
  const start = Date.parse(window.start);
  const end = Date.parse(window.end);
  const datum = Data.to(new Constr(0, [pkh(owner), pkh(operator), mandate, BigInt(start), BigInt(end), lovelace]));
  return { owner, operator, mandate, cycle, lovelace, start, end, datum };
}

export function fundingTx(lucid, reserves) {
  if (!reserves.length || new Set(reserves.map(r => r.cycle)).size !== reserves.length)
    throw new Error('One output is required per cycle');
  const tx = lucid.newTx();
  for (const r of reserves) {
    if (r.owner !== reserves[0].owner || r.operator !== reserves[0].operator || r.mandate !== reserves[0].mandate)
      throw new Error('No mezclar permisos');
    tx.pay.ToContract(vault, { kind: 'inline', value: r.datum }, { lovelace: r.lovelace });
  }
  return tx;
}

export function confirmedOutput(utxos, hash, reserve) {
  const matches = utxos.filter(u => u.txHash === hash && u.address === vault &&
    u.datum === reserve.datum && u.assets.lovelace === reserve.lovelace &&
    Object.keys(u.assets).length === 1);
  if (matches.length !== 1) throw new Error('Missing or ambiguous reserve or incorrect amount');
  return matches[0];
}

export function spendTx(lucid, input, reserve, action, from, until) {
  if (!['Collect','Reclaim'].includes(action)) throw new Error('Invalid action');
  const collect = action === 'Collect';
  const recipient = collect ? reserve.operator : reserve.owner;
  return lucid.newTx().collectFrom([input], Data.to(new Constr(collect ? 0 : 1, [])))
    .attach.SpendingValidator(script).addSignerKey(pkh(recipient))
    .validFrom(from).validTo(until).pay.ToAddress(recipient, { lovelace: reserve.lovelace });
}

export function assertOrder(order, input, reserve) {
  if (!order || order.txHash !== input.txHash || order.outputIndex !== input.outputIndex ||
    reserve.cycle !== order.cycle || reserve.mandate !== order.mandate ||
    reserve.lovelace !== order.lovelace || input.datum !== reserve.datum)
    throw new Error('The order does not match the reserve');
}
