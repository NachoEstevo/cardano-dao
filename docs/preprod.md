# Operate Cardao Build on Preprod

Use test ada throughout. Deploy Settings and the campaign reference script,
then create one open campaign and three campaigns for the refund walkthrough.

[Deploy with Eternl](#deploy-with-eternl) ·
[Sample campaigns](#plan-the-four-sample-campaigns) ·
[Local signing CLI](#use-the-local-signing-cli-for-deployment-or-seeding) ·
[Verify and record](#check-receipts-and-record-the-deployment)

Run the commands from the repository root in Bash on Linux or WSL2. Install
the [toolchain in the README](../README.md#run-the-app-locally) first.

```bash
just build-on-chain
```

Choose **Pre-Production testnet** in Eternl and **Preprod** in Lace. Activate
the intended account before connecting to the app. Fund its receive address
through the Preprod faucet. Check the funded address in the Preprod explorer.
Preprod and Preview both use `addr_test1` addresses.
[Eternl network settings](https://wiki.eternl.io/using-eternl/settings/app-settings) ·
[Lace network settings](https://www.lace.io/faq) ·
[Cardano testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet) ·
[Cardanoscan Preprod](https://preprod.cardanoscan.io/)

| Work | Browser wallets | Local signing CLI |
|---|---|---|
| Deploy the protocol | Prepare two unsigned transactions with the Eternl helper. Sign and submit each in Eternl. | Use `deploy` with an existing local test wallet and a supported provider key. |
| Create and operate campaigns | Connect a Preprod CIP-30 extension to the app. Use a funded account for actions that pay fees or supply collateral. | Configure an existing local test signing wallet for each role that signs. |
| Read or verify | Use the app and Cardanoscan Preprod. The app defaults to public Koios. | `status`, `campaigns`, and `campaign` need a supported provider key on Preprod. The signed-file `submit` command uses the same provider configuration. |

## Deploy with Eternl

If the repo already records the deployment you intend to use, go to
[Open the deployment in the app](#open-the-deployment-in-the-app).

Use the Settings owner's funded Shelley payment-key address. The helper
requires two separate ada-only outputs at that exact address for launch
funding and collateral. The local rehearsal used 50 tADA and 10 tADA. The
helper reads public Koios, checks Preprod network magic `1`, and evaluates
Plutus locally. Public Koios needs no key and rate-limits requests. Let the
indexer catch up with new funding and transactions. If it returns HTTP 429,
wait before retrying with the same directory. [Koios API tiers](https://koios.rest/tiers.html)

```bash
IFS= read -r -p 'Funded Eternl Preprod address: ' OWNER_ADDRESS
OUTPUT_DIR="$HOME/cardao-preprod"
mkdir -p "$OUTPUT_DIR"
just -f off-chain/Justfile prepare-eternl "$OWNER_ADDRESS" "$OUTPUT_DIR"
```

Use an empty directory for a new deployment. Reuse the same owner address
and directory for each later call. The helper reports the draft file, its
`txHash`, and the address of output `#0`. Amounts in the JSON summary are in
lovelace, with 1,000,000 lovelace per tADA.

Settings opens campaign creation with minimum quorum 1, at most 50
contributors, a 2% payout fee to the owner, and a 0 ms apply delay.

1. When the helper reports `status: unsigned` and `purpose: settings`, open
   **Send**, then **Transaction options** in Eternl. Paste the hex text from
   `settings.cbor` into the transaction import option. The file contains the
   entire unsigned transaction as one line of hex. Match the transaction
   ID, output `#0` address and deposit, network fee, change to the owner,
   and any collateral against the helper's summary. Sign and submit with
   the owner account. Save the confirmed transaction ID.
   [Eternl transaction import](https://wiki.eternl.io/eternl-updates-release-notes)
2. After Settings is confirmed and indexed, rerun the same `prepare-eternl`
   command. For `purpose: campaign-reference`, import the hex from
   `campaign-reference.cbor` and compare the same fields. The deposit at
   output `#0` stays locked at the campaign address. The local rehearsal
   used about 26 tADA for this output. Check the exact deposit reported by
   the helper before signing and submitting.
3. Once the reference transaction is confirmed and indexed, rerun the command.
   `status: confirmed` reports the Settings token and launch, the campaign
   address and script hash, and the live reference output. Save the confirmed
   summary and the `settings.json` written to the same directory.

Keep both `.draft.json` and `.cbor` files during the run. If a submission
times out, look up its original `txHash` on Cardanoscan Preprod and rerun the
helper in the same directory. It verifies indexed transactions and presents
an unconfirmed draft again only when it can reconcile its original inputs
and bytes. If it reports spent inputs, different rules, or a different owner
or blueprint, stop and reconcile the original records. Use the confirmed
reference output that the helper reports if it found an existing equivalent
publication.

## Open the deployment in the app

```bash
CARDANO_NETWORK=preprod INDEXER_URL= just -f frontend/Justfile dev
```

Open the printed URL in a regular tab with your wallet extension enabled.
The app defaults to public Koios through Vite. For a compatible Preprod
provider key, see [Using the app](using-the-app.md).

1. Open **Explore**, expand **Network settings**, and select **Contracts**.
2. Paste the contents of the confirmed `settings.json` into **Deployment
   record**, then select **Use these contracts**. Apply the same descriptor
   in every tab used for this deployment until the registry includes it.
3. Reopen **Network settings**. Compare **Contract**, **Policy**, and
   **Settings policy** with the campaign address, campaign script hash, and
   Settings policy in the confirmed deployment summary. You can skip the
   import in a fresh tab once the matching deployment is in the registry.
4. Check that the campaign list loads without a wallet. Connect the intended
   account with the wallet control before creating, contributing, or signing.

## Plan the four sample campaigns

Choose a sponsor who can fund creation and pay the first milestone transaction.
Use the sponsor and Ana as the two approvers. The Settings owner may also act
as sponsor. Bruno contributes, and the developer supplies a Preprod receiving
address with a different payment key from either approver. Developer payouts
need no developer signature.

Assign funded Eternl and Lace accounts for the app walkthrough. Each buys
25 units in A for 250 tADA plus the network fee. To demonstrate that a third
party can submit a due refund, use those same accounts for the refunds and
different accounts for Ana and Bruno. A wallet that submits a script
transaction also supplies collateral.

Use 100 units, a minimum contribution of 2 units, and two milestones priced
at 3 and 7 tADA per unit. Set the approver quorum to 2 and use this brief
for all four campaigns.

> Deliver a Cardano epoch CSV export in milestone one and a multi-pool
> report in milestone two.

Pick the deadlines in UTC when the wallets are funded. These offsets from
setup leave time to prepare the samples and keep A open.

| ID | Title | Funding ends | Milestone 1 ends | Milestone 2 ends | Intended state |
|---|---|---:|---:|---:|---|
| A | Epoch Reports - Open | 14 days | 21 days | 28 days | Funding at 50/100 units |
| B1 | Epoch Reports - Milestone 2 Refund (B1) | 60 min | 120 min | 150 min | Refunded with Eternl |
| B2 | Epoch Reports - Milestone 2 Refund (B2) | 60 min | 120 min | 150 min | Refunded with Lace |
| B3 | Epoch Reports - Milestone 2 Refund (B3) | 60 min | 120 min | 150 min | Refund due and still live |

Budget 750 tADA for Ana's three B contributions and 2,250 tADA for Bruno's,
plus fees and collateral. Budget separately for A, the four sponsor reserves,
and the sponsor's co-signing transactions. Confirm the required reserve in
each creation preview.

## Create and fund the samples with browser wallets

1. Have Ana connect her account and use **Copy public key hash** in the wallet
   dialog to give the sponsor her public payment key hash. The sponsor adds
   their own hash with **Use my key**.
2. With the sponsor connected, choose **Create**. Enter the title, brief,
   developer, approvers, quorum, goal, minimum, prices, and UTC deadlines.
   Check the sponsor address and the amounts under **Before you sign**, then
   choose **Sign and create campaign**. The app sizes the reserve from the
   terms. Record the actual reserve, the confirmed creation transaction,
   and the ID after `#/campaign/` in the **Open campaign** link. Repeat for
   A, B1, B2, and B3.
3. Open A in **Explore**. Enter 25 in **Units to buy** and contribute 250
   tADA using Eternl. Wait for confirmation and the updated campaign before
   making the same contribution with Lace. Keep the two transaction IDs and
   leave A open at 50/100 units with 500 tADA for milestones plus its reserve.
4. With Ana's account, contribute 25 units to each of B1, B2, and B3. After
   Ana's contributions confirm, have Bruno contribute the remaining 75 units
   to each. This puts Ana first and Bruno second in each refund. Check that
   each B shows 100/100 units before preparing a payout.

## Co-sign the first B milestone in the app

Finish and confirm one payment before preparing the next. Each payment
consumes the campaign output and uses an input from the fee payer.

1. Open B1 with the sponsor connected. In **Pay milestone 1**, enter a short
   evidence note such as `Milestone 1: Cardano epoch CSV export sample.`
   Select the sponsor and Ana. Check 294 tADA to the developer and 6 tADA
   to the Settings fee recipient. Choose **Sign and get a link for approvers**.
2. Send Ana the resulting link or JSON file. Ana can open the link in a tab
   pointed at the deployment. On her own app at `#/cosign`, she can paste
   the link and choose **Open it**, or select **Open a file instead**. She
   verifies the campaign, milestone, evidence, payouts, signatures, fee, and
   validity, then selects **Sign as approver** with her account connected.
3. Once both signatures are present, Ana chooses **Send it**. The transaction
   already includes the sponsor's fee and collateral inputs. Wait for
   **Confirmed on chain**, save the transaction ID, and refresh the campaign
   to verify milestone 1 is paid. Repeat for B2 and then B3.

After each first payment, the B campaign holds 700 tADA for the second
milestone plus the original sponsor reserve. Leave milestone 2 unpaid.

## Refund B1 with Eternl and B2 with Lace

Wait for each second milestone deadline. Open B1 with the funded Eternl
account and select **Refresh on-chain state**. When the campaign shows
**Refund due**, review the closing payouts and use the refund button showing
the amount to return. The submitting account pays the network fee and supplies
collateral. Wait for **Campaign refunded** and repeat on B2 with Lace.

Check the first three outputs of each B refund in this order. The fee payer's
change may follow them.

| Output | Recipient | Amount |
|---|---|---:|
| 0 | Sponsor | The original reserve shown at creation |
| 1 | Ana's contribution address | 175 tADA |
| 2 | Bruno's contribution address | 525 tADA |

The closing transaction burns the campaign token. The protocol fee is zero.
Keep A open and leave B3 live in **Refund due** for a later transaction.

## Use the local signing CLI for deployment or seeding

Use an existing local Preprod signing wallet per signing role. The CLI reads
`MNEMONIC` from its environment or the ignored `off-chain/.env.local`.
Keep those credentials local. The browser flows above can use the extension
directly. [CLI environment example](../off-chain/.env.example)

Set one provider key in the ignored root `.env.local`. Use
`DEMETER_API_KEY` for a Preprod project that works with this checkout's
Demeter Blockfrost-compatible host, `cardano-preprod.blockfrost-m1.demeter.run`.
The CLI also accepts an existing Preprod `BLOCKFROST_API_KEY` if its endpoint
is available. [Demeter Blockfrost service](https://demeter.run/docs/blockfrost)

```bash
export CARDANO_NETWORK=preprod INDEXER_URL= YACI_ADMIN_URL=
just -f off-chain/Justfile build
just -f off-chain/Justfile status
```

`status` shows the configured network and provider. When it finds a Settings
descriptor, it queries a chain tip and the live Settings output. Check the
Settings policy and campaign hash before signing. A public registry entry
takes precedence over a local descriptor for that network.

### Deploy with a local owner wallet

Use this path for a CLI deployment. It signs and submits with the configured
local wallet after confirmation at each prompt. Review the displayed deposits,
fees, and recipients. The defaults keep creation open and send the fee to the
local owner's change address.

```bash
just -f off-chain/Justfile deploy --fee 200 --min-quorum 1 --max-contributors 50 --delay 0
just -f off-chain/Justfile status
```

Keep `off-chain/settings.json` across runs. If submission is uncertain,
check the printed transaction ID in Preprod and rerun `deploy` in the same
checkout. It reconciles pending transactions and reuses confirmed Settings
and the reference script. Settings flags govern a new launch. For an existing
deployment, `status` reports the active rules. Save the public registry entry
and README table rows printed after `Deploy complete`.

### Prepare the CLI roles

Before the registry is published, copy the confirmed `settings.json` to
`off-chain/settings.json` in each role's checkout. Use the path from the
Eternl helper summary or the saved file in the CLI owner's checkout. If a
file already exists at the destination, check that it describes the same
deployment.

```bash
IFS= read -r -p 'Path to confirmed settings.json: ' SETTINGS_FILE
if [ ! -e off-chain/settings.json ]; then
  cp "$SETTINGS_FILE" off-chain/settings.json
fi
just -f off-chain/Justfile status
```

Use the public change address and payment key hash of each local signing
wallet. This reads the same configured wallet as the CLI and prints its
public identity.

```bash
(
  cd off-chain
  node --input-type=module <<'NODE'
import { deserializeAddress } from '@meshsdk/core';
import { createWalletFromEnv, loadEnv } from './dist/node.js';

const config = loadEnv();
if (!config.ok || config.env.network !== 'preprod' ||
    config.env.provider.kind !== 'blockfrost') {
  throw new Error('Configure your existing local wallet and a Preprod provider.');
}
const { wallet } = await createWalletFromEnv(config.env);
const address = await wallet.getChangeAddress();
console.log(address, deserializeAddress(address).pubKeyHash);
NODE
)
```

Fund the address used by each signing role. Give the sponsor Ana's public
payment key hash and the developer's Preprod receiving address. For senders
that need collateral, put ada-only funds in a separate output at the signing
address.

### Create the samples and fund the B campaigns with the CLI

Make four copies of [the campaign terms example](../off-chain/examples/epoch-reports.json).
Name them `A.json`, `B1.json`, `B2.json`, and `B3.json` in a directory
outside the repo. Replace the titles, brief, developer, two approver hashes,
quorum, and deadlines with the values from [the sample plan](#plan-the-four-sample-campaigns).
Set `reserveLovelace` to the string `"10000000"` for the 10 tADA reserve
used in the CLI rehearsal. Use ISO 8601 UTC timestamps ending in `Z` and
leave the milestone prices as lovelace strings. The sponsor defaults to the
configured local wallet.

Run the following in the sponsor's checkout for each terms file. Save each
confirmed creation transaction and the printed `ID` before moving to the
next campaign.

```bash
IFS= read -r -p 'Path to the campaign terms JSON: ' TERMS_FILE
just -f off-chain/Justfile create "$TERMS_FILE"
```

Use the browser steps for both contributions to A. For each B, run the first
`contribute` as Ana and wait for it to confirm before Bruno runs the second
from his checkout. Read the same B campaign ID into each terminal.

```bash
IFS= read -r -p 'Campaign ID: ' CAMPAIGN_ID
just -f off-chain/Justfile contribute "$CAMPAIGN_ID" 25
```

```bash
IFS= read -r -p 'Campaign ID: ' CAMPAIGN_ID
just -f off-chain/Justfile contribute "$CAMPAIGN_ID" 75
```

### Co-sign each first milestone with the CLI

With B1 fully funded, have the sponsor prepare and partially sign the
payment. Use a fresh output directory and go through the complete exchange
before preparing B2 or B3.

```bash
IFS= read -r -p 'Campaign ID: ' CAMPAIGN_ID
IFS= read -r -p 'Sponsor and Ana payment key hashes, separated by a comma: ' APPROVERS
COSIGN_DIR="$(mktemp -d)"
just -f off-chain/Justfile pay "$CAMPAIGN_ID" "Milestone 1: Cardano epoch CSV export sample." \
  --approvers "$APPROVERS" --out "$COSIGN_DIR/pay.json"
```

Send the saved payment JSON to Ana. In her checkout she verifies the campaign,
evidence, amounts, and fee, and checks for `Verification: PASSED` before
accepting the CLI prompt.

```bash
IFS= read -r -p 'Path to the payment JSON: ' PAY_IN
SIGNED_DIR="$(mktemp -d)"
just -f off-chain/Justfile sign "$PAY_IN" --out "$SIGNED_DIR/signed.json"
```

When Ana sees `Quorum: MET`, she sends the saved signed JSON back to the
sponsor. The sponsor submits it, waits for `Transaction confirmed`, and
checks the updated campaign before moving on.

```bash
IFS= read -r -p 'Path to the signed JSON: ' SIGNED_IN
just -f off-chain/Justfile submit "$SIGNED_IN"
just -f off-chain/Justfile campaign "$CAMPAIGN_ID"
```

Use the [browser refund walkthrough](#refund-b1-with-eternl-and-b2-with-lace)
to test both extensions. For a due refund on another expired campaign, the
CLI also accepts `just -f off-chain/Justfile refund "$CAMPAIGN_ID"` from a
funded sending wallet. Inspect with `campaign` first and wait for
`Status: DUE since`. Keep B3 available and confirm the other closings from
their receipts.

## Check receipts and record the deployment

After a browser action, use **Copy transaction ID** or **View on Cardanoscan**
on the receipt. The CLI prints the transaction ID after submitting or
confirming. If the app reports an uncertain submission, retain the original
ID and check it before signing again. In Preprod, use the confirmed transaction
to compare inputs, recipients, outputs, fees, and script execution status.
A closed campaign drops out of the live list. Its closing transaction remains
the record of the refund. [Cardanoscan Preprod](https://preprod.cardanoscan.io/)

Before recording the deployment, check the Settings token and datum at the
live Settings output. The asset unit is the Settings policy ID followed by
the hex token name `73657474696e6773`. Confirm the reference output holds
the campaign script and remains unspent. Compare the campaign hash with the
compiled blueprint derivation shown by the app or CLI.

In [the deployment registry](../off-chain/src/deployments.ts), fill
`DEPLOYMENTS.preprod` with the following confirmed data. The CLI prints this
entry after a successful `deploy`. For the Eternl path, use both the saved
descriptor and the helper's final summary.

| Registry field | Source |
|---|---|
| `settings` | Take `seedUtxo`, `authKeyHash`, `applyDelay`, and `launchTxHash` from `settings.json`. The descriptor's `network`, `networkId`, and `policyId` may also be kept under `settings`. |
| `scriptHash` | Use `campaign.scriptHash` in the summary. |
| `referenceScript` | Use `campaign.reference` in the summary. Copy both `txHash` and `outputIndex`. |

Add the Settings and campaign script addresses, policy IDs, Settings token
unit, launch transaction and reference outpoint to the README. Use the Settings
address and policy from the helper's `settings` summary if you used Eternl.
The campaign policy ID is its script hash. Record the four campaign IDs, UTC
deadlines, and links to their latest confirmed receipts.
Link both A contributions and the B1 and B2 refunds. Check that A is still
open and B3 is expired with its campaign token still live. The campaign
address can contain multiple campaigns, so identify the samples by token ID.

Start the app from the updated checkout in a fresh tab. In **Explore** under
**Network settings**, compare the bound campaign address and policy hashes
without applying a deployment override. Open A and B3 without a wallet. Run
the [build and devnet tests](../README.md#build-and-test) on the exact release
candidate.
