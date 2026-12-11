# Cardao Build

[![CI](https://github.com/NachoEstevo/cardano-dao/actions/workflows/ci.yml/badge.svg)](https://github.com/NachoEstevo/cardano-dao/actions/workflows/ci.yml)

Cardao Build lets a Cardano community fund software one milestone at a time.
Contributors buy units in a campaign. Named approvers authorize payments to the
developer as work is delivered. If the funding deadline passes before all
units sell, or a funded milestone expires unpaid, anyone can return every
contributor's unspent share in one transaction.

**Try the confirmed Preprod campaign.** Open the receipt to see who contributed,
what the contract returned and which transaction closed it. Anyone can read it
without a wallet. [Campaign receipt](https://rally-cardano-preprod.vercel.app/#/campaign/0a96a37aa87959c16281025ab3b15645f52f8a14036c3d384d903f9348346067) · [Four-wallet verification](docs/four-wallet-preprod.md) · [Deployment registry](off-chain/src/deployments.ts)

[Use the app](docs/using-the-app.md) · [Operate Preprod](docs/preprod.md) · [Campaign specification](spec/campaign.md) · [Project pitch (PDF)](pitch.pdf)

## Run the app locally

Use Linux or WSL2 with Git, npm, Node.js 22.12 or later, Aiken v1.1.24 and
`just` 1.37 or later. The CI workflow includes the pinned Linux toolchain.
[Aiken download](https://github.com/aiken-lang/aiken/releases/tag/v1.1.24) · [Install just](https://just.systems/man/en/installation.html) · [CI setup](.github/workflows/ci.yml)

```sh
git clone https://github.com/NachoEstevo/cardano-dao.git
cd cardano-dao
just build
just -f frontend/Justfile dev
```

Open the local URL that Vite prints and select **See worked example**. Under
**Follow the money**, switch between **Milestone 2 missed** and **All delivered**
to see how the payments and refunds change. The app uses public Koios by
default on Preprod. To connect Eternl or Lace, find your campaigns in
**Dashboard** or follow a practice campaign, see the [wallet guide](docs/using-the-app.md).

## How a campaign pays out

Ana puts in 250 tADA and Bruno puts in 750 tADA. The first milestone pays
300 tADA. At the campaign's 2% fee, the developer receives 294 tADA and the
protocol receives 6 tADA. If the second milestone expires unpaid, the remaining
700 tADA goes back to Ana and Bruno in proportion to their units.

![The app shows the 1,000 tADA example after one paid milestone. Ana gets back 175 tADA and Bruno gets back 525 tADA.](docs/images/worked-example.png)

| Stage | Who acts | What happens to the funds |
| --- | --- | --- |
| Creation | The sponsor sets the terms and supplies a reserve. | The contract fixes the goal, deadlines, developer, approvers and fee for the life of the campaign. |
| Funding | Contributors buy units before the funding deadline. | Each position records its units and refund address. Contributions stay at the campaign address. |
| Payment | Once all units sell, the required number of approvers sign for the next milestone before its deadline. | The contract pays the developer and any protocol fee. The final payment also returns the reserve to the sponsor. |
| Refund | Anyone can submit a due refund. A quorum of approvers can authorize an early one. | One transaction returns each position's share of all unpaid milestones, returns the reserve to the sponsor and closes the campaign. |

A campaign has one to four milestones and one to five approver keys. The
developer's payment key cannot be an approver. Approvers judge the work.
The contract enforces the payment terms. Every payout or refund needs someone
to submit the transaction and cover its network fee.

The default fee is 2% of approved milestone payments, with a contract maximum
of 5%. A calculated fee below 2 ada is waived. Creation and refunds carry zero
protocol fee. The [campaign specification](spec/campaign.md) covers the payout
formula, time limits and trust assumptions. The [pitch](pitch.pdf) explains how
the fee supports the project.

## Build and test

`just build` compiles the Aiken validator into `blueprint/plutus.json`, builds the
MeshJS library and CLI, and bundles the React app. For the complete test run,
install Yaci DevKit 0.12.0 using the [devnet guide](devnet/README.md), then run
this from the repository root.

```sh
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

This runs the validator, off-chain and frontend tests, then exercises the
protocol on a private Cardano chain. Requiring the devnet makes setup failures
visible. A cold run may download node and indexer binaries.

## Inside the repository

| Component | Responsibility |
| --- | --- |
| [Aiken validator](on-chain/validators/campaign.ak) | Mints one token per campaign. That token identifies the output holding the reserve and contributions. The same validator enforces payments and refunds. |
| [MeshJS library and CLI](off-chain/src/) | Read live campaign state, build transactions and verify the transaction body before co-signing. |
| [React app](frontend/src/) | Connects to browser wallets, shows the proposed transfers and tracks a submitted transaction through confirmation. |
| [Campaign specification](spec/campaign.md) | Defines the roles, fixed terms, transaction outputs and invariants shared by these components. |

Cardao Build uses the `cardano-init` scaffold and ContractsLibrary Settings.
The Settings owner can change the rules for future campaigns. Existing
campaigns keep the terms recorded at creation.
[Project origins, component versions and licenses](docs/credits.md)

## Contributors

[@NachoEstevo](https://github.com/NachoEstevo) and [@MauroProto](https://github.com/MauroProto).
