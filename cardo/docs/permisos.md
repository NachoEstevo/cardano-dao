# Renewal permissions

From `cardo/` run `npm start` and open [the subscription dashboard](http://127.0.0.1:4178/). Choose a demo service, cap and duration. The first payment counts toward the duration. Test the next month, a price above the cap and a stopped plan. A refused renewal should leave the available balance unchanged.

The [rules](../src/permissions.js) and [local store](../src/permission-store.js) identify a service by merchant and card. They check time, amount, prior approval and cancellation. A valid request can consume the permission for its period. Retry the original request identifier to recover its recorded decision. A new identifier is a new request.

These permissions describe the local simulator. They cannot cancel a merchant contract or control a separate card. Compare the [authorization stream](asa.md) and [direct Cardano lab](../cardano/lab/README.md).

    node --test test/permissions.test.js test/permission-store.test.js test/studio.test.js
