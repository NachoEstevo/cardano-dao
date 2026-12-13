# Card renewal simulator

After [building the earlier examples](../cardano/README.md#earlier-experiments), run `just -f justfile shared` from `cardo/`. Open [renewal controls](http://127.0.0.1:4187/tarjeta).

Simulate the $20 first payment and save a permission. Try an Editor renewal and then a $21 price. Try a Music request without the matching permission. Advance one month, check the available funds, then stop future Editor charges. Compare the rejected events with the account activity. Restart the demo to discard the fixture.

The [account](../src/card-account.js) and [authorizer](../src/card-asa.js) keep the permission separate from available money. A hold reduces spendable funds. Clearing and release reconcile that hold. One merchant's permission does not grant another merchant access. Repeating a provider event must not post a second debit.

    node --test test/card-account.test.js test/card-demo.test.js

See the [authorization experiment](asa.md) and [shared Cardano balance](saldo-compartido.md). This lab is separate from company cards and the IZIPAY sandbox.
