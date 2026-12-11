# A refund anyone can activate

Two backers put 4 and 6 tADA into a workshop campaign. The sponsor supplied the contract reserve. The workshop missed its only payment deadline. A fourth wallet opened Rally, reviewed the three destinations and signed once in Lace. All three recipients got their funds back. [Open the campaign receipt](https://rally-cardano-preprod.vercel.app/#/campaign/0a96a37aa87959c16281025ab3b15645f52f8a14036c3d384d903f9348346067)

| Wallet | Contribution or reserve | Result of the closing transaction |
| --- | ---: | ---: |
| Sponsor | 3.823010 tADA reserve | +3.823010 tADA |
| Backer A | 4 tADA | +4 tADA |
| Backer B | 6 tADA | +6 tADA |
| Activator (Lace) | 0 tADA in the campaign | −0.298666 tADA network fee |

## What a judge can check

1. Open the receipt in a fresh browser. It shows the missed milestone, both contributions, all three closing payouts, the fee and the closing transaction.
2. Follow the transaction history. The escrow held **3.823010**, then **7.823010**, then **13.823010 tADA**. [Creation](https://preprod.cardanoscan.io/transaction/11e7f590cb577a3cec0df88bbf72a2f70ad121e6e129b514a5caa01c2fce4495) · [Backer A](https://preprod.cardanoscan.io/transaction/4a85c8e2bf384244d3f0ac6ab752f3462585c755f57b3746d25164787be20999) · [Backer B](https://preprod.cardanoscan.io/transaction/0f4c67873ddb38b2ebc70260eab8bc6f19ff5bb097058dab9102cebae9ecb575)
3. The milestone deadline was **19:31:44 UTC on December 11, 2026**. The refund landed at **19:33:33 UTC in Preprod block 5,517,681**. Outputs 0, 1 and 2 pay the sponsor and backers. Output 3 returns change to the activator. The campaign token was burned. [Closing transaction](https://preprod.cardanoscan.io/transaction/3b703103828a4018ddd7dc87e476effb9a1615a2319c1ffff04ec6b9ed3d5faf)

## What was exercised

The sponsor and backers used three separately keyed test wallets and Rally’s production transaction builders. The sponsor was the sole milestone approver. A separate address was designated to receive a developer payment. No milestone payment occurred. The Lace test wallet had originally funded the QA setup and is the deployment's Settings owner and default fee recipient. It held no position, sponsor, developer or approver role in this campaign. The closing transaction had one signing key and its only net cost was the network fee.

The dashboard and campaign notice were rendered against the live datum and each participant's public address before and after expiry. They showed 4 and 6 tADA to the respective backers and the reserve to the sponsor. The fourth wallet used the published site in Brave with Lace. The site quoted **0.298666 tADA** before opening the extension. Lace showed the same fee and all three destinations. The public receipt was also opened without a wallet while the app was reading the closure live, before the record was archived.

## Replay the checks

After building the repository, run this read-only command from `off-chain`. It uses public Preprod data. It checks the sequence of spent campaign outputs, the payment signatures on all four transactions, the fee payer’s net spend and the exact payouts.

```shell
npx tsx scripts/verify-public-refund.mts 0a96a37aa87959c16281025ab3b15645f52f8a14036c3d384d903f9348346067
```

For comparison, the earlier single-wallet exercise returned a 10 tADA contribution and a 3.680780 tADA reserve. [Single-wallet receipt](https://rally-cardano-preprod.vercel.app/#/campaign/36bfedc5a28b2f0a511427f7dffc1382b259f5e630124607535ffd81239bd70a)
