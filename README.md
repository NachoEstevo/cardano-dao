# Cardo

**Cardo brings virtual cards to Cardano.** See what a card costs in ADA, set funding limits for your team and trace each approved top-up to a receipt.

[Visit Cardo](https://www.cardo.cash) · [Open Cards](https://www.cardo.cash/app#card) · [Business walkthrough](https://www.cardo.cash/#screens/business-overview) · [Pitch deck](cardo/docs/cardo-pitch.pdf) · [Project brief](cardo/docs/cardo-project-brief.pdf)

[![Watch the Cardo launch video on YouTube](https://i.ytimg.com/vi/4VYPp-2YJIU/maxresdefault.jpg)](https://youtu.be/4VYPp-2YJIU)

[Watch on YouTube](https://youtu.be/4VYPp-2YJIU) · [Download the 30-second video (MP4)](cardo/docs/cardo-launch.mp4?raw=true)

## Try Cardo

**Personal cards.** Open [Cards](https://www.cardo.cash/app#card), enter a first top-up and choose **Preview cost in ADA**. Compare the one-time issue fee with the amount you can spend after fees. The preview requests live quotes without creating an invoice or moving funds. Live orders require an eligible account and incur real costs.

**Business accounts.** In the [Orbit Studio walkthrough](https://www.cardo.cash/#screens/business-overview), follow a funding request from the employee's limit to a second approval and a receipt. The screenshots use fictional accounts. The [local app](#run-cardo-locally) lets you switch roles and make changes.

[![Orbit Studio dashboard with available budget, requests and spending](cardo/landing/a-sala-oscura/public/screens/business-overview.jpg)](https://www.cardo.cash/#screens/business-overview)

| Personal card | Funding requests | Transactions |
| :---: | :---: | :---: |
| [![Personal card and available balance](cardo/landing/a-sala-oscura/public/screens/personal-cards-mobile.jpg)](https://www.cardo.cash/#screens/personal-cards) | [![Requests awaiting team approval](cardo/landing/a-sala-oscura/public/screens/business-requests-mobile.jpg)](https://www.cardo.cash/#screens/business-requests) | [![Team expenses and receipts](cardo/landing/a-sala-oscura/public/screens/business-transactions-mobile.jpg)](https://www.cardo.cash/#screens/business-transactions) |

[All 12 screens](cardo/docs/screens.md) · [90-second walkthrough](cardo/docs/rehearsal.md) · [Hosted app and access](cardo/railway/README.md)

## How Cardano fits

Why does a $700 request pass while $701 fails? The [Aiken funding policy](cardo/cardano/treasury/validators/treasury.ak) checks the signer, destination, spending limit and expiry before funds leave the treasury. It uses [ContractsLibrary](https://github.com/input-output-hk/contracts-library) for authorization. The card issuer handles merchant payments.

The local walkthrough runs the policy in a Cardano emulator. The hosted dashboard tracks team budgets and approvals. A budget approval alone does not transfer money or issue a card.

## Run Cardo locally

Run each command from the repository root. Use Node.js 22.13 or later, npm, Aiken 1.1.24 and Docker with Linux containers.

```sh
npm --prefix cardo run launch:present
```

Open [the local site](http://127.0.0.1:4301/). The walkthrough uses PostgreSQL and simulated funds. You can try both paths without a wallet or issuer account.

1. **Personal** — Choose **Open Cardo → Try Cardo**. Get a card, add $20 at the fixed rate and spend $8.99. Refresh to verify the $11.01 balance.
2. **Business** — Switch to **Orbit Studio → Check amount**. Compare $700 with $701 and expand **Cardano** to inspect the validator result.

Type `stop` in the terminal before switching modes. For a local Cardano node, see the [Yaci guide](cardo/cardano/yaci/README.md).

## Cardo on Preprod

The personal treasury ran on public Cardano Preprod with one signer, a **2 tADA** limit per release and a **4 tADA** limit per 30-day window. The issuer handles live purchases separately.

| Transaction | Block | Result |
| --- | ---: | --- |
| [Open treasury](https://preprod.cardanoscan.io/transaction/fc3050a78dc6a821a079adb0b38beb4769db8eda7bb7e108e48e2aedbed3dc41) | 5,525,205 | Locked 8 tADA and minted one `KadoTreasury` state token. |
| [Release funds](https://preprod.cardanoscan.io/transaction/573345f66b26e2b25f31bf3c197ee09d2527dda80e5e60651c3abe3c27cbb386) | 5,525,208 | Returned 2 tADA to the test wallet. The same token and 6 tADA continued at the script. |

**Script address** `addr_test1wzu4w4wjjpc68g2qz4t4u32x6uapk08lf40zg80qmtgs4jctjuvv3`

**Minting policy ID** `b95755d29071a3a14015575e4546d73a1b3cff4d5e241de0dad10acb`

### Verify both transactions

From the repository root, build the validator and run the [read-only verifier](cardo/cardano/treasury/verify-preprod.mjs). It derives the policy from the compiled code and the opening parameters, then checks both transactions against Koios. No wallet, Docker or signing key is required.

```sh
npm ci --prefix cardo/cardano --ignore-scripts
aiken build cardo/cardano/treasury
node cardo/cardano/treasury/verify-preprod.mjs
```

[Validator evidence and limitations](cardo/docs/validator-proof.md)

### Preview fees with Lace

The read-only preview checks a recent Cardano Preprod block through Koios. With Lace on Preprod, you can estimate the network fee for a 2 tADA payment to your own wallet. The preview cannot sign, submit a transaction or place an issuer order.

Run the preview with Node.js 22.13 or later and npm. Public Koios access works without a key. To use your own token, set `KOIOS_API_KEY` in `cardo/.env.local` as shown in [the example](cardo/.env.example). Keep the file private.

```sh
npm --prefix cardo run launch:preprod
```

Open [the local site](http://127.0.0.1:4301/), choose **Preview costs** and look for **Cardano Preprod**. Choose **Estimate fee with Lace** to check wallet inputs. The [personal card guide](cardo/docs/personal-card.md) also covers the sample issuer statement.

<details>
<summary>Earlier Preprod experiments · script addresses, policies and receipts</summary>

These historical contracts cover subscription reserves and shared balances. They predate the event and are independent of the current card funding policy. Never send funds to these addresses.

| Contract and receipt | Preprod script address | Minting policy ID |
| --- | --- | --- |
| [Reserve V1](https://preprod.cardanoscan.io/transaction/54014231d5a32385efc83514fc7720255d7c08ca3c8359ba4a7d7d00f43e889a) | `addr_test1wz03pcj26e5ta483avxqh5vu7egrlj9suk8nh4lmu3rnzscchtehx` | Spend only |
| [Committed reserve V2](https://preprod.cardanoscan.io/transaction/fcd64bf2a6cb392a0a1241c827af6de0ec632681cdf413d502037fb0548b7c70) | `addr_test1wrtuxd6qe9wywtvnarnl2m27wgha7emjkz2c8qn9ersf0zcjnmv2g` | Spend only |
| [Subscription offer](https://preprod.cardanoscan.io/transaction/3542d1329491ed35b057c548c0d7c96bc28e27ea868bb75126ed2933f74a0b18) | `addr_test1wz3dmwpu94m2xv8s4ukz3qqlxem0gfp9xvwrl6954hapq6gumxzrj` | `a2ddb83c2d76a330f0af2c28801f3676f42425331c3fe8b4adfa1069` |
| [Renewal reserve](https://preprod.cardanoscan.io/transaction/ddbfce24bdfb61a1b79b8c7b1ced2205c2016340e76cb1102fd012c01de3005f) | `addr_test1wzzjfv46hll685fk8n9gu9694c3rgrqav5f84pwjhmkhr6cahznxe` | Spend only |
| [Shared offer 0](https://preprod.cardanoscan.io/transaction/540bab44cd06eb0be00c8016bf4340f53334845b1f03f3721ec5bef21c88c3fd) | `addr_test1wpctqyhvvwwdteqsdmuknjy7dfydq2p99j6x3mfslnm4t0q572zed` | `70b012ec639cd5e4106ef969c89e6a48d028252cb468ed30fcf755bc` |
| [Shared offer 1](https://preprod.cardanoscan.io/transaction/c4460b206bfd23cbd28ae2d596daff9ea5c6b5a4b3c605e0e08494524b4072a3) | `addr_test1wrcwqzv7edxl6gvzxd83nk5zdvfqthq0hlmge6vwlq839xcm0p0kg` | `f0e0099ecb4dfd2182334f19da826b1205dc0fbff68ce98ef80f129b` |
| [Shared pool](https://preprod.cardanoscan.io/transaction/b2ceaf4c75632c4f91cb4a819446514df0edd97f6dde99e028d224b300187915) | `addr_test1wzgtryqzr5n248fmx4rjpxtyac5unq5ela5t2yyyygnmgcgjhm050` | `90b190021d26aa9d3b3547209964ee29c98299ff68b510842227b461` |
| [Payment hold](https://preprod.cardanoscan.io/transaction/a7dde42b6129bd2dae56980f8ea1cda55b11786ec2ce913cd170a4b2dc0d6b90) | `addr_test1wp83yjduqwtt8hpvx77lw9pacqajum7pl8t2ss7tvr7ftps0eluyd` | Spend only |

With `just` and Aiken installed, run `just -f cardo/justfile proof` to compare the earlier scripts with the [registry](cardo/cardano/preprod-registry.json) and read 22 historical transactions through Koios. [Evidence and limitations](cardo/docs/validator-proof.md)

</details>

## Verify the funding policy

Run the [validator tests](cardo/cardano/treasury/validators/treasury.test.ak) with Aiken. The second command also requires `just`, npm and Docker. It runs the compiled policy through Lucid and checks the card and ledger results together.

```sh
aiken check -D cardo/cardano/treasury
just -f cardo/justfile proof-cards
```

[Full test suite](cardo/README.md#manual-setup-and-tests) · [Team approvals and receipts](cardo/platform/README.md) · [Cardo CI workflow](.github/workflows/cardo.yml)

## Team and prior work

Built by [NachoEstevo](https://github.com/NachoEstevo) and [MauroProto](https://github.com/MauroProto).

The team began the landing page, subscription controls, reserve contracts and shared-wallet experiments before the hackathon. With permission to reuse that work, the team built the card funding policy, personal and business spending controls and integrated walkthrough during the event. Only work developed during the event is submitted for review.

[Credits and scope](docs/cardo-credits.md) · [Business model and assumptions](cardo/docs/pitch.md)
