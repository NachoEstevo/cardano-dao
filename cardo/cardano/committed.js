import { readFileSync } from 'node:fs';
import { Constr, Data, credentialToAddress, getAddressDetails, validatorToAddress, validatorToScriptHash } from '@lucid-evolution/lucid';

const blueprint = JSON.parse(readFileSync(new URL('./contract/plutus.json', import.meta.url)));
const spend = blueprint.validators.find(v => v.title === 'committed.committed.spend');
const script = { type:'PlutusV3', script:spend.compiledCode };
export const committedHash = validatorToScriptHash(script);
if (committedHash !== spend.hash || committedHash !== 'd7c33740c95c472d93e8e7f56d5e722fdf6772b095838265c8e0978b')
  throw new Error('Unexpected V2 build');
export const committedVault = validatorToAddress('Preprod', script);
const enterprise = hash => credentialToAddress('Preprod', {type:'Key',hash});
function key(addr) {
  const { networkId, paymentCredential, type } = getAddressDetails(addr);
  if (networkId !== 0 || paymentCredential?.type !== 'Key' || !['Base','Enterprise'].includes(type))
    throw new Error('A test payment address is required');
  return paymentCredential.hash;
}

function chainTerms({owner,operator,attestor,mandate,start,deadline,lovelace}) {
  const roles = [key(owner),key(operator),key(attestor)];
  if (new Set(roles).size !== 3 || enterprise(roles[1]) !== operator || enterprise(roles[2]) !== attestor ||
      !/^[0-9a-f]{64}$/.test(mandate) || typeof lovelace !== 'bigint' || lovelace <= 0n ||
      ![start,deadline].every(n=>Number.isSafeInteger(n) && n>0 && n%1000===0) ||
      start >= deadline) throw new Error('Invalid commitment');
  const datum = Data.to(new Constr(0,[...roles,mandate,BigInt(start),BigInt(deadline),lovelace]));
  return {owner,operator,attestor,mandate,start,deadline,lovelace,datum};
}

export function committedTerms(input) {
  const {start,authEnd,deadline}=input;
  if (!Number.isSafeInteger(authEnd) || authEnd%1000!==0 || !(start < authEnd && authEnd < deadline))
    throw new Error('Invalid authorization window');
  return {...chainTerms(input),authEnd};
}

// Wallet demo policy. Authorization cutoff is off-chain. Refund uses only the
// deadline from the datum. Never recover an unrelated or ambiguous output.
export function decodeCommitment(utxo,owner) {
  const {fields:[holder,op,att,mandate,start,end,lovelace]} = Data.from(utxo.datum);
  const terms = chainTerms({owner,operator:enterprise(op),attestor:enterprise(att),mandate,
    start:Number(start),deadline:Number(end),lovelace});
  if (key(owner)!==holder || !matches(utxo,terms)) throw new Error('Holder or reserve mismatch');
  return terms;
}

export function matches(input,terms) {
  return input.address===committedVault && input.datum===terms.datum &&
    Object.keys(input.assets).length===1 && input.assets.lovelace===terms.lovelace;
}

export function commitTx(lucid,terms) {
  return lucid.newTx().pay.ToContract(committedVault,{kind:'inline',value:terms.datum},{lovelace:terms.lovelace});
}

export function useTx(lucid,input,terms,action,from,until) {
  if (!matches(input,terms) || !['Reclaim','Collect'].includes(action)) throw new Error('Invalid spend');
  const collect = action==='Collect';
  const recipient = collect ? terms.operator : terms.owner;
  const tx = lucid.newTx().collectFrom([input],Data.to(new Constr(collect ? 0 : 1,[])))
    .attach.SpendingValidator(script).addSignerKey(key(recipient)).validFrom(from).validTo(until)
    .pay.ToAddress(recipient,{lovelace:terms.lovelace});
  return collect ? tx.addSignerKey(key(terms.attestor)) : tx;
}
