import assert from 'node:assert/strict';
import test from 'node:test';
import { CML, Emulator, Lucid, generateEmulatorAccountFromPrivateKey as account, utxoToCore } from '@lucid-evolution/lucid';
import { assembleOwner, selectOwner } from './wallet.js';
import { connectLace } from '../../web/shared-wallet.js';

test('CIP-30 rechaza un segundo testigo incluso si el primero firma el cuerpo correcto', async () => {
  const owner = account({ lovelace: 20_000_000n });
  const other = account({});
  const provider = new Emulator([owner]);
  const lucid = await Lucid(provider, 'Preprod');
  lucid.selectWallet.fromAddress(owner.address, await provider.getUtxos(owner.address));
  const unsigned = await lucid.newTx().pay.ToAddress(other.address, { lovelace: 2_000_000n }).complete();
  const hash = unsigned.toHash();
  const bodyHash = CML.TransactionHash.from_hex(hash);
  const signatures = CML.VkeywitnessList.new();
  for (const signer of [owner, other])
    signatures.add(CML.make_vkey_witness(bodyHash, CML.PrivateKey.from_bech32(signer.privateKey)));
  const witness = CML.TransactionWitnessSet.new();
  witness.set_vkeywitnesses(signatures);
  assert.throws(() => assembleOwner({ cbor: unsigned.toCBOR(), owner: owner.address }, hash, witness.to_cbor_hex()),
    /A payment signature is required/);
});

test('el saldo confirmado no se usa como ADA puro si la salida viva incluye tokens', async () => {
  const asset = 'a1'.repeat(28) + '01';
  const owner = account({ lovelace: 20_000_000n, [asset]: 1n });
  const provider = new Emulator([owner]);
  const [live] = await provider.getUtxos(owner.address);
  const cip30 = utxoToCore({ ...live, assets: { lovelace: live.assets.lovelace } }).to_cbor_hex();
  const lucid = await Lucid(provider, 'Preprod');
  const addressHex = CML.Address.from_bech32(owner.address).to_hex();
  await assert.rejects(selectOwner(lucid, provider, { addressHex, utxos: [cip30] }), /18 tADA in confirmed ADA-only outputs/);
  assert.equal(lucid.wallet(), undefined);
});

const base = (payment, stake) => '00' + payment.repeat(28) + stake.repeat(28);

function mockLace(t, methods) {
  const lace = {
    supportedExtensions: [{ cip: 142 }],
    async enable(options) {
      assert.deepEqual(options, { extensions: [{ cip: 142 }] });
      return { getNetworkId: async () => 0, ...methods };
    }
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { cardano: { lace } } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete globalThis.window;
  });
}

test('Lace rechaza un cambio a Preview durante la firma', async t => {
  let magic = 1;
  const address = base('a1', 'b2');
  mockLace(t, {
    cip142: { getNetworkMagic: async () => magic },
    getChangeAddress: async () => address,
    async signTx(cbor, partial) {
      assert.equal(cbor, 'aa');
      assert.equal(partial, true);
      magic = 2;
      return 'bb';
    }
  });
  const wallet = await connectLace();
  await assert.rejects(wallet.sign('aa'), /Preview/);
});

test('Lace descarta las salidas si cambia de cuenta mientras las consulta', async t => {
  let address = base('a1', 'b2');
  mockLace(t, {
    cip142: { getNetworkMagic: async () => 1 },
    getChangeAddress: async () => address,
    async getUtxos() {
      address = base('c3', 'd4');
      return ['aa'];
    }
  });
  const wallet = await connectLace();
  await assert.rejects(wallet.inputs(), /The account changed/);
});
