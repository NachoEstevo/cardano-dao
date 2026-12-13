# Cardo

[Watch Cardo on YouTube](https://youtu.be/4VYPp-2YJIU) · [Launch video (MP4)](docs/cardo-launch.mp4) · [Hosted app and fees](railway/README.md)

Use a personal card or manage an employee budget with a second approver. The trial runs on your computer with simulated money. The card issuer is a separate, optional sandbox.

[Browse the 12 screens](docs/screens.md) or start the full trial below. **Open Cardo** opens the personal area. **For teams** opens the company area.

For a shared rehearsal, follow the [VPS guide](deploy/README.md).
The hosted trial uses the same cards, worker, spending controls and simulated funds.
It stores test accounts in a private PostgreSQL volume.

## Choose one entry point

Run from the repository root. Use Node 22.13 or later and just. The app and contract tests use Aiken 1.1.24. The full trial needs a running Docker Linux engine. The launchers install dependencies from the component lockfiles using `npm ci --ignore-scripts`.

On Windows with PowerShell 7, `pwsh -NoProfile -File cardo/cardo.ps1 present` starts the full trial and `pwsh -NoProfile -File cardo/cardo.ps1 preprod` starts the read-only preview. Both use the same npm scripts as the recipes below and work without just.

| Goal | Command | Result |
| --- | --- | --- |
| Try both types of cards | `just -f cardo/justfile present` | [Landing](http://127.0.0.1:4301/) and [local app](http://localhost:4192/) with PostgreSQL and a Cardano emulator |
| Read Preprod | `just -f cardo/justfile preprod` | Landing and [personal estimate](http://localhost:4194/). No signing or issuer calls |
| Inspect a sample statement offline | `npm --prefix cardo run proof:issuer` | Reconcile a dated sandbox example without keys, network or installed packages |
| Verify the card policy | `just -f cardo/justfile proof-cards` | Aiken tests, signed emulator releases, approval and budget checks |
| Verify earlier contracts | `just -f cardo/justfile proof` | Read-only checks of historical Preprod transactions through Koios |

Start with the [90-second walkthrough](docs/rehearsal.md). For a company, ask a second tester to approve funding. For a personal card, reload after an interrupted top-up and check the original order. Use fictitious data. Type **stop** and wait for the process to exit before switching modes.

The [platform guide](platform/README.md) covers passkeys, saved profiles, roles, receipts, limits and recovery. [Personal sandbox](docs/personal-card.md) explains the separate Lace and IZIPAY flow. Read [what the contracts prove](docs/validator-proof.md) before interpreting a receipt.

## Manual setup and tests

From the repository root with Docker running, run

```sh
cd cardo
npm ci --prefix cardano --ignore-scripts
npm ci --prefix platform --ignore-scripts
npm ci --prefix landing/a-sala-oscura --ignore-scripts
npm --prefix landing/a-sala-oscura run build
node --test platform/dev/preview.test.js
npm run verify -- K51
npm run present
```

K51 builds and checks all three Aiken projects, exercises PostgreSQL, asserts the expected test names, runs the earlier suites and demonstrates conflicting spends in the emulator. It cannot certify an external account or transaction. The separate [Yaci tests](cardano/yaci/README.md) run sequentially on fresh chains. The Cardo build never writes the Cardao Build blueprint or root connection settings.

## Independent earlier tools

These experiments predate the card product. Start them from `cardo/` after the installs and K51 build. Use a clean shell without provider keys. Each process binds to loopback. Stop it with Ctrl+C.

| Tool | Command | Local page |
| --- | --- | --- |
| Subscription controls | `npm start` | [Dashboard](http://127.0.0.1:4178/) |
| Individual reserve | `npm run wallet` | [Reserve tab](http://127.0.0.1:4180/) |
| Subscription checkout | `npm run product` | [Plan](http://127.0.0.1:4182/) |
| Offer and renewal lab | `npm run lab` | [Lab](http://127.0.0.1:4184/lab) and [checkout](http://127.0.0.1:4184/checkout) |
| Shared account and card simulator | `just -f justfile shared` | [Shared balance](http://127.0.0.1:4187/shared) and [renewal controls](http://127.0.0.1:4187/tarjeta) |
| Unified local account | `npm run account` | [Account](http://127.0.0.1:4191/account) |

The first month counts toward subscription duration. A three-month term has two future renewals. These tools have their own storage keys, test merchants and settlement rules. A connected wallet on Preprod can sign test transactions in the individual reserve tools. Inspect only unless you have an authorized test wallet and intend to spend test funds. The default Cardo trial does not invoke these tools.

[Team and scope](../docs/cardo-credits.md) · [Cardo on Preprod](../README.md#cardo-on-preprod) · [Funding policy](cardano/treasury/README.md) · [Landing](landing/a-sala-oscura/README.md)

[Earlier module guide](cardano/README.md) · [Test boundaries](docs/seguridad-pruebas.md) · [Subscription walkthrough](docs/demo-90s.md)
