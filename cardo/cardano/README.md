# Cardano modules

The [card funding policy](treasury/README.md) controls a personal or company treasury. Its Aiken blueprint stays in `treasury/`. Lucid builds the transactions. The separate [Cardao Build recipe](../../on-chain/Justfile) generates `blueprint/plutus.json` for the MeshJS application.

## Earlier experiments

Run the commands below from `cardo/`. Use Node 22.13 or later, Aiken 1.1.24 and just. These examples do not issue cards. Keep the local pages and their session links private.

```sh
npm ci --prefix cardano --ignore-scripts
just -f justfile build-labs
node --test cardano/emulator.mjs cardano/committed.test.mjs
```

| Experiment | Design and test |
| --- | --- |
| [Subscription controls](../docs/permisos.md) | Decide whether the merchant may renew, using a period, cap and prior decisions. |
| [Checkout](PRODUCTO.md) | Match a first payment to selected renewal terms. |
| [Committed reserves](V2.md) | Bind one payment to two distinct authorities and a deadline. |
| [Offer and cycle](lab/README.md) | Require the approved merchant price at collection. [SDK example](../docs/sdk.md) |
| [Shared spending](../docs/saldo-compartido.md) | Reserve a payment from a common balance. [Fees](../docs/fees.md) and [recovery](../docs/recover-shared-balance.md) |
| [Unified account](../docs/unified.md) | Reconcile simulated card spending to one batch and inspect a direct transfer. |
| [Independent issuer lab](../docs/cuenta-tarjeta.md) | Compare authorization with clearing. [Signed responses](../docs/asa.md) |

### Reserve V1

Each [reserve](contract/validators/reserve.ak) is an individual UTxO. An operator can collect exactly its specified ADA during the allowed window. The owner's reclaim branch allows early cancellation. Two requests for the same output can race. Only a confirmed spend determines the result. The opaque mandate links the output to a local record. It cannot prove an external charge.

`npm run wallet` opens the local reserve example on [port 4180](http://127.0.0.1:4180/). Use the emulator tests for a credential-free review. Live test wallets incur testnet fees. Read the [security boundaries](../docs/seguridad-pruebas.md) before connecting a wallet.

For network evidence follow [the read-only verifier](../docs/validator-proof.md#read-historical-preprod-receipts). It checks historical UTxOs independently of current balances. Never fund an address from an example.
