# Campaign protocol specification

<!-- Adapted from cardano-init v0.6.1 (Apache-2.0); modified for Cardao Build. -->

A live campaign holds a token, a reserve and its contributors' funds in one
Cardano output. The [campaign specification](campaign.md) defines which
transactions can spend that output and who must receive the money.

| To understand | Read |
| --- | --- |
| Who can fund, approve or submit a refund | [Actors](campaign.md#actors) |
| How much each person receives in four possible outcomes | [Worked example](campaign.md#worked-example) |
| How the campaign token, datum and Settings identify a live campaign | [On-chain pieces](campaign.md#on-chain-pieces) |
| The conditions for creating, funding, paying and closing a campaign | [Rules](campaign.md#rules) |
| The inputs, outputs, minting and signatures for each action | [Transactions](campaign.md#transactions) |
| What the validator guarantees and what participants must decide | [Invariants](campaign.md#invariants) and [trust limits](campaign.md#what-the-contract-cannot-do) |

The [Aiken validator](../on-chain/validators/campaign.ak) enforces the rules.
When a change alters a rule, update the specification and its corresponding
validator tests together. The [wallet guide](../docs/using-the-app.md) describes
the same transactions from a participant's perspective.
