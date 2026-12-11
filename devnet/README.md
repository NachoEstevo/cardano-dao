# Local devnet with Yaci DevKit

<!-- Adapted from cardano-init v0.6.1 (Apache-2.0); modified for Cardao Build. -->

Yaci DevKit starts a private Cardano node, a faucet for test wallets, and Yaci
Store, which serves a Blockfrost-compatible API.

## Install the tools

Use Linux x86-64 or macOS 15 or later on Apple Silicon. Install Node.js 22.12
or later, npm, and `just`. Install Aiken v1.1.24 to build the campaign blueprint.
Install the DevKit version used by CI from any directory.

```sh
npm install -g --ignore-scripts --no-fund --no-audit @bloxbean/yaci-devkit@0.12.0
```

Both recipes use the npm CLI. The first start may download native components.
CI preinstalls and verifies its Linux binaries. [Yaci DevKit npm setup](https://devkit.yaci.xyz/getting-started/npm) · [CI workflow](../.github/workflows/ci.yml)

## Run the ephemeral integration suite

Close any running Yaci DevKit session first. Both recipes use the same local
ports and the CLI state under `~/.yaci-cli`.

Run these commands from the repository root to exercise the campaign protocol.

```sh
just build-on-chain
just test-integration
```

With the blueprint built, `just test` from `devnet/` runs the same integration
recipe. `just test` from the repository root also builds the blueprint and runs
the Aiken, off-chain, and frontend suites.

The integration recipe requires `yaci-devkit`. It waits for the node to produce
blocks, the indexer to catch up, and a faucet top-up to succeed. The smoke test
checks the latest block fields and its CBOR hex. It loads
`blueprint/plutus.json` when present. The recipe passes the loopback indexer
and admin URLs to the off-chain suite. With the campaign blueprint present,
those tests deploy Settings, fund campaigns, sign payments, and exercise refunds
on the temporary chain.

The recipe tears down its devnet on exit, including after test failures. Check
`devnet/.yaci-devnet.log` if startup or a test fails. CI uploads that log when
it is available after a failure. [Integration runner](scripts/devnet-test.sh)

## Keep a local devnet running

From the repository root, build the blueprint and leave the devnet running in
its own terminal.

```sh
just build-on-chain
just -f devnet/Justfile dev
```

From `devnet/`, `just dev` starts the same session. It writes these values into
the repository root's `.env`.

```dotenv
INDEXER_URL=http://localhost:8080/api/v1/
INDEXER_PORT=8080
YACI_ADMIN_URL=http://localhost:10000
```

`INDEXER_URL` selects MeshJS `YaciProvider` in the CLI and the local `/chain`
proxy in Vite. `YACI_ADMIN_URL` points to the faucet. Both use the local chain
without API keys. When `INDEXER_URL` is blank, the CLI uses configured Demeter
or Blockfrost credentials and Vite can fall back to public Koios.

Both launchers enable block CBOR for co-signing. If a client picks another
network, check for an override in the shell or the root `.env.local`.

After Yaci Store starts, run these checks from the repository root in another
terminal.

```sh
CARDANO_INIT_REQUIRE_DEVNET=1 node devnet/integration.test.mjs
just -f off-chain/Justfile status
```

The standalone smoke test uses Node's built-in `fetch`. Setting
`CARDANO_INIT_REQUIRE_DEVNET=1` makes a missing URL or unreachable indexer fail
the check. The CLI should report `devnet (networkId=0)`. Start the app from the
same directory with `just -f frontend/Justfile dev` and look for **Local devnet**.
Run `just -f off-chain/Justfile test` from the repository root to test against
this session.

### Fund a test wallet

Set `DEVNET_ADDRESS` to a disposable wallet's receiving address on this devnet,
then run the following from the repository root. The faucet amount is in ADA.
For Plutus transactions, send a second top-up of 10 ADA to supply a separate
collateral output.

```sh
curl -fsS -H 'Content-Type: application/json' \
  --data "{\"address\":\"${DEVNET_ADDRESS:?Set a local wallet address}\",\"adaAmount\":100}" \
  http://localhost:10000/local-cluster/api/addresses/topup
```

The equivalent MeshJS call is `await provider.addressTopup(address, "100")`.
To deploy locally, set `MNEMONIC` for your disposable wallet and run
`just -f off-chain/Justfile deploy` from the repository root. In the app,
select **Explore**, open **Network settings**, and choose **Contracts**. Paste
the contents of `off-chain/settings.json` into **Deployment record**, then
select **Use these contracts**.

### Stop the session

Press Ctrl-C in the devnet terminal, then run the cleanup recipe from the
repository root.

```sh
just -f devnet/Justfile clean
```

From `devnet/`, the same command is `just clean`. It stops remaining DevKit
processes and clears the published endpoint values in the root `.env`. Clear
any endpoint variables you exported in your shell as well. After a chain reset,
move the old local `off-chain/settings.json` aside before deploying again.
