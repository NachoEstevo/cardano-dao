import { createHash, randomBytes } from 'node:crypto';
import { decodeCommitment } from './committed.js';

// Domain-separated, per-deposit consent to ONE fixed sandbox exercise.
// The wallet signature covers the datum. The Plutus validator treats it as opaque.
export function editorMandate(owner,start,nonce=randomBytes(16).toString('hex')) {
  const terms=['kado/preprod/asa/v2','KADOEDITOR00001','USD',2000,3000000,owner,start,start+300000,start+600000,nonce];
  return nonce+createHash('sha256').update(JSON.stringify(terms)).digest('hex').slice(0,32);
}

export function editorWindow(input,roles) {
  const t=decodeCommitment(input,roles.owner);
  if(input.outputIndex!==0 || t.operator!==roles.operator || t.attestor!==roles.attestor ||
      t.lovelace!==3000000n || t.deadline!==t.start+600000 ||
      t.mandate!==editorMandate(t.owner,t.start,t.mandate.slice(0,32)))
    throw new Error('The reserve is missing the Editor test permission');
  return {start:t.start,authEnd:t.start+300000,deadline:t.deadline,mandate:t.mandate};
}
