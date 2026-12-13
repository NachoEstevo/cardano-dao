# Recover a shared balance without the application server

This is for existing authorized **Preprod test accounts**. A saved recovery record has the owner address, public opening seed outpoint, latest account outpoint and hold references. Each outpoint has the form `hash#index`. The seed here is a transaction input. Never enter a wallet recovery phrase.

For a local rehearsal, [build the lab](../cardano/README.md#earlier-experiments) and run `node --test cardano/shared/recovery.test.mjs` from `cardo/`.

## Inspect the original output

Check that the backup points to the latest unspent output. Compare the owner, seed, amount and deadline. A spent reference cannot be reclaimed. Under [the recovery tool](../cardano/shared/recovery.js), `close` returns the available account balance and its minimum ADA. An outstanding hold has its own reference. After the hold expires and a block reaches the deadline, `reclaim` can return it separately.

For an authorized inspection these commands prepare unsigned proposals. Keep the result private and outside the checkout.

    node cardano/shared/recovery.js close HOLDER_ADDRESS "SEED#INDEX" "ACCOUNT#INDEX"
    node cardano/shared/recovery.js reclaim HOLDER_ADDRESS "SEED#INDEX" "HOLD#INDEX"

Before signing, the holder must verify the exact transaction, network, fees, addresses and return amount. The optional `assemble` mode checks the holder's witness against the saved proposal and produces signed bytes. It does not submit them. Treat signed bytes like a payment authorization. After an interrupted submission, look up the same hash. Never send a second payment to resolve an unknown result.
