# Test boundaries

| Component | What the local checks can establish | Separate dependency |
| --- | --- | --- |
| [Company trial](../platform/README.md) | Tenant isolation, permissions, approvals, ledger invariants and recovery | Real access devices and operational controls |
| [Funding policy](validator-proof.md) | Required signers, continuing state, ceiling and payment binding | Public deployment and economic settlement |
| [Personal flow](personal-card.md) | Fee calculation, event authentication, duplicate protection and interrupted-order handling | Current account tariff, wallet signature and issuer confirmation |
| [Subscriptions](permisos.md) | Merchant limits, expiration and unique decisions | External merchant and issuer behavior |
| [Shared balance](saldo-compartido.md) | Competing spends, authority, deadline and recovery | Available testnet outputs and inclusion |

After the [locked installs](../README.md#manual-setup-and-tests), run `npm run verify -- K51` from `cardo/`. Run the Yaci suites separately. The local app needs a clean shell. Use generated fixtures, loopback ports and disposable databases. Never put real card data into a test. Keep a saved profile on a private machine.

The trials are single-machine tools. Keep callback URLs, session links, local journals, signed payloads and recovery files private. Never expose a dev server to receive a webhook. Check HMAC over the original bytes before parsing an event and record the event ID only after authentication. If a provider times out, look up the original order. Stop for manual reconciliation if the result remains unknown.

There is no production approval or independent security audit. Mainnet, real issuer activity and automated retries of uncertain payments have no role in the walkthrough.
