# One delivery paid, one refunded

[Open the receipt without a wallet](https://rally-cardano-preprod.vercel.app/#/campaign/27e0ee0b3a624aaf5e6fdda354f032205b0788a7f66220b127c8061fdc6cb258)
or [inspect the closing transaction](https://preprod.cardanoscan.io/transaction/2c36f568ad32a03c6575aea1fcea40537098fa7c963fdfb4266e2a93dd291ee0).

On 12 December 2026 we ran the worked example on Cardano Preprod. Two test
backers funded a shared receipt viewer. The first milestone specified a public
receipt and a reproducible verification guide. Its [delivery reference](https://github.com/NachoEstevo/cardano-dao/blob/4ecbf570ada52066b1867d5ef918e5ad4235fbb2/docs/four-wallet-preprod.md)
is recorded in the payment. The second milestone, a CSV export, was deliberately
left unpaid. Its deadline was 15:03:50 UTC.

| Transaction | UTC | Block | In escrow afterwards (tADA) | Network fee (tADA) |
| --- | --- | ---: | ---: | ---: |
| [Sponsor posts reserve](https://preprod.cardanoscan.io/transaction/620e0cd66594f2a9c264ed7b19a508167bcca8c50106bb98e61b6c5706c0d216) | 14:54:16 | 5,520,879 | 4.8531 | 0.357929 |
| [A contributes 250](https://preprod.cardanoscan.io/transaction/94ebf41612132673eff248d86bdf6a07341297daeb0231300c3546c003caf842) | 14:55:13 | 5,520,880 | 254.8531 | 0.332893 |
| [B contributes 750](https://preprod.cardanoscan.io/transaction/b522f85086634b4896d6f28ab519d40f1fb312e99a36c188549c21ae596918c3) | 14:56:21 | 5,520,881 | 1,004.8531 | 0.337629 |
| [A and B release 300](https://preprod.cardanoscan.io/transaction/8955d721bfff3b0c77d1c97b8f4f8906a3e1aa6fa92cc58c3750b6701d44c28d) | 14:57:30 | 5,520,882 | 704.8531 | 0.356463 |
| [A separate key submits the refund](https://preprod.cardanoscan.io/transaction/2c36f568ad32a03c6575aea1fcea40537098fa7c963fdfb4266e2a93dd291ee0) | 15:04:12 | 5,520,904 | 0 | 0.299302 |

## Reconcile the 1,000 tADA

The campaign had 100 units at 10 tADA each. A owned 25 and B owned 75.
The first delivery cost 3 per unit. The developer received **294** and
the protocol received **6**. A paid the network fee for that transaction.
The remaining 7 per unit returned **175** to A and **525** to B.
The four amounts add up to exactly **1,000**.

The closing transaction also returned the **4.8531** reserve to the sponsor
and burned the campaign token. Its sender paid the network fee separately.
The 22 seconds between deadline and confirmation were observed on this run.
A wallet still has to submit the refund. Timing varies with block production.

## Recheck against public chain data

After `just build` at the repository root, run the following read-only check.
It uses public Preprod Koios. No keys, local state or browser wallet are required.

```sh
cd off-chain
npx tsx scripts/verify-milestone-refund.mts \
  27e0ee0b3a624aaf5e6fdda354f032205b0788a7f66220b127c8061fdc6cb258 \
  https://github.com/NachoEstevo/cardano-dao/blob/4ecbf570ada52066b1867d5ef918e5ad4235fbb2/docs/four-wallet-preprod.md
```

The [verifier](../off-chain/scripts/verify-milestone-refund.mts) walks all five
transactions, hashes their original bodies, checks the witnesses and validity
windows, checks campaign state, resolves fee inputs and reconciles the outputs.
It is specific to this fixture and expects a single payment key per payer.
Koios supplies inclusion and block times. The app can also replay the
[archived transaction data](../frontend/src/chain/receipts/932757e8b54472757783d56f139d693419b038a09b6946754ce479f8-27e0ee0b3a624aaf5e6fdda354f032205b0788a7f66220b127c8061fdc6cb258.json)
for payment and closure if live history is unavailable.

## What this proves

Lace funded the test setup. The five campaign transactions used Mesh software
wallets. The sponsor, two backers, developer, fee recipient and refund sender
have six distinct payment keys, all under team control. The approvers were A,
B and the sponsor. Only A and B signed the payment. Only the separate sender
signed the refund.

This demonstrates distinct keys, a quorum-signed payment and a public exit on
Preprod. It does not establish independent human reviewers, a real customer,
or that anyone verified the quality of the code on chain. Repeating the
co-signing flow across two browser wallets is a separate [release gate](release-plan.md).
