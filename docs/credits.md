# Project origins and third-party components

Cardao Build implements the campaign validator, transaction builders, CLI and
wallet interface. The repository begins with the unmodified scaffold from
`cardano-init v0.6.1`. Adapted scaffold files outside `on-chain/` identify the
modifications. [Original scaffold commit](https://github.com/NachoEstevo/cardano-dao/commit/7591688a7c2d3015789864d103da8a0ce448c7f2)

## Protocol and transaction stack

| Component | How Cardao Build uses it | Upstream license |
| --- | --- | --- |
| [cardano-init v0.6.1](https://github.com/input-output-hk/cardano-init/blob/v0.6.1/LICENSE) | Root tasks, the shared network configuration, the blueprint interface and the starting point for the devnet and off-chain packages | Apache-2.0 |
| [Aiken v1.1.24](https://github.com/aiken-lang/aiken/blob/v1.1.24/LICENSE) and [stdlib v4.0.0](https://github.com/aiken-lang/stdlib/blob/v4.0.0/LICENSE) | Compile the campaign validator for Plutus V3 | Apache-2.0 |
| [ContractsLibrary Aiken v0.1.0](https://github.com/input-output-hk/contracts-library-aiken/blob/v0.1.0/LICENSE) and [MeshJS bindings v0.2.0](https://www.npmjs.com/package/@contracts-library/meshjs/v/0.2.0) | Read and manage Settings for new campaigns | Apache-2.0 |
| [MeshJS core v2.0.1](https://www.npmjs.com/package/@meshsdk/core/v/2.0.1) | Build Cardano transactions and connect to CIP-30 wallets | Apache-2.0 |
| [@harmoniclabs/cbor v1.6.0](https://www.npmjs.com/package/@harmoniclabs/cbor/v/1.6.0) | Encode CBOR for the validator budget checks | Apache-2.0 |

ContractsLibrary also provides DAO voting and SmartWallet spending approvals.
Cardao Build uses Settings for its creation rules and its own campaign
validator for fixed milestone payouts and refunds that anyone can submit
after a deadline. [Campaign rules](../spec/campaign.md#rules)

## App and CLI tooling

| Component | Version used | Upstream license |
| --- | --- | --- |
| [React](https://www.npmjs.com/package/react/v/19.3.1) and React DOM | 19.3.1 | MIT |
| [Vite](https://www.npmjs.com/package/vite/v/8.4.2) and `@vitejs/plugin-react` | 8.4.2 and 6.3.1 | MIT |
| [Vitest](https://www.npmjs.com/package/vitest/v/5.1.2) | 5.1.2 in the frontend, 2.1.9 in the off-chain package | MIT |
| TypeScript | 7.0.2 in the frontend, 5.9.3 in the off-chain package | Apache-2.0 |
| `tsx` and `dotenv` | 4.23.15 and 16.6.1 | MIT and BSD-2-Clause, respectively |
| `buffer`, `events`, `process`, `readable-stream` | Browser polyfills resolved in the [frontend lockfile](../frontend/package-lock.json) | MIT |

The lockfiles record the resolved JavaScript dependencies for each package.
[Frontend](../frontend/package-lock.json) · [Off-chain](../off-chain/package-lock.json)

## Local chain and CI

| Component | Role | Upstream license |
| --- | --- | --- |
| [Yaci DevKit 0.12.0](https://github.com/bloxbean/yaci-devkit/blob/v0.12.0/LICENSE), [yaci-store 2.0.7](https://github.com/bloxbean/yaci-store/blob/rel-native-2.0.7/LICENSE) and [yano 0.1.0-pre17](https://github.com/bloxbean/yano/blob/v0.1.0-pre17/LICENSE) | Local chain orchestration and indexing | MIT |
| [cardano-node 11.0.1](https://github.com/IntersectMBO/cardano-node/blob/11.0.1/LICENSE) | Cardano node | Apache-2.0 |
| [Ogmios 7.0.0](https://github.com/CardanoSolutions/ogmios/blob/v7.0.0/LICENSE) | Node bridge in the devnet toolchain | MPL-2.0 |
| [just 1.59.0](https://github.com/casey/just/blob/1.59.0/LICENSE) | CI task runner | CC0-1.0 |
| GitHub Actions `checkout`, `setup-node`, `cache` and `upload-artifact` | CI checkout, setup, caching and test artifacts | MIT |

The [CI workflow](../.github/workflows/ci.yml) pins these tools. For the
development team and the project pitch, see the [project overview](../README.md).
