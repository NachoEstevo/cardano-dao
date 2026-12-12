# Using Cardao Build

Open the [public Preprod app](https://rally-cardano-preprod.vercel.app/) or start a local instance. [README setup](../README.md)

## Explore without a wallet

1. From the home page, select **See worked example**.
2. Select **Milestone 2 missed**. The developer receives 294 tADA and the
   protocol receives 6 tADA. The refund returns 175 tADA to Ana and 525 tADA
   to Bruno.
3. If **Explore** lists live campaigns on your network and deployment, select
   a campaign's name. Check how much it has raised, the **Milestones**, and
   **Terms on chain**. While funding is open, pick a number of units to preview
   what you could get back at each deadline.

Open [Project history](https://rally-cardano-preprod.vercel.app/#/history)
to compare past payments, refunds and club distributions. Select **Compare
this developer address** to match the exact payout address on that page.
The address filter runs in the browser. A different address can belong to
the same person. A history of payments cannot establish quality or identity.
Select **Older** for earlier pages. The index sorts by creation time and
can lag behind the chain. New activity can shift records between pages.

Each page checks the signed closing transactions for up to six campaigns
and six clubs. The aggregate token supply is never used to decide whether
money is still locked. Pending or unavailable records stay outside the
totals. If discovery is unavailable, the first page can still replay the
archived examples. Results are scoped to the records shown. Open the
individual receipt to compare explorer links. **View CSV** and **Copy CSV**
also work in browsers that restrict file downloads, subject to clipboard
permissions.

When you choose units, **Before you back this project** shows the sponsor's
own recorded contribution at that exact address, separately from the
reserve. It shows how much of your new contribution the first payment would
use and what approval power your wallet reports. If the developer key also
created the campaign, that key signed the brief. A different sponsor may
publish a project without a developer signature. A payment quorum can
approve poor work. Ask who holds each approval key before contributing.

The worked example uses fixed numbers. The footer reports the network and
latest block the provider returned. The release includes the public Preprod
deployment. Completed Preprod campaigns keep the same share link, which shows
their contributors, closing payouts and explorer receipts. For a separate test
instance, use that deployment's network. If you have its deployment
record, open **Network settings** on **Explore**. Under **Contracts**, paste the
record and select **Use these contracts**. [Preprod setup](preprod.md)

## Choose a chain provider

On public Preprod, the app uses public Koios by default without a key. If you
choose another provider, set `DEMETER_API_KEY` for Demeter or `BLOCKFROST_API_KEY`
for Blockfrost in `.env.local` at the repository root. Restart the app. The local
server reads the key and makes the provider requests. When the deployment loads,
**Network settings** on **Explore** shows the provider in use.

## Connect Eternl or Lace

1. Open the Eternl or Lace browser extension and select your test account. For
   the public pilot, set the wallet network to **Preprod**. Enable the wallet's
   dApp connection, also called CIP-30. [Eternl connection options](https://wiki.eternl.io/using-eternl/dapp-connection-options) · [Lace wallet FAQ](https://www.lace.io/faq)
2. Open Cardao Build in a regular tab in the same browser profile. Select
   **Connect wallet** (**Connect** on small screens), choose your wallet, and
   approve the connection in the extension. Select the wallet button again
   to check the network, address, and balance.
3. Use test ADA for every step. For public Preprod, request funds for your
   Preprod receive address. A local devnet uses funds from its own instance.
   [Cardano testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet)

A connected backer sees **A refund is available** in the dashboard when an unpaid deadline passes. Open the campaign to see the amount owed to this wallet, each payout address and the sponsor reserve. Any connected wallet can activate the whole refund. The sender pays the network fee. These notices appear inside the app.

## Contribute 10 tADA and get it back

This exercise uses one wallet as sponsor, contributor, and approver. Choose a
test deployment where creation is open and the minimum quorum is one. Fund
your wallet for the 10 tADA contribution, the sponsor reserve, network fees,
and collateral. The reserve stays in the campaign until it closes.

1. Select **Create**, then **Fill practice campaign** after connecting. Check
   the five-unit goal at 2 tADA per unit and the UTC deadlines. The preset sets
   funding about 10 minutes and the milestone about 20 minutes from when you
   fill the form. While editing the draft, fill it again to reset those dates.
2. Select **Sign and create campaign**. Check the reserve and network fee in the
   transaction review before approving in your wallet. Once you see **Your
   campaign is live**, select **Open campaign**.
3. Select **Contribute** on your campaign before the funding deadline. Set
   the number of units to **5**. Review **To the contract** and the refund
   amounts shown below the unit picker. Select **Contribute 10 tADA** and
   approve in your wallet. After confirmation, the campaign shows **Building**
   and 10 tADA raised.
4. Leave the milestone unpaid. A payment releases the contribution to the
   developer address, which can be a separate test address in the preset.
   Once the displayed milestone deadline passes, look for **Refund due**. Use
   the **Refresh on-chain state** icon on the campaign picture if needed.
5. Open **Who gets what** to check the refund address and amount. Check the
   sponsor reserve above it. Select **Review refund and fee**. The app builds
   the transaction and displays the exact network fee. Select **Sign refund in
   Lace** (or the connected wallet) and approve the same transaction there. After **Campaign refunded**, save the closing transaction ID. The
   contribution address receives 10 tADA and the sponsor receives the reserve.
   On Preprod, use the explorer link to check both outputs. The submitting
   wallet pays the network fee. The campaign closes and leaves the live list.

## Find your campaigns and next actions

Open **Dashboard** with your wallet connected to see live campaigns you sponsor,
back, develop for, or approve. **Up next** links to actions your wallet can take,
such as checking a milestone or getting an eligible refund. **Copy public key hash**
copies your public payment key hash to share with a sponsor who wants to name you
as an approver. Never share your recovery phrase or signing key.

After a campaign closes, it leaves the live list. Open the confirmed Preprod
receipt and choose **Save receipt** to keep a shortcut in **Dashboard**. This
stores only the public campaign title and ID under the current deployment in
this browser. Anyone using the same browser profile can see these shortcuts,
even without a wallet. Choose **Remove** to forget a link on this device.
It stays public on chain. If storage is disabled, use **Copy receipt link**.

## Invite the developer and reviewers to sign the launch

1. On the registered Preprod deployment, open **Create**. Ask the developer for
   a testnet payment address and each reviewer for the public key hash shown
   on their dashboard. The sponsor uses their own wallet's change address.
2. Choose **Who signs the launch?** Sponsor only remains available. With the
   developer option, the developer also accepts the terms. With the full team
   option, every reviewer must sign the launch, even if a later payment needs
   fewer keys. Roles can overlap. Check the list of distinct keys.
3. Choose **Review joint launch**. Check the reserve, network fee and amount
   of collateral at risk. Only the sponsor supplies those funds. Choose
   **Sign and prepare invitation**. Keep the inputs unspent until confirmation.
4. Pass the current link or file privately from one signer to the next. Each
   signer checks the exact same transaction, signs and passes on the updated
   copy. Starting again from the original copy loses subsequent signatures.
   The Preprod invitation lasts at most six hours and always expires before
   the funding deadline. Closing the page does not revoke a shared signature.
5. Anyone holding the completed transaction can review it again and choose
   **Send launch to Cardano**. Wait for confirmation before inviting backers.
   If a check fails just after signing, keep the tab open and reopen the signed
   copy in its text box. If submission was uncertain, check the transaction
   ID instead of sending another one.

[Compare the opening and payment signatures](joint-launch-preprod.md).
The app checks signed transaction bodies against the campaign terms. Chain
inclusion depends on the provider. The opening check remains separate from
the proof of delivery, payment or refund.

## Review a payment before signing

Once all units are sold, check the next deadline under **Milestones**. In
**Pay milestone 1** for the first milestone, enter a delivery reference under
**Link to the delivery**. Check the developer address and payout, any protocol
fee, and where the remaining campaign funds or reserve go.

For a public GitHub file, copy a permalink to a specific commit. Select
**Check file on GitHub**. Your browser sends only the repository, path and
version to GitHub's public API for this check. Read the file and test the
promised result. The check can confirm that a file exists at that version.
It cannot establish that the work is complete. Each person signing repeats
this review. If the API is unavailable, open the link independently before
choosing manual confirmation. A missing or mismatched file blocks signing
through this form. Correct the reference and collect fresh signatures.

**Correction from a Preprod rehearsal.** The team signed a
[payment](https://preprod.cardanoscan.io/transaction/8769e5f65fbddcfeb30854e78bbfff4745ff2db3cfa838c525ae8e3cbaae380c)
before checking whether the report existed in commit `f80c5a2`. It first
appeared in [the later commit](https://github.com/NachoEstevo/cardano-dao/blob/579225ed561d826e6ed55d927d7d19bfc2e4ec91/docs/milestone-preprod.md).
The signed reference and the 100 tADA payment remain on chain. Two approvers
[returned the unpaid balance](https://preprod.cardanoscan.io/transaction/fbf07fff0e939214291af13e4b449bfacc67b0da3302a5f3d6e5442651e8a156)
of 25 and 75 tADA and the sponsor's separate 4.49537 tADA reserve. The
browser guard protects future reviews. A different client can still sign
arbitrary text.

Select exactly the number of approvers shown in the form. If the form requires
one approval and your connected wallet is the selected approver, select the
**Pay** button with the displayed amount. Otherwise, select **Sign and get a
link for approvers**. Share it with **Copy link for approvers** or use
**Download file**. The initiating wallet provides any required collateral and
pays the network fee.

The next approver connects their wallet and opens the link. They can also select
**Sign a payment** in **Dashboard**. Paste the link or transaction text and
select **Open it**, or choose **Open a file instead** for a downloaded file.
Check the delivery. Expand **Everything it does** to review the recipients,
amounts, network fee, collateral, and expiry. Select **Sign as approver**.
Share the updated transaction if another signature is required. When all
approvals are present, select **Send it**.

**Refund everyone early** also requires the campaign's quorum. Once a refund
is due, any wallet with enough funds for the fee and collateral can submit it.

## Backer clubs

1. Select **Explore → Explore backer clubs** or [compare the two archived
   rounds](https://rally-cardano-preprod.vercel.app/#/clubs) without connecting a wallet. The
   [transaction log](club-preprod.md) explains what each test wallet did.
2. **Builder.** After a first milestone payment, open the original campaign
   with the developer wallet and choose **Open a backer club** before the
   next deadline. At least one milestone must remain unpaid. Use 2–8 original
   members with distinct payment keys, different from the developer's.
   Enter a service, price, treasury amount, one proposed expense, its
   recipient, the amount and two UTC deadlines. Check your separate 10 tADA
   reserve and the full list of members before signing. Share the exact
   club link. A campaign can have more than one club.
3. **Customer.** Review the offer, price, seller and treasury split. A purchase
   pays the seller immediately. Delivery is a matter of trust. Buyers have
   no automatic refund or vote. Only transactions through this club count.
4. **Member.** Open **Dashboard** to see your live clubs. Voting begins once
   sales close. The treasury must cover four times the proposed expense.
   Review its recipient before choosing yes or no. The latest confirmed
   ballot for each key counts. Changing a vote costs another network fee.
   Approval requires two keys and more than half of all units. One person
   can control several keys.
5. **Anyone.** Once voting closes, review settlement. Verify every output
   and pay the network fee to send all payouts together. Without a qualifying
   vote the entire treasury goes to the members. With no sales, only the
   seller's reserve returns. Reopen the same link for the signed history
   and CSV. An indexer can take time to show the burn.

If the network response is lost, keep the original transaction ID. This tab
can recover a pending club check after a reload when session storage works.
It cannot coordinate across tabs or devices. After expiry, check both wallet
history and the explorer before clearing the warning. A transaction may
already have paid before expiry.

## Member treasuries

Choose **Explore → Member treasuries**. [Follow two invoices](https://rally-cardano-preprod.vercel.app/#/treasury/d210499ab8f33bd766fb4c9d5509ba5f12aa99629add933b84ed415ec6ed73b6)
shows a successful deposit round. [Check a missed deposit](https://rally-cardano-preprod.vercel.app/#/treasury/91c2b8e40822ea0340118a79425d6479bacfecd636acec2d8a154bc1e945f638)
shows a full refund. Both receipts include a downloadable CSV. The
[transaction list](treasury-preprod.md) explains the test wallets and fees.

1. **Founder.** Choose **Start a treasury** or open a club and choose
   **Draft a shared treasury with these members**. A draft copies only
   addresses and units. Check who will sign first and edit the list. Set a
   service price, a deposit per unit, two spending limits, a voting window
   and UTC deadlines. All terms are public. The founder signs for their
   deposit plus a refundable 15 tADA reserve and the network fee. Share
   **Copy treasury link** with the other members after confirmation.
2. **Invited member.** Open the link or check **Dashboard** with the invited
   wallet. Compare your address, voting weight, spending limits and dates
   with the agreement. Choose **Review deposit**. No one can deposit for
   another member. If anyone misses the deadline, anyone can use **Review
   refunds** to send back all deposits and the reserve.
3. **Buyer.** Once everyone has joined, read the offer before **Review
   purchase**. The group receives the full price immediately. Agree on
   service delivery privately first. The purchase gives you no vote or
   automatic refund. Never put private customer details on chain.
4. **Member.** Propose one invoice for work by a nonmember. Give the amount,
   a public evidence reference and the exact recipient. There can be only one
   open vote. Check the evidence before voting. You may change your vote
   until the deadline. Two approving keys and more than half of all units
   are required. Whoever controls two keys may control both votes.
5. **Anyone.** After the vote, **Review resolution** pays the approved amount
   or clears a failed request. At expiry, resolve any outstanding vote first,
   then **Review settlement**. Check the member amounts and founder reserve
   before signing. The sender pays the network fee. No individual withdrawal
   is available during the term. You can receive less than you put in.

After confirmation, the same link opens a settlement receipt. Keep the
transaction ID if the index is slow. In the same tab, a reload can recover
the last settlement ID when session storage is available. Check its status
before attempting another action. A missing history and a missing live output
are different problems. The app can prepare a payment from a valid current
output during a history outage. If it sees a conflicting burn, it rechecks
the settlement and pauses signing on that output.

## Read the transaction status

| Status in the app | What to do |
| --- | --- |
| **Waiting for your signature** | Review and approve the request in your wallet. |
| **Signed, not sent yet** | For a shared payment or early refund, collect any remaining signatures. When they are all present, select **Send it** in the signing view. |
| **Sending to Cardano** or **Sent, not confirmed yet** | Keep the page open while the app checks for confirmation. If it stops waiting, check the transaction ID before trying again. |
| **Checking whether it was sent** or **We could not tell whether it was sent** | The provider response is missing. Check the same transaction ID on the chain before signing again. |
| **Confirmed on chain** | Cardano included the transaction and its script succeeded. Use the receipt to check the amount and recipient. |
| **Failed on chain** | The script failed and the chain used collateral. Refresh the campaign before trying again. |

Use the **Copy transaction ID** icon on the receipt to keep the full ID.
On a public network, **View on Cardanoscan** opens that transaction on that
network's explorer. A missing explorer entry can mean the explorer is still
catching up. Confirm the earlier transaction's status before rebuilding or
signing again. If the receipt offers **Check again**, it refreshes the campaign
state.

## Fix common problems

| What you see | What to check |
| --- | --- |
| Wallet list is empty | Open the app in the profile with the wallet extension. Check its dApp access for the app, unlock the account, and select **Check again**. |
| **This wallet is on Mainnet**, **This wallet is on another network**, or **Wrong Cardano network** | Select the intended network in the extension and reconnect. For the public pilot, use **Preprod**. |
| **We could not verify the network of this wallet** | Refresh the wallet and check whether the app can reach the provider on the intended network. Reconnect after the provider can read the wallet's outputs. |
| **Insufficient tADA balance** or **Collateral is not set** | Check that your test account covers the amount, any reserve and fee, and that the wallet has a separate output containing only test ADA for collateral. Follow the wallet's collateral instructions. |
| **Wallet is still updating** | Open the wallet dialog and select **Refresh balance**. Wait for the balance to reflect the last confirmed action. |
| **Chain state changed** or **Transaction window expired** | Check the earlier transaction's status. Then use **Refresh on-chain state** and rebuild against the current campaign if the action is still available. |
| **Chain provider unreachable** or a campaign count marked unavailable | Check the configured provider, then select **Retry** on the list or detail page. The count becomes available when the read succeeds. |
| **Chain provider key rejected** | Check that your provider key matches the network. Restart the app after updating `.env.local`. |
| **Sign and create campaign** is unavailable | Check that the wallet is on the app's network and that your deployment has live Settings. **New campaigns are currently closed** means campaign creation is disabled by those Settings. |
| **Campaign not found on chain** | Check the campaign ID and active deployment. On public Preprod the detail page also checks for a confirmed closing spend. |

### Publish a verified demo receipt

Select **View a Preprod receipt** on the home page to inspect the [1,000 tADA campaign](milestone-preprod.md) without connecting a wallet. Expand **Brief, evidence and payment split** to compare the promised work with the evidence the approvers signed. Expand **Contributions and closing outputs** to match each refund to a recorded address. A receipt labelled **Archived Preprod receipt** uses saved public chain data. Use the explorer links to check inclusion independently.

From `off-chain`, run `npx tsx scripts/archive-receipt.mts CAMPAIGN_ID` after the closing transaction confirms. The generated record contains public Preprod indexer responses and transaction bytes. The receipt reader checks transaction body hashes, campaign inputs, milestone approvals and evidence, the token burn and payouts before displaying it. The same check runs in the frontend tests. New closures can also be read live.

The public build uses the default Preprod settings. Build the frontend, copy the **contents** of `frontend/dist` and `frontend/hosting` into an empty staging directory and deploy it to the Vercel project `rally-cardano-preprod`. The hosting directory supplies a same-origin route to the public Preprod indexer. Only compiled assets and hosting files belong in the deployment.
