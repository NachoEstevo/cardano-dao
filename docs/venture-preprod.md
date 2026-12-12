# Rally backer projects · Preprod checkpoint

**Paused 12 December 2026 at 18:54 UTC (15:54 Buenos Aires).** All five
wallets are controlled by the team. These are test funds. The local runner
stopped after confirming one refund and before sending a second resolution.
This snapshot records the last observed transactions. A different wallet
can change the state after the cutoff.

## What a backer chooses

A group funds a tool. After delivery, each backer decides whether to pay.
If the required number of keys and units approve, only the approving deposits
pay for the work. The rest go back. Approving backers share later sales made
through the contract. With zero sales they can lose their whole deposit.
The vote can change until the deadline. Keys do not prove independent people.

This is separate from [milestone campaigns](joint-launch-preprod.md),
[clubs](club-preprod.md) and [member treasuries](treasury-preprod.md).
Those have completed Preprod receipts. The [campaign history](https://rally-cardano-preprod.vercel.app/#/history)
also records the earlier test with an incorrect evidence link.

## Last confirmed position

The five projects used the [Venture rules](../spec/venture.md) from
[2442019](https://github.com/NachoEstevo/cardano-dao/commit/2442019d4c9c0a38c8a5c7b1d5007a210feb6e21).
Each unit cost 25 tADA. Each developer reserve was 15 tADA. Figures below
exclude network fees. Click a row's transaction to inspect its outputs.

| Case | Last observed action | In contract (tADA) | Next step if unchanged |
| --- | --- | ---: | --- |
| Funding fell short | [Refund and burn](https://preprod.cardanoscan.io/transaction/9322cd1592704b11f8e3d41a972b4be1334b61ff7d760a12e149df6710ea7d83) | 0 | Closed. The backer received 25 and the developer recovered 15. The payer spent 0.534334 on the network fee. |
| No delivery | [Second deposit](https://preprod.cardanoscan.io/transaction/5c17273531cd495e179bf84bab2ca8b7c6cd8e242d2c18117f44586c24f00a41) | 115 | After 19:04 UTC resolve to return 25, 75 and the reserve. |
| Mixed vote | [A backer changed their vote](https://preprod.cardanoscan.io/transaction/f74af66655b7f0c031c7d549ece4379fb79b13f1f7adab2826d8311637e2e788) | 140 | After 19:11 UTC two keys with four of five units qualify. Expect 98 for the developer, 2 for the protocol and 25 refunded. Keep 15 for settlement. |
| Single majority | [One key approved 75%](https://preprod.cardanoscan.io/transaction/7c4ee16e572cc68de51f14e8f591e4416e3f81d91b2d5b2535809e536dfc1529) | 115 | After 19:11 UTC the missing second key means both deposits and the reserve return. |
| Approved, zero planned sales | [Two keys approved](https://preprod.cardanoscan.io/transaction/204c531027710e098581f8e3d95686e9845672300ce698b0aa2f1a2323b7fce0) | 115 | After 19:11 UTC expect 98 for the developer and 2 for the protocol. Settle after the sales window. |

**485 tADA remained across four projects** at the cutoff, including 60 in
reserves. Deadlines make actions possible. They do not send payments.
Anyone can pay the network fee to resolve or settle. The contract fixes
the destinations. No purchase, sale split or final settlement of an approved
project was verified in this run.

### Open the right project

Use `#/ventures` in a build of this revision. Paste a project ID in the lookup
field or open `#/venture/<id>`. The public deployment at the cutoff was
`3f032eb`. These new screens still need deployment. This revision reads the
five examples from Preprod. They have no bundled offline archives yet.

| Project | ID | Opening |
| --- | --- | --- |
| Funding fell short | `25f27a9dd41c8b2825c961c2e470eba09b7d4dd8afe13c2656559aad01be88e2` | [Transaction](https://preprod.cardanoscan.io/transaction/b99b9363c81412706c560d11cebcabc63dc188b5a9cde1a599c96c0f1c2b6f96) |
| No delivery | `3f201e823a32cec6cd6ef64da734f2e448626c1da7c6891dcda4704664efed5a` | [Transaction](https://preprod.cardanoscan.io/transaction/93f303aaa9612387d438349e6bec07f86ac91961fbff55a659c0b6d69ac1e0a6) |
| Mixed vote | `da3082f7726c1549044734c815c106363a157d495dd0ac0afd8b4f966ec5e9cc` | [Transaction](https://preprod.cardanoscan.io/transaction/6eb5b743b02b2df91f25389613a823ee2c6719901640d710dc4b55eef0e22cd0) |
| Single majority | `b49e68cbb19100f0c25c9d8974b076b5eafb6ae0b1f1dd4e373ef3b024560f75` | [Transaction](https://preprod.cardanoscan.io/transaction/e629c49a92aaa9610fed7b231d0dacbda66a4ae87441ce6bd5900a2165748b02) |
| Zero planned sales | `8f1972da2a126c9a3eea8e314c05a49bedae27f35f9ed41e928e173bb2535c1b` | [Transaction](https://preprod.cardanoscan.io/transaction/cfbe8690ef7ea8c69b94fabd20318d3e16faa86a4a4bc97ae64285a53f12e485) |

Preprod policy `b5a8f9374de0d14d6c7d380c6243aeab7ab416fc8f843465ac760aed`.

## Resume from confirmed state

1. Check the latest state token and replay the history for each ID. If a
   token has burned, verify its receipt instead of resubmitting. If it is
   live, check the latest ballots, deadlines and available outputs.
2. Resolve the missed delivery and the single majority if still eligible.
   Resolve the mixed case only when ready to test the purchase. Its six-minute
   sales window starts from the resolution transaction's upper validity bound.
   Read the actual `salesClose` from the confirmed output.
3. The planned mixed-case test is one 100 tADA purchase. Expect 60 for the
   developer and 40 in the pool. Test the [private service request](../spec/service-claim.md)
   between the original buyer and developer before and after settlement.
   Try a replaced code, an expired invitation and a second acceptance in
   another tab. The local browser register cannot prevent duplicate delivery
   across devices. Verify message signing in real wallet extensions.
4. Settle both approved projects after their respective sales deadlines.
   With exactly one mixed-case sale expect 10 and 30 for the approving
   backers. With zero sales expect no distribution. Return the two reserves.
   Reconcile wallets and fees, verify the burns, then archive only public
   receipts and test the links without a wallet.

## Release status

- Implemented in the repository: validator, transaction builders, receipt
  verification, project directory, wallet reviews, dashboard reminders,
  payout scenarios and signed buyer requests. The message exchange itself
  does not move funds or prove service delivery.
- Locally exercised: the project list and calculator in a browser, the SDK,
  wallet fixtures and the transactions above. The final GitHub run, full Yaci
  cycle, browser storage concurrency and extension flow need confirmation.
- Before broader use, address the 128-spend replay limit and test recovery
  on long histories. Direct refundable contributions from the existing DAO
  treasury and a full ContractsLibrary SmartWallet are still design work.
  Keep Mainnet disabled pending the [release gates](release-plan.md).
