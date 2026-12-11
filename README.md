# Cardao Build

[![CI](https://github.com/NachoEstevo/cardao-build/actions/workflows/ci.yml/badge.svg)](https://github.com/NachoEstevo/cardao-build/actions/workflows/ci.yml)

Cardao Build is milestone crowdfunding on Cardano where communities co-fund a developer and recover unspent ADA automatically if a deadline passes.

Use Cardano Preprod test funds only. The contracts are unaudited, and Preprod deployment is pending the final run.

## Try it

You need a Preprod wallet such as Lace or Eternl with tADA from the [Cardano Preprod faucet](https://docs.cardano.org/cardano-testnets/tools/faucet).

```sh
git clone https://github.com/NachoEstevo/cardao-build.git
cd cardao-build
just build
just -f frontend/Justfile dev
```

Open `http://localhost:5173`. With no API key configured, the app falls back to public Koios on Preprod. To use Demeter instead, copy `frontend/.env.example` to git-ignored `frontend/.env.local` (or `off-chain/.env.local` for CLI commands) and set `DEMETER_API_KEY`. Never put keys or seed phrases in tracked `.env`.

In the app, connect your Preprod wallet, inspect the worked example and live campaigns, contribute units to an open campaign, or submit a permissionless refund on an expired campaign.

## Team

- [Ignacio Estevo](https://github.com/NachoEstevo), repository maintainer

Remaining participant names and roles will be added by the team before the final freeze.

## How it works

A sponsor opens a campaign with immutable terms, a technical reserve, 1 to 4 milestones, strict deadlines, and 1 to 5 named approvers. Contributors buy units before the funding deadline, locking all pooled ADA in one campaign output on chain. Once funded, a quorum of approvers signs each milestone payout, sending 98% to the developer and 2% to the protocol fee address. If funding falls short or a milestone deadline passes unpaid, anyone can submit one transaction that returns every contributor's unspent share and sends the reserve back to the sponsor.

```mermaid
flowchart LR
  Create[Create campaign] --> Fund[Contribute units]
  Fund -->|Goal met| Pay[Pay milestone]
  Pay -->|More left| Pay
  Pay -->|Last paid| Close[Return reserve]
  Fund -->|Deadline passed| Refund[Refund all]
  Pay -->|Deadline passed| Refund
  Refund --> Close
```

Suppose a campaign sells 100 units at 10 tADA across two milestones (3 tADA and 7 tADA per unit) with a 2% protocol fee. Ana buys 25 units (250 tADA) and Bruno buys 75 units (750 tADA).

| Outcome | Developer | Protocol | Ana back | Bruno back |
|---|---:|---:|---:|---:|
| Funding closed at 99 units (Bruno holds 74) | 0 | 0 | 250 | 740 |
| All 100 units sold, first milestone unpaid | 0 | 0 | 250 | 750 |
| First milestone paid, second unpaid | 294 | 6 | 175 | 525 |
| Both milestones paid | 980 | 20 | 0 | 0 |

Amounts are in tADA. The technical reserve and network fees are separate, and the reserve returns to the sponsor when the campaign closes. See the full protocol specification in [`spec/campaign.md`](spec/campaign.md).

## Deployed on Preprod

| Component | Origin | Script hash | Address | Policy ID | Deploy tx |
|---|---|---|---|---|---|
| `campaign` (`on-chain/validators/campaign.ak`) | Original | Pending Preprod deployment | Pending Preprod deployment | Pending Preprod deployment | Pending Preprod deployment |
| `Settings` (`@contracts-library/meshjs v0.2.0`) | ContractsLibrary | Pending Preprod deployment | Pending Preprod deployment | Pending Preprod deployment | Pending Preprod deployment |

Run `just build` to generate `blueprint/plutus.json`, then run the off-chain CLI `deploy` or `status` command (`just -f off-chain/Justfile dev`) to publish on Preprod and verify script hashes against the blueprint.

## Build and test

Required tools are Node.js 22 or newer, npm, [just](https://just.systems) 1.37+, [Aiken v1.1.24](https://aiken-lang.org/installation-instructions), and [Yaci DevKit 0.12.0](devnet/README.md). Yaci DevKit runs on Linux x86-64 and macOS arm64; on Windows, run inside WSL2.

```sh
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

- `just build` compiles the Aiken validator into `blueprint/plutus.json`, builds the `off-chain` TypeScript library, and builds the `frontend` Vite bundle.
- `just test` runs four stages in order:
  1. On-chain Aiken unit and budget checks (331 tests, 97 mutations caught, largest 50-position transaction at 8,008 of 16,384 bytes).
  2. Off-chain unit tests covering the campaign model, transaction builders, and cosign verification.
  3. Frontend unit tests with Vitest.
  4. Ephemeral Yaci DevKit integration suite. Setting `CARDANO_INIT_REQUIRE_DEVNET=1` fails the run if Yaci DevKit is unavailable instead of skipping.

## Security

What the validator guarantees on chain:

- Each campaign mints one seed-bound unique token once and burns it on close.
- Terms, approver keys, deadlines, and the protocol fee are fixed at creation, so later Settings changes never affect live campaigns.
- Payouts and refunds go to exact addresses in fixed output positions, and each transaction spends at most one campaign so two campaigns cannot share a payout.
- Once a funding or milestone deadline passes unpaid, anyone can trigger one permissionless refund transaction for up to 50 contributors without approver signatures.

What the contract cannot enforce:

- Deliverable quality. A quorum of approvers can pay for poor work or release every milestone on the same day.
- Off-chain identity. One person can control several approver keys, and a key can be listed without its owner's consent.
- Autonomous execution. Someone must build and submit the refund transaction and pay its network fee.
- Concurrent throughput. Because a campaign lives in one eUTxO, simultaneous spends contend for the same output and the second transaction must be rebuilt.

## What we built and what we reused

The [root commit](https://github.com/NachoEstevo/cardao-build/commit/7591688a7c2d3015789864d103da8a0ce448c7f2) is the unmodified scaffold generated by `cardano-init v0.6.1`.

| Piece | Source | License | Role |
|---|---|---|---|
| Project scaffold | `cardano-init v0.6.1` | Apache-2.0 | Untouched root commit, `Justfile` layout, blueprint seam |
| On-chain Settings | `contracts-library-aiken v0.1.0`, `@contracts-library/meshjs v0.2.0` | Apache-2.0 | Protocol `Settings` UTxO read at campaign creation |
| Transaction builder | `@meshsdk/core v2.0.1` | Apache-2.0 | Cardano transaction construction and CIP-30 wallet integration |
| Local devnet | Yaci DevKit `0.12.0` | MIT | Ephemeral local chain for integration tests |
| Cardao Build | Original | Project code | `spec/campaign.md`, `on-chain/` validator and tests, `off-chain/` campaign model, builders, cosign verifier and CLI, `frontend/` web app |

## Business

Cardao Build charges a 2% protocol fee on each approved milestone payout, capped at 5% in on-chain Settings, with 0% fees on campaign creation and refunds. See [`pitch.pdf`](pitch.pdf) for the revenue model, unit economics, and Cardano market analysis.
