# Cardo credits and scope

[NachoEstevo](https://github.com/NachoEstevo) and
[MauroProto](https://github.com/MauroProto) build the project.

- **Earlier work.** The team began its subscription controls, reserve and
  shared-wallet labs, and the first landing before the event. These are
  pre-existing components. The team reports permission from the organizers
  to reuse its prior work. This does not establish eligibility for an earlier
  project or make reused features new.
- **Card features.** The team's December 12–13 work includes the card funding
  policy, personal and company spending controls, and the valley design.
  These already existed in the team's development tree before their inclusion
  here. Only functionality developed during the event is offered for review.
  The two additional [policy tests](../cardo/cardano/treasury/validators/treasury.test.ak)
  cover paused rollover and resuming without resetting spend.
- **Shared trial.** On December 13 the team connected the landing, personal
  and company views, and the read-only Preprod check on one HTTPS site.
  The [VPS setup](../cardo/deploy/README.md) and block refresh reuse the
  existing spending controls and issuer example. The team also added direct
  links to account screens, restored the selected screen on refresh and
  recorded the [screen guide](../cardo/docs/screens.md) with synthetic data.
  The guide shows the existing card features. This work adds no new
  on-chain deployment.
- **Cardao Build.** The [original scaffold](https://github.com/NachoEstevo/cardano-dao/commit/7591688a7c2d3015789864d103da8a0ce448c7f2),
  campaign, club, member treasury, React frontend, MeshJS builders, testnet
  records and [pitch](../pitch.pdf) belong to Cardao Build. Its
  [credits](credits.md) and public transaction history remain available.
  None of its addresses represents a Cardo card deployment.

The [card policy](../cardo/cardano/treasury/validators/treasury.ak) calls
[ContractsLibrary](https://github.com/input-output-hk/contracts-library)
authorization in its signer check. The separate campaign implementation
reads ContractsLibrary Settings when a campaign opens. Both pin the Aiken
library at v0.1.0. Keep their build products independent.

## Visual assets

The team created the valley views with ImageGen. The studio includes procedural textures and an earlier close-up of the team’s own card symbol. See the [landing credits](../cardo/landing/a-sala-oscura/README.md) for Chivo, Newsreader and the Phosphor butterfly. [Manrope](../cardo/web/OFL.txt) is also distributed under the SIL Open Font License. The Cardo card illustration is a demonstration, without a bank or network endorsement.

## Additional Cardo work

The interactive cost calculator, read-only Preprod fee check, recovery from a privately verified top-up ID and tests for these paths were added during the event. The landing and personal view share one browser card. The wallet check cannot sign a transaction. The original subscription example remains separate.

The [evidence reader](../cardo/cardano/evidence.js) adds checks for the original reserve transactions and compares the addresses and policy IDs from the three earlier experiments. It reuses the existing subscription and shared-account verifiers. Their Preprod transactions predate the event.

The [offline receipt](../cardo/platform/personal/receipt-example.js) and its read-only view reuse the team's sandbox statement checks. The example reconstructs the December 12 test amounts with fictional IDs. It makes no issuer request.
