# Direct subscription payments with Lace

This earlier Preprod exercise reserves two future cycles for a test merchant. The [personal card guide](personal-card.md) describes a different flow with a test self-payment.

For a read-only review start the [lab](../cardano/lab/README.md), then open [the wallet guide](http://127.0.0.1:4184/lace). Reproduce the contract checks without a wallet using `node --test cardano/lab/lace.test.mjs` from `cardo/`. The [historical receipts](validator-proof.md#read-historical-preprod-receipts) require no signature.

The optional Windows merchant process uses `just -f justfile lace` from `cardo/`. It reads an existing protected test merchant key or a dedicated process variable. It can authorize test transactions. It is outside the default trial. Use it only with explicit authorization and disposable Preprod accounts.

Review the network, offer, merchant, input references, change address, two outputs, fee and expiry. Only the holder should sign in Lace. A generic testnet flag alone does not identify Preprod. Keep recovery links private. If submission is uncertain, inspect the original hash before doing anything else. Never replace an uncertain payment with a newly signed one.
