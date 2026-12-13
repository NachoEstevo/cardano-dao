# Cardo

**[Watch Cardo on YouTube](https://youtu.be/4VYPp-2YJIU)** ·
[Download the 30-second launch video](cardo/docs/cardo-launch.mp4) ·
[Open Cards](https://cardo-web-production.up.railway.app/app#card)

Cardo lets a cardholder estimate the cost of a card and a top-up in ADA.
Companies can set employee limits, require a second approval and match
the funding order to a receipt. The [hosted app](cardo/railway/README.md)
offers free estimates and a limited live checkout with real fees.
The local walkthrough below uses simulated funds.

**[View all 12 personal and business screens on GitHub](cardo/docs/screens.md)** ·
[Read the three-page project brief (PDF)](cardo/docs/cardo-project-brief.pdf) ·
[Run the interactive app](#try-the-complete-card-flow) ·
[Set up the shared site](cardo/deploy/README.md)

[NachoEstevo](https://github.com/NachoEstevo) and
[MauroProto](https://github.com/MauroProto) built Cardo. See the
[Cardo pitch (PDF)](cardo/docs/cardo-pitch.pdf), [monthly model](cardo/docs/pitch.md)
and [team credits](docs/cardo-credits.md). The model tests a $129 monthly
subscription for ten active cardholders. Actual pricing and demand remain open.

The card policy, spending controls and receipt checks build on the team's
earlier landing and payment experiments. Those experiments predate the event.
The original [Cardao Build application](#cardao-build), [pitch](pitch.pdf)
and deployment records remain available separately.

[![Cardo checks](https://github.com/NachoEstevo/cardano-dao/actions/workflows/cardo.yml/badge.svg)](https://github.com/NachoEstevo/cardano-dao/actions/workflows/cardo.yml)

## Try the complete card flow

Use Node.js 22.13 or newer, Aiken 1.1.24, just and a running Docker Linux
engine. Run this command from the repository root.

    just -f cardo/justfile present

On Windows with PowerShell 7, you can skip installing just. Run
`pwsh -NoProfile -File cardo/cardo.ps1 present` from the same directory.
With npm alone, use `npm --prefix cardo run launch:present` with the same
Node, Aiken and Docker prerequisites.

Open [Cardo](http://127.0.0.1:4301/) and choose **Open Cardo → Try Cardo**.
Use **Get card**, add $20 at the fixed rate and spend $8.99. Reload to
check the $11.01 balance. Switch to **Orbit Studio → Check amount**.
Compare $700 and $701 against the same funding limit. Expand **Cardano**
to inspect the validator result. The trial uses PostgreSQL, a local
Cardano emulator and simulated funds. It needs no wallet or issuer account.
Use fictional data. Type **stop** before switching modes.

Choose **For teams → Try business** to start directly in the company dashboard.
On a phone, **More** opens the rest of the workspace menu. If the main button
says **View screens**, you opened the standalone site. It shows sample screens.
Use the full trial above to create cards, approve requests or save changes.

For a shared demo, use the [VPS setup](cardo/deploy/README.md). It serves
the landing, both card flows and the API on one protected HTTPS site.
**Preview costs** reads a Preprod block, requests a dry price estimate
and lets you inspect a sample issuer statement without a wallet.

[90-second guide](cardo/docs/rehearsal.md) · [Company approvals and receipts](cardo/platform/README.md) · [Local node](cardo/cardano/yaci/README.md)

## Run Cardo on Preprod

From a clean clone with Node.js 22.13 or later, npm and just, run

    just -f cardo/justfile preprod

For PowerShell 7 without just, use `pwsh -NoProfile -File cardo/cardo.ps1 preprod`.

Open [the landing](http://127.0.0.1:4301/), select **Preview costs** and
look for **Cardano Preprod**. The server checks a recent block with Koios.
With Lace on Preprod, **Estimate fee with Lace** checks selected inputs
and estimates the fee for a 2 tADA self-payment. The preview cannot sign,
submit or create an issuer order. A price is an estimate, never a transfer.

Public Koios works without a key. Optionally copy [the example](cardo/.env.example)
to `cardo/.env.local` and supply your own Koios token. Keep it on the server.
For a reproducible review without IZIPAY or Lace, follow the
[fixture walkthrough](cardo/docs/personal-card.md). Open **Inspect an
IZIPAY sandbox example** to reconcile a dated test statement with
fictional IDs. The statement stays separate from the current estimate.

## Preview a personal card

Use Node.js 22.13 or newer. From a clean checkout run

    cd cardo
    npm ci --prefix landing/a-sala-oscura --ignore-scripts
    npm run personal

Open [Cardo](http://127.0.0.1:4301/) and choose **Preview costs**. Enter a
desired balance in USD and choose **Update estimate**. Cardo calculates the
gross top-up from sample fees and requests a signed, dry NEAR 1Click price.
If pricing fails, only the fee example remains. No wallet, issuer account or
real funds are needed. Type **stop** in the terminal to quit.

## Verify the card funding policy

Run the checks from the repository root. The [Aiken validator](cardo/cardano/treasury/validators/treasury.ak)
uses ContractsLibrary v0.1.0 to check who authorized the release. The
[team's tests](cardo/cardano/treasury/validators/treasury.test.ak) cover
signers, recipients, limits, expiry, pause and recovery.

```sh
aiken check -D cardo/cardano/treasury
```

Use Aiken 1.1.24. With Docker running, use `just -f cardo/justfile proof-cards`
to execute the compiled policy through Lucid and check the paired card
and ledger results in the emulator. Cardo has no confirmed public
deployment of its card funding policy. The earlier experiments and
Cardao Build have separate Preprod records below.

For the [full test suite](cardo/README.md#manual-setup-and-tests), run K51
after the locked installs. The root `just build` and `just test` still cover
Cardao Build, including its own Yaci integration. Run each local chain
separately. Use `git rev-parse HEAD` to check the full commit under review
and inspect both workflows on that commit.

## Earlier Preprod contracts

The team used these scripts on Preprod before the event for subscription and shared-balance exercises. They are independent of the Cardo funding policy. The links open historical transactions. A spent output can still prove past execution. No test address here is a deposit destination.

Run `just -f cardo/justfile proof` to build the earlier validators, read 22 public transactions through Koios and compare the derived addresses and policy IDs with the [registry](cardo/cardano/preprod-registry.json). This is read-only. A failed network check does not count as a verified result. [Evidence and limitations](cardo/docs/validator-proof.md).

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

# Cardao Build

[![CI](https://github.com/NachoEstevo/cardano-dao/actions/workflows/ci.yml/badge.svg)](https://github.com/NachoEstevo/cardano-dao/actions/workflows/ci.yml)

Cardao Build lets a Cardano community fund software one milestone at a time.
Contributors buy units in a campaign. Named approvers authorize payments to the
developer as work is delivered. If the funding deadline passes before all
units sell, or a funded milestone expires unpaid, anyone can return every
contributor's unspent share in one transaction.

**[See where 1,000 tADA went](https://rally-cardano-preprod.vercel.app/#/campaign/27e0ee0b3a624aaf5e6fdda354f032205b0788a7f66220b127c8061fdc6cb258).**
Two backers approved the first delivery. After the next deadline, a different
wallet returned their remaining funds. Open the receipt without a wallet to
check the payment, evidence, signatures and refund.

[Replay the five transactions](docs/milestone-preprod.md) · [Full refund example](docs/four-wallet-preprod.md) · [Deployment registry](off-chain/src/deployments.ts)

**[Did the developer agree to the job?](https://rally-cardano-preprod.vercel.app/#/campaign/e714c41bd7c33788d66633c3ba082d0c3f929aafee0cb85728f19dbdede1981d)**
Four keys signed the launch before anyone contributed. Both buyers had to
approve the delivery again for the developer to collect 98 tADA. A fifth
wallet paid the network fee. [Check all five roles](docs/joint-launch-preprod.md).

[Explore past projects and refunds](https://rally-cardano-preprod.vercel.app/#/history) to compare what each developer address received.
The history includes an earlier test in which the team approved a broken
evidence link and then returned the unpaid balance.

**[Can a 75% backer spend alone?](https://rally-cardano-preprod.vercel.app/#/clubs)**
Two teams paid for a reporting tool. The developer shared later sales with
the backers. Compare [a vote by both members](https://rally-cardano-preprod.vercel.app/#/club/0e09be5afd76ad54a88395acebac5dd3b0d6d40868b73e9e4f5b749b75ec8908)
with [a vote by the largest member alone](https://rally-cardano-preprod.vercel.app/#/club/52f7cff9626aa7d5c3a550a8f870a1ad68d585be52caf399dd3547528741ebfc).
Both rounds settled on Preprod. Our team controlled the test wallets.
[Follow the money and replay the two votes](docs/club-preprod.md).

**[Run a service with the same team](https://rally-cardano-preprod.vercel.app/#/treasuries).**
Two members deposited 100 tADA. A buyer paid 20 into the pool. A vote paid
one reviewer 10. The larger member could not push through another 15 alone.
[Check the final split](https://rally-cardano-preprod.vercel.app/#/treasury/d210499ab8f33bd766fb4c9d5509ba5f12aa99629add933b84ed415ec6ed73b6)
or see [what happened when one member never joined](https://rally-cardano-preprod.vercel.app/#/treasury/91c2b8e40822ea0340118a79425d6479bacfecd636acec2d8a154bc1e945f638).
The [five-wallet ledger](docs/treasury-preprod.md) accounts for every lovelace.

**[What if a backer declines the delivery?](docs/venture-preprod.md)**
In the new backer projects, only approving backers pay when the vote passes.
They share later sales through the contract and may receive nothing.
The Preprod checkpoint lists one confirmed refund and four open test projects.

[Use the app](docs/using-the-app.md) · [Operate Preprod](docs/preprod.md) · [Campaign specification](spec/campaign.md) · [Project pitch (PDF)](pitch.pdf)

[Release checklist, two-minute walkthrough and Mainnet gates](docs/release-plan.md)

## Run the app locally

Use Linux or WSL2 with Git, npm, Node.js 22.12 or later, Aiken v1.1.24 and
`just` 1.37 or later. The CI workflow includes the pinned Linux toolchain.
[Aiken download](https://github.com/aiken-lang/aiken/releases/tag/v1.1.24) · [Install just](https://just.systems/man/en/installation.html) · [CI setup](.github/workflows/ci.yml)

```sh
git clone https://github.com/NachoEstevo/cardano-dao.git
cd cardano-dao
just -f frontend/Justfile preprod
```

This command builds the validators and starts Vite on Preprod even if a local
devnet is configured. Public Koios works without a key. To use another provider,
copy [frontend/.env.example](frontend/.env.example) to `frontend/.env.local`
and set either `DEMETER_API_KEY` or `BLOCKFROST_API_KEY` before starting Vite.

Open the local URL that Vite prints and select **See worked example**. Under
**Follow the money**, switch between **Milestone 2 missed** and **All delivered**
to see how the payments and refunds change. To connect Eternl or Lace, find your campaigns in
**Dashboard** or follow a practice campaign, see the [wallet guide](docs/using-the-app.md).

## Cardano Preprod deployment

Use test ada only. These contracts are unaudited. Compare the compiled hashes
with the [deployment registry](off-chain/src/deployments.ts) before signing.

| Contract | Script address | Policy ID |
| --- | --- | --- |
| Campaign | `addr_test1wzfjw4lgk4z8yaths02k7yuady6pnvpc5zdkj3n4fnj8n7qss73e0` | `932757e8b54472757783d56f139d693419b038a09b6946754ce479f8` |
| Backer club | `addr_test1wqvvlaumgdvdh3qc4a3wjulzje48sxafam9daf7ymna5spge8qkjx` | `18cff79b4358dbc418af62e973e2966a781ba9eecadea7c4dcfb4805` |
| Member treasury | `addr_test1wrzjvfqaqlwvdm7h9k4y3nr0kkjmkny9znju4sux4ltfmegeazq08` | `c526241d07dcc6efd72daa48cc6fb5a5bb4c8514e5cac386afd69de5` |
| Settings | `addr_test1wz2gvu0he06xw5xzsnujwu4hhang446es68d5j62yn9qfrsvl4z9l` | `948671f7cbf46750c284f92772b7bf668ad759868eda4b4a24ca048e` |

The [campaign script](https://preprod.cardanoscan.io/transaction/78f039529fb5dc4ca56881fea9efc766f0cf45705745af77e2a00452c2f5fbe5),
[club script](https://preprod.cardanoscan.io/transaction/88dba3f95da61f735111d57075de71b6435b88d89a8be7375fcb0ba169f43553),
[treasury script](https://preprod.cardanoscan.io/transaction/8c03d5a1ad617f4d14ff7ed816db6114a32ba1d71a2cd598e4e54414cae0cf7a)
and [original Settings output](https://preprod.cardanoscan.io/transaction/13b2e05fc00fc6dec3641f732f4704a1dc692408d3be92846ff682a74b173f02)
are at output index 0. Each campaign, club or treasury has its own asset name. Never
send funds directly to these addresses.

## What happens after a team delivers

The developer can open a [backer club](spec/club.md) between two milestone
payments. The club reads the live campaign once. It copies the original funders
and their weights without spending any project funds.

Suppose a customer pays 100 tADA for a hosted installation. The developer
receives 60 immediately. The club gets 40. Members can approve a single
10 tADA expense. At least two keys representing more than half of all units
must agree. After voting closes, anyone can distribute the balance to the
original funders. No vote leaves all 40 for them. The expense is capped at
25% of the treasury.

Only purchases through the club count. A customer pays upfront and relies on
the seller for delivery. The club grants no ownership or guaranteed income.
The [transaction builders](off-chain/src/club-transactions.ts) are for Preprod
and the local devnet. See the [limits and payout rules](spec/club.md).
For an interactive test, open **Explore → Explore backer clubs**. To open a
round, connect the developer wallet to a fully funded campaign with at
least one paid and one pending milestone. [Wallet walkthrough](docs/using-the-app.md#backer-clubs)

## Running a shared service

Two to eight teams can open a separate [member treasury](spec/treasury.md).
Each deposits an agreed amount. If anyone misses the funding deadline, any
wallet can send the deposits back. Once everyone joins, the treasury can
charge a fixed price for a service and pay invoices. Two keys representing
more than half the units must approve each invoice. The group can spend at
most a quarter of the original target per invoice and half in total. Each
member can propose once. Members cannot exit early.

After expiry any wallet can resolve the last invoice and distribute the
balance. The founder gets a separate 15 tADA reserve back. The treasury
uses ContractsLibrary Settings for admission, the DAO winner function for
votes and the Smart Wallet spending limit predicate for payouts. It does
not deploy the complete DAO or Smart Wallet validators. A key can represent
the same person as another key. Delivery, identity and future sales depend
on the participants. The group chooses its own end date. [Try a treasury](docs/using-the-app.md#member-treasuries)
or [replay the two Preprod outcomes](docs/treasury-preprod.md).

## How a campaign pays out

Ana puts in 250 tADA and Bruno puts in 750 tADA. The first milestone pays
300 tADA. At the campaign's 2% fee, the developer receives 294 tADA and the
protocol receives 6 tADA. If the second milestone expires unpaid, the remaining
700 tADA goes back to Ana and Bruno in proportion to their units.

![The app shows the 1,000 tADA example after one paid milestone. Ana gets back 175 tADA and Bruno gets back 525 tADA.](docs/images/worked-example.png)

| Stage | Who acts | What happens to the funds |
| --- | --- | --- |
| Creation | The sponsor sets the terms and supplies a reserve. | The contract fixes the goal, deadlines, developer, approvers and fee for the life of the campaign. |
| Funding | Contributors buy units before the funding deadline. | Each position records its units and refund address. Contributions stay at the campaign address. |
| Payment | Once all units sell, the required number of approvers sign for the next milestone before its deadline. | The contract pays the developer and any protocol fee. The final payment also returns the reserve to the sponsor. |
| Refund | Anyone can submit a due refund. A quorum of approvers can authorize an early one. | One transaction returns each position's share of all unpaid milestones, returns the reserve to the sponsor and closes the campaign. |

A campaign has one to four milestones and one to five approver keys. The
developer's payment key cannot be an approver. Approvers judge the work.
The contract enforces the payment terms. Every payout or refund needs someone
to submit the transaction and cover its network fee.

The default fee is 2% of approved milestone payments, with a contract maximum
of 5%. A calculated fee below 2 ada is waived. Creation and refunds carry zero
protocol fee. The [campaign specification](spec/campaign.md) covers the payout
formula, time limits and trust assumptions. The [pitch](pitch.pdf) explains how
the fee supports the project.

## Build and test

`just build` compiles the Aiken validator into `blueprint/plutus.json`, builds the
MeshJS library and CLI, and bundles the React app. For the complete test run,
install Yaci DevKit 0.12.0 using the [devnet guide](devnet/README.md), then run
this from the repository root.

```sh
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

This runs the validator, off-chain and frontend tests, then exercises the
protocol on a private Cardano chain. Requiring the devnet makes setup failures
visible. A cold run may download node and indexer binaries.

## Inside the repository

| Component | Responsibility |
| --- | --- |
| [Aiken validator](on-chain/validators/campaign.ak) | Mints one token per campaign. That token identifies the output holding the reserve and contributions. The same validator enforces payments and refunds. |
| [Club validator](on-chain/validators/club.ak) | Verifies the original campaign, splits each purchase, records votes and enforces the final distribution. |
| [MeshJS library and CLI](off-chain/src/) | Read live campaign state, build transactions and verify the transaction body before co-signing. |
| [React app](frontend/src/) | Connects to browser wallets, shows the proposed transfers and tracks a submitted transaction through confirmation. |
| [Campaign specification](spec/campaign.md) | Defines the roles, fixed terms, transaction outputs and invariants shared by these components. |

Cardao Build uses the `cardano-init` scaffold and ContractsLibrary Settings.
The Settings owner can change the rules for future campaigns. Existing
campaigns keep the terms recorded at creation.
[Project origins, component versions and licenses](docs/credits.md)

## Contributors

[@NachoEstevo](https://github.com/NachoEstevo) and [@MauroProto](https://github.com/MauroProto).
