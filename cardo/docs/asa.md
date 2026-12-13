# Earlier authorization stream experiment

The separate [Lithic sandbox adapter](../src/lithic.js) models a card authorization callback. It is independent of the [personal IZIPAY sandbox](personal-card.md). Local tests use synthetic data and do not register a responder.

From `cardo/` run

    node --test test/asa.test.js test/asa-clearing.test.js test/committed-asa.test.js

The [receiver](../src/asa.js) checks the signed request and obtains an authorization decision. [Clearing](../src/asa-clearing.js) reconciles the subsequent event with the original request. A successful authorization alone cannot establish final settlement. Check the recorded decision after a lost response. Never create a replacement request just to clear a timeout.

The optional external runner would create a temporary endpoint and alter a sandbox responder. It needs the test account owner's permission, separate tunnel authorization and a private process. Leave it disabled for judging. Never share a callback URL, body, credential or issuer identifier.
