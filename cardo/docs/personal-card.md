# Personal card review

## Check the results without a wallet or issuer account

Run these commands from the repository root with Node.js 22.13 or newer.

```sh
cd cardo
npm run proof:issuer
npm ci --prefix cardano --ignore-scripts
npm run test:preview
npm run test:issuer
```

The first command works offline before any install. It reads a
[reconstruction of the December 12 sandbox exercise](../platform/personal/receipt-example.js)
with fictional IDs. It uses the sandbox history parser and the same statement
checks as the issuer rehearsal. Look for `source: fixture`, `historyMatched`
and a remaining balance of 102 USD cents. This checks the supplied records.
It cannot verify that the issuer processed an order.

For the browser view, choose **Inspect an IZIPAY sandbox example** below
the estimate in either read-only mode. Change the target amount and compare
the updated estimate with the unchanged historical example. Each has its own
fee assumptions. No sample price sets the current issuer tariff.

The price tests check the arithmetic, expiry and signature on a dry quote.
The issuer tests use generated keys, sandbox responses and temporary SQLite
journals. They check that the same signed transaction is inspected after a
lost response, that duplicate events cannot update a balance, and that the
charge matches the original card, transaction ID, currency, amount, merchant
and balance. No provider credentials are read by these tests.

For a live network read, use `just -f cardo/justfile preprod` from the
repository root. The local server on port 4194 reads [Koios Preprod](https://preprod.koios.rest/).
Open the [landing](http://127.0.0.1:4301/), choose **Preview costs** and
look for a block number and time. A wallet is optional. **Estimate fee with
Lace** asks the wallet for read access and compares selected ADA inputs to
Preprod. A generic testnet network ID alone cannot distinguish Preprod from
Preview. The browser receives an estimate, never a transaction to sign.

The separate NEAR 1Click price uses sample card fees. If NEAR is offline or
the quote cannot be verified, the screen shows the fee example without an
ADA price. The estimate expires after one minute. Stop the app with **stop**
before starting another mode.

## Optional authorized sandbox

Only the account holder should run this exercise. It consumes IZIPAY test
balance and a test card slot. Keep it separate from the local team trial.

1. Supply `IZIPAY_SANDBOX_KEY` and `IZIPAY_SANDBOX_SECRET` to a private child
   process. Use a dedicated, independently funded sandbox account. From
   `cardo/`, run `npm run check:izipay` to read that account's current prices
   from [GET /balance](https://izipay.me/api-docs/). Set `CARDO_TARGET_USD`
   and `CARDO_PURCHASE_USD` before first launch to choose other amounts.
   The [example](../platform/sandbox-example.js) sets a target and a test
   purchase. The service calculates the gross amount from provider fees.
2. Run `npm run personal:sandbox`. Open the private shortcut at
   `~/.kado/personal/sandbox/open.html` in the browser with Lace. It contains
   a temporary access token. Never share the file or record its contents.
3. Connect a Preprod account with at least 3.5 tADA in confirmed, ADA-only
   inputs controlled by one key. Verify both outputs return to your wallet,
   one for 2 tADA and one for change. The network fee is capped at 0.5 tADA.
   Only the holder signs. Decline any other request.
4. After two blocks of depth select **Get card**, **Top up** and **Test
   purchase** in order. Reload and compare the history with the balance.
   These are sandbox operations. The Preprod self-payment does not supply
   USD, convert currency or pay a merchant.
5. Stop with Ctrl+C. Keep the private journal in place on restart. A change
   of test account or scenario requires a separate authorized review.

## If a reply is lost

Select **Check status** on the existing order. Do not repeat the write,
change the run ID, reset storage or sign a second payment. The journal
saves intent before the call. The status check looks up the original
transaction, card reference or top-up ID. Never infer success from a balance.

If the original top-up ID was lost, the account holder must first match the
original client reference and card with the issuer. Only then put the
verified `order` (the original reference with its `_load` suffix), `card`
and `topupId` in a private `recovery.json` beside the journal. Cardo checks
the binding, queries that one ID and reconciles the statement before credit.
Leave it under review if any identifier is unavailable.

The [webhook receiver](../platform/issuer-events.js) verifies HMAC over the
original bytes before parsing JSON and deduplicates signed event IDs.
Notifications trigger review only. Local tests use loopback. The ordinary
app never opens a tunnel or registers a webhook.

## What the prior rehearsal proved

On December 12 the team reported a Preprod self-payment of 2 tADA with a
0.172893 tADA fee. The separate IZIPAY test balance covered $10.00 issuance
and a $10.42 gross load. The card received $10.01. An $8.99 simulated
purchase left $1.02. These figures describe that test only. Confirm current tariffs separately. No live purchase or Mainnet funding is enabled by the launcher.
