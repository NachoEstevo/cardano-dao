# Try Cardo

Create a personal test card, load $20, spend $8.99 and find the same purchase after a reload. The app uses a private PostgreSQL database and a Cardano emulator. The cards, conversion, purchases and funds are simulated. No issuer credentials or wallet are required.

## Start locally

To start the landing and the app together, use the [presentation guide](../docs/rehearsal.md).

Use Node 22.13 or later, Aiken 1.1.24 and Docker with Linux containers. Run all commands below from `cardo/`.

```sh
npm ci --prefix cardano --ignore-scripts
npm ci --prefix platform --ignore-scripts
npm run cards
```

Open [localhost:4192](http://localhost:4192/) in Brave or Chrome. Use `localhost` for the browser session and passkeys. Set `KADO_CARDS_PORT` to change the port. Start in a shell without provider credentials.

Type `stop` in the terminal to discard the database. A browser reload keeps your history. A server restart starts over. A passkey saved by your device can outlive the trial. Choose **Try Cardo** to skip registration.

For a rehearsal that survives a server restart, use `npm run cards:saved` **from the start**. Type `stop`, wait for the process to exit, then run the same command from the same machine. Reload the same tab. The local Docker volume `kado-cards-pg16-local` preserves the database and receipts. The container stops on exit. Only one server can open the profile. Use `KADO_CARDS_PROFILE` to choose a different profile before starting, for example `rehearsal`.

Use fictional data. Saved sessions expire after eight hours. A **Try Cardo** session has no sign-in credential. Use a passkey account for longer-lived access. The browser remembers only the active workspace and account IDs in session storage and checks membership again after reload.

## Run the app on a local Cardano node

For a live walkthrough with blocks, start this command from PowerShell 7 on Windows with Docker Desktop, the `desktop-linux` context, Aiken and `just` available. Leave ports 4192, 18000 and 18080 free. Start only one Cardo server.

```powershell
just -f justfile yaci-app
```

Wait for the Cardo URL. Open [localhost:4192](http://localhost:4192/), then **Demo** to confirm **Funding · Yaci devnet**. Follow the personal steps below. Allow a few blocks for each order. Keep the tab open or reload while it confirms. Choose **Funding → Card top-up → Cardano · Yaci → Verify payment**. The server reads the opening, payment, spending instruction and recovery from the local indexer and checks them against this order. A check never credits a card.

Each order uses fresh test keys, at most 340 test ADA and three transactions. The returned minimum goes to the disposable test owner. The DEX, bridge, card and purchases remain simulated. Monthly company limits still use the emulator. A successfully verified Cardano payment covers only the local Cardano step.

Type `stop` and wait for the command to exit. Both the devnet and the database are temporary. Saved profiles are available only in emulator mode.

## Personal

Move the pointer over the card or drag across it on a touchscreen. With keyboard focus on the card, the arrow keys tilt it and Escape resets it. Card details require a separate confirmation. Reduced motion keeps the card still.

1. Choose **Try Cardo**. Open **Get card**, keep **Fixed rate**, review the $10 test fee and choose **Create card**. Wait for **Active**.
2. Open **Details** and choose **Show details**. Only the last four digits of the test card are available. Passkey accounts require a fresh verification. Close the sheet.
3. Choose **Add money** and leave $20 as the amount to receive. Review the $20.62 gross amount, $0.62 fee and $20.00 credit. Confirm. Wait until **Card available** shows $20.
4. Open the top-up under **Funding**. Expand **Cardano** for the block, output and order commitment. The test release is one step in the funding order. The card balance changes after the simulated issuer confirms the credit.
5. Choose **Make a purchase**, keep Spotify and $8.99, then choose **Pay**. Reload. Check for one purchase and $11.01 available.
6. Open Spotify and choose **Check next payment**. The same purchase would leave $2.02. Change the amount to $20 and check again. The app offers to add the missing $8.99. This compares today's balance after holds. It does not detect a renewal or schedule a debit.

### Recover a lost reply

On an active personal card from **Try Cardo**, open **Demo → Try an interrupted top-up**. Confirm $20. The processor commits the movement. Cardo keeps the prior available amount while the response is missing. Reload, open **Payment under review** and choose **Check status**. Cardo matches the original receipt, credits $20 once and closes the incident. A missing receipt keeps the operation under review. The status check never sends the payment again.

### Try a return

Choose **More → Return funds** with the card active. After a full return the card shows $0 and the Cardo balance shows $11.01. Reuse this balance in **Pay from** or choose **Withdraw** to simulate receiving 11.01 USDCx in the test wallet. Only this local exercise uses a fee-free 1:1 withdrawal. It never initiates a real exchange or payout.

**Freeze** prevents new test purchases. Retire a frozen card from **More** once the balance and outstanding holds are zero. Even a residual cent requires review. A refund received after retirement remains visible for review and cannot be spent on a replacement card.

## Company

1. Select **Orbit Studio** from the account menu or choose **For business** on the welcome screen. Choose **Check amount**. The team has used $300 of its $1,000 monthly budget. Try $700, then $701. Expand **Cardano** to see both checks run against the same output without signing or moving funds.
2. Choose **Switch tester**, then **Noah Reed**. Approve Alex Morgan's pending $60 request. The gross funding reduces the remaining budget to $640. The receipt shows the previous state and the release output.
3. Switch to **Alex Morgan**. The test card receives $58.40. The $100 monthly funding limit has $40 left. Request another $60 and verify the rejection.
4. Make a test purchase. Open it, select **Add receipt** and attach a sample JPEG or PNG. You can also choose **I don’t have a receipt** and explain why. Switch to **Maya Chen**, open **Transactions**, filter by **Submitted** and review the expense. Choose **Reviewed**, apply the filter and open **Export CSV** to check the row count before downloading. Return to Personal and check that the company purchase is absent.

In Yaci mode, try an additional treasury deposit. Have Maya select **Add money** and request $20. Switch to Noah and approve **Treasury funding**. Open the completed receipt and choose **Cardano · Yaci → Verify payment**. Two disposable signing keys authorize this release. Maya's treasury gains $20 and the employee allocation budget stays unchanged.

The company limit applies to gross funding. Merchant authorization limits and subscription cancellation are outside this trial.

## Check Cardano and pricing

- **Cardano** on the Personal screen can read Lace or Eternl via [CIP-30](https://cips.cardano.org/cip/CIP-0030). Balances stay in the browser. Only the exact [USDCx mainnet asset](https://www.circle.com/blog/usdcx-on-cardano-now-available-via-circle-xreserve) counts. A balance check cannot sign or fund a transaction.
- Select **Live estimate** for public [Minswap](https://docs.minswap.org/developer/aggregator-api) and [NEAR 1Click](https://docs.near-intents.org/integration/distribution-channels/1click-api/swap-types) prices. The optional wallet comparison checks USDCx and ADA separately. Allow extra ADA for network fees. **Use this estimate** spends test balances only.
- Run `npm run compare -- 20` for a $20 net target across Polygon, BNB Smart Chain, Tron and Ethereum. Run it again with `300`, `500` or `1000`. The fee assumptions live in [amounts.js](amounts.js) and [near.js](near.js). Prices expire. The comparison creates no order.

## Verify locally

Run these tests from `cardo/`. The npm commands build the funding policy first.

```sh
npm run verify -- K33
npm run test:cards
just -f justfile yaci-cards
```

K33 runs the matching local tests. The second command covers the entire card platform and treasury test suite. Unknown and unmapped task IDs fail. A passing test covers its named behavior only.

The final command requires PowerShell 7, `just` and free ports 18000 and 18080. It creates a separate disposable Yaci chain. It checks both personal releases, the simulated issuer ledger and an independent company budget. [Read the contract boundaries](../cardano/treasury/README.md).

## IZIPAY

The [separate sandbox guide](../docs/personal-card.md) covers fees, account permissions, order recovery, signed webhooks and a fixture-only review. Keep all provider credentials out of the web trial. Use only the original run and order IDs to resolve a missing response. A fresh ID can create a second card or top-up.
