# Price and renewal lab

Run `just -f justfile frontend` from `cardo/` after [installing the Cardano dependencies](../README.md#earlier-experiments). Open [the emulator](http://127.0.0.1:4184/lab) or [the checkout](http://127.0.0.1:4184/checkout). The emulator uses disposable test accounts. Use a shell without issuer or wallet keys.

## Try two sessions

1. Reserve two 3 tADA renewals. Try paying a different recipient. After rejection, cancel the second renewal and let the merchant collect the first. Excluding fees, 3 tADA should be returned and 3 paid. Reload to inspect the same session.
2. Start a fresh emulator session. Fund both cycles, collect the first and change the price by one lovelace. Advance the clock. The existing consent no longer matches. After expiry, reclaim the second reserve. Price changes in either direction need fresh consent.

The [offer](validators/offer.ak) uses ContractsLibrary Settings to identify the merchant's reference and separate a price proposal from its application. The [cycle](validators/cycle.ak) checks the published reference, recipient, amount and time window at collection. The [tests](offer.test.mjs) also exercise an early price update and a future cycle.

Run `node --test "cardano/lab/*.test.mjs"` after building. For [Yaci](../yaci/README.md) use the node's clock. Confirm an outstanding hash before retrying. Keep the same tab. A server restart discards the emulator state.

[Node SDK](../../docs/sdk.md) · [Lace](../../docs/lace-directo.md) · [Earlier Preprod evidence](../../docs/validator-proof.md)
