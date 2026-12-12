# A funded project, two sales and two votes

[Compare both clubs](https://rally-cardano-preprod.vercel.app/#/clubs) · [Completed campaign](https://rally-cardano-preprod.vercel.app/#/campaign/f9f59ebed5179dac9b8c2f11e12571804410f58d4ff0907212ad8ceafaede99c) · [Contract rules](../spec/club.md)

**Can the biggest backer spend alone?** We ran two rounds with identical
amounts. A member controlling three of four units voted yes in both. Only the
round with a second key in favor released the grant.

The team controlled five distinct payment keys on Cardano Preprod on
12 December 2026. We used test ada for the campaign, the purchases and the
votes. The test buyer purchased no real service. This is an accounting and
governance demonstration. It provides no evidence of sales demand or key
independence.

## What the wallets did

Ana and Bruno funded a transaction reporting tool. The sponsor proposed three
approver keys, including its own. Ana and Bruno signed both milestone payments.
The developer opened two clubs after the first payment, using the same
unspent project output as a read-only reference. Both clubs survived the
second payment and the burn of the campaign token.

| Order | Transaction | Result in tADA |
| --- | --- | --- |
| 1 | [Sponsor created the project](https://preprod.cardanoscan.io/transaction/a2f241996dc33396641e305835bb443821d0a4deec465ee798d2d9eda8e5105c) | 4.53416 reserve, separate from the 200 goal |
| 2 | [Ana backed one unit](https://preprod.cardanoscan.io/transaction/761cb9b92a846acc02a2810acd9b1c00d0017ad4bcf514ad9978a76154b5a39d) | 50 to the campaign |
| 3 | [Bruno backed three units](https://preprod.cardanoscan.io/transaction/7d9c36c391d8f34a02c1e44115f159e1abfc8024ea6b8b335927bbd5347b45d8) | 150 to the campaign |
| 4 | [First milestone](https://preprod.cardanoscan.io/transaction/28caebe97a7398d834fc831ebbf561a486ce7d972c6062ad85c908286268050d) | 98 to developer, 2 protocol fee |
| 5 | [Developer opened A](https://preprod.cardanoscan.io/transaction/d7348bf344445285fd756b4d01ea1eb3c4aa28cb027ae46cfea908686bb4d485) and [opened B](https://preprod.cardanoscan.io/transaction/d82172cf1c23c9ee0d8e7e909df6f753520a018369bb73eaddc06062baafceef) | Developer locked a separate 10 reserve in each |
| 6 | [Customer paid A](https://preprod.cardanoscan.io/transaction/d1c4c606e0baef3f6204cf107b5f18ed102b8a7b6468d293e912c701b0a74cea) and [paid B](https://preprod.cardanoscan.io/transaction/0a2e7afe539dd12d3d1abe974abd55fc5ada571bde149910b0b47fa6432204cf) | Each sale paid 60 to the developer and 40 to its club |
| 7 | [Second milestone](https://preprod.cardanoscan.io/transaction/1cf42c7d23db4c89a030a02e379f84cf978741f491247c2713026a2b17355acc) | 98 to developer, 2 protocol fee, 4.53416 returned to sponsor |
| 8 | [Bruno voted in A](https://preprod.cardanoscan.io/transaction/9abe8a99c582f6fff043d7d48fe358c06d671693abd523987106b0afed3efc0c) and [in B](https://preprod.cardanoscan.io/transaction/c4a04148c9c59c3fa4ecfe4416d010c0a7d7decbe3323764ad5ee8616c5cf28b) | One key with 75% in favor in each club |
| 9 | [Ana also voted in A](https://preprod.cardanoscan.io/transaction/36f75e93e207324c625eee649ed6b9a9762c1f47cbed186413def8cc165d1145) | Two keys with 100% in favor in A |
| 10 | [Customer settled B](https://preprod.cardanoscan.io/transaction/f8f6880e3b343ed848bc18199e33ba3534d0fca0f6b12f465d88fc2f8890d9e9) and [then A](https://preprod.cardanoscan.io/transaction/3ae6ba80030567e43ea61656982ad7b625631a6c686dffc4d141878e01d2802c) | Both tokens burned. Both reserves returned to the developer. |

The first milestone links to the [payment and refund report](https://github.com/NachoEstevo/cardano-dao/blob/579225ed561d826e6ed55d927d7d19bfc2e4ec91/docs/milestone-preprod.md).
The second links to the [CSV implementation](https://github.com/NachoEstevo/cardano-dao/blob/9692061be1ddc72e7b5777ad67bdf128c7d6734e/frontend/src/chain/receiptLedger.ts).
A separate earlier rehearsal had a broken evidence link. We documented
[the error and refund](using-the-app.md) and checked both files against
their pinned Git commits before signing this campaign.

## Reconcile each sale

The customer paid for a hypothetical hosted installation. The developer named
the sponsor as the recipient of a proposed compatibility check. That overlap
is public. The contract recognizes keys and amounts. It cannot tell whether
the recipient is independent or has completed the check. Sales closed at
16:04:38 UTC and voting closed at 16:14:38 UTC. The customer had no vote
and paid the fees to settle both rounds.

| Club | Customer paid | Seller | Grant | Ana | Bruno | Sale accounted for |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [A · both yes](https://rally-cardano-preprod.vercel.app/#/club/0e09be5afd76ad54a88395acebac5dd3b0d6d40868b73e9e4f5b749b75ec8908) | 100 | 60 | 10 | 7.5 | 22.5 | 100 |
| [B · Bruno alone](https://rally-cardano-preprod.vercel.app/#/club/52f7cff9626aa7d5c3a550a8f870a1ad68d585be52caf399dd3547528741ebfc) | 100 | 60 | 0 | 10 | 30 | 100 |

Separate from the sale amounts, the developer recovered 10 in each settlement.
Each sender paid its own network fees. The five project transactions cost
1.680603 tADA in total. The five A transactions cost 1.61566 tADA and the four
B transactions cost 1.290918 tADA. The two 2 tADA protocol fees came from
the developer's milestone payments. Club operations charged no protocol fee.

The one-time [reference script publication](https://preprod.cardanoscan.io/transaction/88dba3f95da61f735111d57075de71b6435b88d89a8be7375fcb0ba169f43553) cost
0.409393 tADA in fees and locked another 24.60148 tADA permanently at
output 0. That output holds no club token and is separate from both reserves.

## Verify the receipts

Open either link in a browser without a wallet. Compare the proposal, final
votes, payout addresses and CSV. Follow the settlement link to check the
outputs and token burn in the explorer. A CSV records a sale as two legs.
The subsequent distribution spends the treasury leg. Count it only once
when measuring revenue.

The app opens a saved copy of the public transaction bytes for these examples.
It checks transaction IDs and signatures, the source milestone, club token,
member snapshot, vote history, payment splits and final destinations. It
depends on indexer data for block inclusion. It is not a full node or an
independent chain proof. For an unarchived club the reader follows up to
64 spends backwards from settlement. A longer history needs a separate
indexing workflow. The replay limit does not restrict on-chain settlement.

After `just build`, run the following in `off-chain` to fetch and verify the
public bytes again. The scripts write only the matching public app archive.
Review the diff before publishing a refreshed record.

```sh
npx tsx scripts/archive-receipt.mts f9f59ebed5179dac9b8c2f11e12571804410f58d4ff0907212ad8ceafaede99c
npx tsx scripts/archive-club.mts 0e09be5afd76ad54a88395acebac5dd3b0d6d40868b73e9e4f5b749b75ec8908
npx tsx scripts/archive-club.mts 52f7cff9626aa7d5c3a550a8f870a1ad68d585be52caf399dd3547528741ebfc
```

For a local replay without an indexer, run in `frontend` after building.

```sh
npm test -- src/chain/clubs.test.tsx src/chain/receiptLedger.test.ts
```

## What remains outside the contract

A club has one fixed proposal per round. It cannot trade, borrow or redirect
campaign funds. Only purchases submitted to this club contribute. The seller
can choose another payment channel. There is no promised income, project
ownership or automatic buyer refund. A creator can open several rounds.
Check the club ID, price and recipient every time. Two distinct payment keys
can belong to the same person. See the [release gates](release-plan.md)
before considering real funds.
