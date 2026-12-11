# Cardao Build

[![CI](https://github.com/NachoEstevo/cardao-build/actions/workflows/ci.yml/badge.svg)](https://github.com/NachoEstevo/cardao-build/actions/workflows/ci.yml)

Cardao Build is a crowdfunding launchpad for Cardano communities that want to hire a developer together. Contributors see what each delivery costs and how much they could recover if the work stops. Community reviewers decide whether the work meets the brief.

**Team**

[Ignacio Estevo](https://github.com/NachoEstevo) · Repository maintainer

The final participant list is pending confirmation.

**Development status**

The repository contains the generated GiftCard and Settings example. The campaign described below is the proposed pilot. There is no live campaign, wallet interface or Preprod deployment yet. Use test funds only.

## A first campaign

Two stake pool communities need the same reporting tool. They pool 1,000 test ada to commission **Epoch Reports**. Ana contributes 250 and Bruno contributes 750.

1. Before signing, Ana sees the two payments, the developer’s address, the deadlines and her possible refunds.
2. Two of three reviewers test the CSV export and sign the same payment. The proposed validator must reject a request for the entire budget even with both signatures. The first delivery can release only 300 tADA to the developer.
3. If the deadline for the final report passes unpaid, 700 tADA remains. Ana can recover 175 and Bruno can recover 525. Network fees and the technical reserve are separate.
4. A third party should be able to submit a refund using an independent client and pay the fee. The refund must go to the original contributor’s address. Recovery still needs a working Cardano connection.

Reviewers can approve poor work. The contract can enforce the payment terms, while the community remains responsible for judging quality.

## Run the starter

Use Linux x86-64 or macOS arm64 for Yaci DevKit. On Windows, use a Linux environment such as WSL2 with the tools available inside Linux. You need Git, Node.js 22 or newer, npm, [just](https://just.systems), [Aiken v1.1.24](https://aiken-lang.org/installation-instructions) and [Yaci DevKit 0.12](devnet/README.md). Run `cardano-init doctor` to check your setup if you have the generator.

```sh
git clone https://github.com/NachoEstevo/cardao-build.git
cd cardao-build
just build
just test
```

The build writes the validator blueprint to `blueprint/plutus.json` and compiles the MeshJS library. The last test stage starts a temporary Yaci chain, runs the smoke test and reruns the off-chain suite against that chain. Check the final run for the Settings pause and redemption test. Missing Yaci must fail this stage. Passing the starter tests alone does not verify the campaign rules.

**Configuration.** The tracked [root configuration](.env) selects Preprod for public network use. A local indexer takes priority. Keep secrets out of the tracked file. The starter CLI reads local credentials from `off-chain/.env.local` using [this example](off-chain/.env.example). No public network key is needed for the local devnet tests.

## Origin and scope

The [first commit](https://github.com/NachoEstevo/cardao-build/commit/7591688a7c2d3015789864d103da8a0ce448c7f2) is the unmodified output of [cardano-init v0.6.1](https://github.com/input-output-hk/cardano-init/releases/tag/v0.6.1).

```sh
cardano-init --name cardao-build --contracts-library --devnet yaci
```

The generator supplied the [GiftCard example](spec/giftcard.md), its tests and the [ContractsLibrary](https://github.com/input-output-hk/contracts-library) Settings integration. The [Aiken code](on-chain/lib/protocol_settings.ak) reads the pause setting. The [MeshJS code](off-chain/src/settings.ts) manages Settings transactions. The library is in beta and unaudited. Earlier product research and planning informed the use case. The team will document its own validator logic and tests separately.

## Before submission

- [ ] Confirm the public team roster and complete individual registration and the team kickoff form.
- [ ] Implement campaign rules and document how they use ContractsLibrary. Test overpayment, duplicate signatures, deadline boundaries, refund redirection and double claims.
- [ ] Run `just build` and `just test` from a clean checkout, including the live devnet stage.
- [ ] Deploy to **Cardano Preprod** and publish script addresses, policy IDs and transaction evidence here.
- [ ] Provide a single frontend command, a frontend `.env.example` for an external provider key and a walkthrough using the reviewer’s own wallet.
- [ ] Submit the repository URL and exact commit SHA. Prepare the profitability pitch and supply the PDF or attend the requested interview under the [official rules](https://alwaystrue.io/terms-hackathon).

The proposed business test is a separate USD 100 fee per funded project, paid by organizers who already have reviewers. We need to measure delivery costs and whether an organizer would pay for a second campaign.
