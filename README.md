# Cardao Build

[![CI](https://github.com/NachoEstevo/cardano-dao/actions/workflows/ci.yml/badge.svg)](https://github.com/NachoEstevo/cardano-dao/actions/workflows/ci.yml)

Cardao Build lets Cardano communities pool ada to fund shared software. Named
approvers release funds to the developer one milestone at a time. If funding
closes below the goal or a milestone expires unpaid, anyone can submit one
transaction that returns every contributor's unspent share.

Use test ada on Cardano Preprod.

## Try it on Preprod

The public Preprod deployment is pending. You can explore the worked example
in the local app without a wallet. On-chain actions require a live deployment.

Use Linux or WSL2 with Git, Node.js 22.12 or later, npm,
[just](https://just.systems) 1.37 or later, and
[Aiken v1.1.24](https://github.com/aiken-lang/aiken/releases/tag/v1.1.24)
(`aikup install v1.1.24`).

```sh
git clone https://github.com/NachoEstevo/cardano-dao.git
cd cardano-dao
just build
just -f frontend/Justfile dev
```

Open the local URL printed by Vite (usually `http://localhost:5173`) and select
**See worked example**.

The app uses public Koios by default. To use your own Preprod provider, set
either `DEMETER_API_KEY` or `BLOCKFROST_API_KEY` in the git-ignored `.env.local`
at the repository root before starting the app. The local server reads the key.

### Connect Eternl to the app

In the Eternl browser extension, choose **Pre-Production Testnet** under
**Settings → App Settings → Network** and activate your test account.
[Eternl network settings](https://wiki.eternl.io/using-eternl/settings/app-settings)

Open the Vite URL in a regular tab in the same browser. In Cardao Build, choose
**Connect wallet → Eternl** and approve the site's CIP-30 connection in the
extension. [Eternl extension connections](https://wiki.eternl.io/using-eternl/dapp-connection-options)

### Contribute and get a refund

The practice run needs creation to be open and a minimum quorum of one. With
a single payment key, the preset fills a separate test address as the developer.
Your Preprod browser wallet still contributes and receives the refund. Fund it
with 10 tADA for the contribution plus the reserve shown by the form, network
fees, and collateral. Select **Preprod** and enter your wallet's receive address
at the [Cardano testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet).

1. Select **Connect wallet**, then **Create** and **Fill practice campaign**.
   Review the reserve and both deadlines before selecting **Sign and create campaign**.
2. After creation confirms, select **Open campaign**. Enter **5 units** and
   select **Contribute 10 tADA** before the funding deadline. Sign and wait
   until all five units are sold.
3. Leave the milestone unpaid. When its deadline passes (about 20 minutes after
   filling the form), select **Refresh on-chain state**, the round arrow over
   the picture, then **Refund 10 tADA**. After **Campaign refunded**, check that
   the closing transaction returned 10 tADA to the contribution address and the
   reserve to the sponsor. The submitting wallet pays the network fee.

Each practice run creates a separate campaign. Refunding a campaign closes it
for everyone and removes it from the list of live campaigns.

## How funds move

- The sponsor sets a funding goal, 1 to 4 milestones, and a quorum drawn from
  1 to 5 approvers. Those terms stay fixed once the campaign opens.
- Contributors buy units until the funding deadline. A quorum of approvers
  can pay each milestone after the goal is reached and before that milestone's
  deadline.
- After a missed funding deadline or the next unpaid milestone deadline, a
  refund pays every contributor for the unpaid milestones in proportion to
  their units. Closing returns the reserve to the sponsor.

For example, Ana puts in 250 tADA and Bruno puts in 750 tADA. A quorum releases
300 tADA for the first milestone (294 to the developer and 6 in protocol fees).
If the second milestone expires unpaid, the refund sends 175 tADA to Ana and
525 tADA to Bruno. See the [campaign specification](spec/campaign.md).

## Build and test

`just build` generates `blueprint/plutus.json`, builds the off-chain library,
and bundles the app. Install [Yaci DevKit 0.12.0](https://github.com/bloxbean/yaci-devkit/releases/tag/v0.12.0)
for the integration suite. The [CI workflow](.github/workflows/ci.yml) pins the
Linux x86-64 toolchain and shows how to install it.

```sh
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

The tests cover the Aiken validator and transaction budgets, off-chain builders
and signatures, frontend behavior, and transactions on an ephemeral devnet.
`CARDANO_INIT_REQUIRE_DEVNET=1` makes an unavailable devnet fail the run.
A cold run may spend extra time downloading devnet components.

## Sign a deployment with Eternl (optional)

Use a Preprod address from your Eternl account with two separate outputs
containing only test ada at that address. The helper uses public Koios.

```bash
just build-on-chain
read -r -p "Funded Eternl Preprod address: " OWNER_ADDRESS
OUTPUT_DIR="$HOME/cardao-preprod"
mkdir -p "$OUTPUT_DIR"
just -f off-chain/Justfile prepare-eternl "$OWNER_ADDRESS" "$OUTPUT_DIR"
```

The helper writes unsigned transaction hex to `settings.cbor` in `$OUTPUT_DIR`
and shows the transaction ID and amounts. In Eternl, open
**Send → Transaction options** and paste the hex into the import option.
Compare the transaction ID, output #0 address and deposit, fee, change back to
your address, and any collateral with the helper's summary. Then sign and
submit with the same account.
[Eternl transaction import](https://wiki.eternl.io/eternl-updates-release-notes)

After it confirms, repeat the last command with the same address and directory
to get `campaign-reference.cbor`. The deposit for publishing the reference
script stays locked at the campaign address. The helper shows the exact
deposit before signing. It was about 26 tADA in the local devnet rehearsal.
Import, review, sign, and submit the reference transaction the same way.
After it confirms, repeat the command to verify both transactions and write
`settings.json`.

## Contract guarantees and trust

The validator fixes payment and refund addresses and requires the exact
campaign token. A transaction spends one campaign at a time. A due refund
requires no approver signatures and returns the unpaid balance for every
contributor in one transaction.

- Approvers decide whether the work is delivered. A quorum can approve poor
  work or agree to a refund before the deadline, even after delivery.
- Every action requires a submitted transaction. Simultaneous transactions for
  the same campaign compete for its current output.

## What we built and reused

The [root commit](https://github.com/NachoEstevo/cardano-dao/commit/7591688a7c2d3015789864d103da8a0ce448c7f2)
is the unmodified scaffold generated by `cardano-init v0.6.1` (Apache-2.0).
Adapted scaffold files outside `on-chain/` carry modification notices per
Apache-2.0 Section 4(b). Each third-party component below remains under its
listed upstream license.

| Component | Origin | Role |
|---|---|---|
| Campaign protocol, CLI, and app | Cardao Build | [Validator](on-chain/validators/campaign.ak), [campaign builders and CLI](off-chain/), and [wallet app](frontend/) |
| Project scaffold | [cardano-init v0.6.1](https://github.com/input-output-hk/cardano-init/blob/v0.6.1/LICENSE), Apache-2.0 | Root tasks, `.env` and blueprint interface, `devnet/` harness, and adapted `off-chain/` scaffold |
| On-chain compiler and stdlib | [Aiken v1.1.24](https://github.com/aiken-lang/aiken/blob/v1.1.24/LICENSE) and [aiken-lang/stdlib v4.0.0](https://github.com/aiken-lang/stdlib/blob/v4.0.0/LICENSE), Apache-2.0 | Plutus V3 validator compilation and standard library |
| Settings | [ContractsLibrary Aiken v0.1.0](https://github.com/input-output-hk/contracts-library-aiken/blob/v0.1.0/LICENSE) and [MeshJS bindings v0.2.0](https://www.npmjs.com/package/@contracts-library/meshjs/v/0.2.0), Apache-2.0 | Rules for new campaigns |
| Cardano SDK | [MeshJS core v2.0.1](https://www.npmjs.com/package/@meshsdk/core/v/2.0.1), Apache-2.0 | Transactions and CIP-30 wallets |
| Budget test CBOR | [@harmoniclabs/cbor v1.6.0](https://www.npmjs.com/package/@harmoniclabs/cbor/v/1.6.0), Apache-2.0 | CBOR transaction encoding in `on-chain/tests/budget/` |
| Frontend and TypeScript tooling | [React 19.3.1](https://www.npmjs.com/package/react/v/19.3.1), [Vite 8.4.2](https://www.npmjs.com/package/vite/v/8.4.2), `@vitejs/plugin-react` 6.3.1, [Vitest](https://www.npmjs.com/package/vitest/v/5.1.2) (5.1.2 / 2.1.9), `tsx` 4.23.15, and Node browser polyfills (`buffer`, `events`, `process`, `readable-stream`), MIT; TypeScript (7.0.2 / 5.9.3), Apache-2.0; `dotenv` 16.6.1, BSD-2-Clause | Web UI, bundling, tests, and CLI runtime |
| Local chain and CI toolchain | [Yaci DevKit v0.12.0](https://github.com/bloxbean/yaci-devkit/blob/v0.12.0/LICENSE), [yaci-store 2.0.7](https://github.com/bloxbean/yaci-store/blob/rel-native-2.0.7/LICENSE), [yano 0.1.0-pre17](https://github.com/bloxbean/yano/blob/v0.1.0-pre17/LICENSE), and GitHub `actions/*` (`checkout`, `setup-node`, `cache`, `upload-artifact`), MIT; [cardano-node 11.0.1](https://github.com/IntersectMBO/cardano-node/blob/11.0.1/LICENSE), Apache-2.0; [ogmios 7.0.0](https://github.com/CardanoSolutions/ogmios/blob/v7.0.0/LICENSE), MPL-2.0; [just 1.59.0](https://github.com/casey/just/blob/1.59.0/LICENSE), CC0-1.0 | Task runner and ephemeral devnet integration tests |

ContractsLibrary Settings controls whether creation is open, the minimum
quorum, the contributor limit (capped at 50), and the fee rate and recipient.
One owner key proposes a change and applies it after its waiting period. Only
creation reads Settings.

ContractsLibrary DAO runs proposal votes, while SmartWallet uses signer and
delegate approval for spending. Cardao Build uses a dedicated validator to
enforce fixed campaign payouts and allow anyone to submit a due refund.

## Business

The default protocol fee is 2% of approved milestone payouts. The validator
caps the rate at 5% and waives any fee below 2 ada. At 2%, payouts below 100 ada
carry zero protocol fee. Creation and refunds also carry zero protocol fee.
See the [pitch](pitch.pdf) for the customers we want to reach and the payout
volume needed to cover costs.

## Contributors

- [@NachoEstevo](https://github.com/NachoEstevo)
- [@MauroProto](https://github.com/MauroProto)
