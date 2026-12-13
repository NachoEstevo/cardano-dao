# Cardo on a local Cardano node

The card runner uses the pinned [Yaci DevKit 0.12.0](https://github.com/bloxbean/yaci-devkit/releases/tag/v0.12.0) image, a local block producer, Yaci Store and the local faucet. Only the disposable chain receives transactions. Keep these tests separate from Preprod and the Cardao Build devnet.

## Run the funding test on Windows

Install Node 22.13 or later, Aiken 1.1.24, PowerShell 7 and just. Start Docker Desktop in Linux mode with the `desktop-linux` context. Leave ports 18000 and 18080 free. The first run downloads the pinned image. Start from the repository root.

```powershell
cd cardo
npm ci --prefix cardano --ignore-scripts
npm ci --prefix platform --ignore-scripts
just -f justfile yaci-cards
```

The script starts a fresh chain and stops its own container on exit. It checks node and indexer progress and a Plutus V3 cost model before running the [test](../../platform/dev/yaci.js). A successful personal run observes two separate releases, rejects a mismatched order and deadline, checks the recovery outputs, then reconciles a simulated card purchase. The separate company scenario uses two signers and rejects an over-budget or paused release. The private keys and funding transactions are disposable. Never reuse the faucet or publish its logs.

## Inspect in the browser

With the same prerequisites run these commands from `cardo/` after the funding test exits.

```powershell
npm ci --prefix landing/a-sala-oscura --ignore-scripts
just -f justfile yaci-present
```

Follow the [walkthrough](../../docs/rehearsal.md). Open the card top-up, expand **Cardano · Yaci** and select **Verify payment**. The observer reads the order, deadline and outputs. It cannot credit the card. Monthly company previews still run on the emulator. Type **stop** to shut down the app and wait for Docker to release the ports.

## Earlier local examples

From `cardo/` run `just -f justfile yaci` after the Cardano install. The script builds the earlier contracts, starts a disposable chain and verifies the offer and renewal, shared balance, competing authorizations and unified account. Only one of the two competing transactions may consume the original input.

When that chain exits, `just -f justfile yaci-ui` opens the interactive lab on [port 4185](http://127.0.0.1:4185/lab). Keep provider credentials out of the lab environment. Wait for node time and confirmation. Stop the server before switching tests. The root Cardao Build suite, earlier examples and card node checks must run one at a time.
