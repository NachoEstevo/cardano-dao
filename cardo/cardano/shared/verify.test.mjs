import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { verifyProof } from './verify.js';

const proof = JSON.parse(await readFile(new URL('./proof.json', import.meta.url), 'utf8'));

test('el verificador consulta los hashes en el orden real de los dos gastos independientes', async () => {
  const alternate = [...proof];
  [alternate[6], alternate[7]] = [alternate[7], alternate[6]];
  const bothPaid = [...alternate.slice(0, 8), { ...alternate[9], action: 'capture:1-0' }, alternate[8]];
  for (const steps of [proof, alternate, bothPaid]) {
    const stop = new Error('fin de la consulta simulada');
    await assert.rejects(verifyProof(steps, async (route, payload) => {
      assert.equal(route, 'tx_cbor');
      assert.deepEqual(payload._tx_hashes, steps.map(step => step.hash));
      throw stop;
    }), error => error === stop);
  }
});

test('una acción duplicada, un hash repetido o una revocación posterior al cobro invalidan el ensayo', async () => {
  const invalid = [
    proof.with(6, proof[7]),
    proof.with(6, { ...proof[6], hash: proof[7].hash }),
    proof.with(5, proof[6]).with(6, proof[5]),
    proof.with(8, { ...proof[8], action: 'capture:1-0' })
  ];
  for (const steps of invalid) {
    let queried = false;
    await assert.rejects(verifyProof(steps, async () => { queried = true; }), assert.AssertionError);
    assert.equal(queried, false);
  }
});
