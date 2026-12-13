# Subscription checkout

This earlier plan builder is independent of the card app. After [building the two lab contracts](README.md#earlier-experiments), run `npm run product` from `cardo/` with no provider keys. Open [the plan](http://127.0.0.1:4182/plan).

1. Choose the service, monthly cap and duration. The initial purchase counts as the first month. A three-month term has only two future renewals.
2. Inspect the first payment separately. The merchant, currency and amount must match the plan. The local simulation does not pay that merchant.
3. Review the proposed reserves, time windows and wallet fees. Leave signing to the holder. In the [emulator](lab/README.md) try a price increase and an early cancellation without connecting a wallet.
4. Reload the same tab. Check the existing plan, receipt and transaction hash before taking any action on an interrupted request.

The [first-payment adapter](../src/first-payment.js) records the issuer side. The [status reader](plan-status.js) follows the outputs. A recorded permission, a signed transaction and a settled charge are separate events. A cancellation cannot reverse a completed purchase.

From `cardo/` run `node --test test/first-payment.test.js test/checkout.test.js cardano/plan-status.test.mjs cardano/product-sign.test.mjs`. See also [committed reserves](V2.md) and [direct wallet exercise](../docs/lace-directo.md).
