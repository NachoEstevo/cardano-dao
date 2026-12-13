# Shared balance

[Build the earlier contracts](../cardano/README.md#earlier-experiments), then run `just -f justfile shared` from `cardo/`. Open [the local shared account](http://127.0.0.1:4187/shared). Use disposable accounts and keep the session link and recovery record private.

Switch between the owner and two merchants. Open an account, grant permission, authorize a payment and compare available funds with the outstanding hold. Capture it once. Try a second request, revoke future access and inspect the remaining balance. Closing a pool does not cancel a separate hold. An expired hold can be [reclaimed](recover-shared-balance.md).

The [pool](../cardano/lab/validators/shared_pool.ak) binds the account to the opening input and owner. A [hold](../cardano/lab/validators/shared_hold.ak) separates a pending merchant payment. When two transactions compete for one UTxO, only one may spend it. Check the first result, refresh the state and rebuild only if a new operation is intended.

    node --test "cardano/shared/*.test.mjs"
    node cardano/shared/race.mjs emulator

The local chain can also [execute the race](../cardano/yaci/README.md). [Historical Preprod evidence](validator-proof.md) covers different, earlier transactions. [Reference fees](fees.md) are emulator measurements. The optional Preprod setup, merchant and rehearsal scripts can create accounts and spend test funds. They are outside this local walkthrough.
