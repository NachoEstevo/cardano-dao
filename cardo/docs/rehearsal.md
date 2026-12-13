# Present Cardo

A team can approve a card load, see what an employee spent and match the funding order to a Cardano payment. A personal card uses a separate account.

For the separate [Lace and IZIPAY walkthrough](personal-card.md), use Preprod and a dedicated sandbox account. Keep issuer keys out of the Yaci and emulator processes.

## Before the walkthrough

Use a clean terminal in the `cardo/` directory. You need Node 22.13 or newer, Docker Desktop with Linux containers and Aiken 1.1.24. The Yaci launcher also needs PowerShell 7, `just` and the `desktop-linux` Docker context. Use fictional data and keep provider credentials out of the terminal.

Install the locked project dependencies once per checkout.

```sh
npm ci --prefix cardano --ignore-scripts
npm ci --prefix platform --ignore-scripts
npm ci --prefix landing/a-sala-oscura --ignore-scripts
```

Choose one mode. Run it once before the presentation so Docker has the required images and Aiken has its packages.

| Mode | Run from `cardo/` | What to expect |
| --- | --- | --- |
| Local Cardano node | `just -f justfile yaci-present` | Verify each funding payment against a fresh Yaci chain. Wait for the two URLs. |
| Fast walkthrough | `npm run present` | Same interface, Cardano emulator. No independent indexer check. |
| Resume after a restart | `node platform/run.js --landing --saved` | Emulator with a named Docker volume. Use the same profile and browser tab from the start. |

Open the [landing](http://127.0.0.1:4301/) and choose **Open Cardo → Try Cardo**. The [app](http://localhost:4192/) also opens directly. Select **Demo** to see which network is running. To begin with the company, choose **For business** on the app welcome screen. Keep ports 4301 and 4192 free, plus 18000 and 18080 for Yaci. Type `stop` in the terminal and wait for exit before switching modes.

## The first 90 seconds

| Time | Show | Point to make |
| --- | --- | --- |
| 0–20 s | **Get card → Review → Create card**. Keep **Fixed rate**. Open **Details → Show details**. Only the last four digits appear. | Issuance costs $10 in the model. The card starts at $0. |
| 20–40 s | **Add money → Review → Add $20.00**. Let confirmation finish. | The wallet gives up 20.62 test USDCx. The card receives $20 after a $0.62 load fee. |
| 40–55 s | Open **Card top-up → Cardano · Yaci → Verify payment**. On the emulator, show the release output instead. | Aiken constrains the test ADA payment. The receipt check verifies the destination, amount, order, deadline and recovery. The issuer separately confirms the card credit. |
| 55–65 s | **Make a purchase → Pay**. Keep Spotify and $8.99. Reload. | The same purchase is still there and $11.01 is available. |
| 65–90 s | Switch to **Orbit Studio → Check amount**. Check $700, then $701. | Of $1,000 approved this month, $300 has been allocated. The same emulated treasury state accepts $700 and rejects $701. These checks do not spend money. |

## If there is another minute

- **Two people.** Switch to Noah Reed and approve Alex Morgan's $60 request. Alex receives $58.40. The company has $640 of allocation capacity left. Purchases stay in the work account.
- **Lost reply.** In Maya's personal account open **Demo → Try an interrupted top-up** and confirm $20. Reload. Choose **Payment under review → Check status**. The original receipt takes the balance from $11.01 to $31.01 exactly once. Never send another payment to resolve an uncertain result.
- **Return funds.** On an active card, choose **More → Return funds**. This moves the available amount back to the Cardo balance. **Withdraw** is a separate simulated payout.
- **Pause.** From Maya’s Orbit Studio account, choose **Treasury → Pause funding → Pause**. Reload. Confirm the warning, then resume. Check the remaining monthly budget. Resuming does not reset it.

## What this proves

**Measured locally.** PostgreSQL records the approval, holds, movements and receipts. The local node executes Plutus transactions with disposable keys. The monthly company budget uses a separate emulator. A Yaci order is capped at 340 test ADA. Local fees are paid by the test owner.

**Optional external reads.** The wallet comparison reads Lace or Eternl in the browser. Live pricing requests estimates from Minswap and NEAR. Fixed rate works without either. An estimate creates no order.

**Still simulated.** Issuance, card details, conversion, the bridge, merchant purchases and payouts use test data. Cardo has no verified live card program or guaranteed onboarding terms. The **Try the separate subscription demo** dialog on the landing runs the earlier subscription example separately.

See the [full walkthrough](../platform/README.md), [contract boundaries](../cardano/treasury/README.md) and [issuer safety checks](personal-card.md).
