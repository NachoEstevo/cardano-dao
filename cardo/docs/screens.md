# Cardo screens

Start with the personal card or open Orbit Studio to try the company workflow.
These captures show the running app with fictional accounts and simulated money.
Choose **Desktop** or **Mobile** to inspect any screen on GitHub.

[![Personal card showing the remaining test balance](../landing/a-sala-oscura/public/screens/personal-cards.jpg)](../landing/a-sala-oscura/public/screens/personal-cards.jpg)

## Open the interactive trial

From the repository root, use Node.js 22.13+, Aiken 1.1.24 and Docker with Linux containers.

    npm --prefix cardo run launch:present

Open [the landing](http://127.0.0.1:4301/). Choose **Open Cardo → Try Cardo** for a personal card or **For teams → Try business** for the example company. No wallet, passkey or issuer account is required for either trial. **Sign in** is for returning passkey users. On a phone, use **More** to see the full menu.

Already in the app? Select the account name at the top and switch between **Personal** and **Orbit Studio**. **Switch tester** changes the person and their permissions. Start with Maya Chen for the full menu. Choose Noah Reed to approve an eligible request or Alex Morgan to submit an expense.

The tables show the path on a [shared trial](../deploy/README.md). Locally, open the [card app](http://localhost:4192/) and append the part starting with `#`. Links remember a screen within an account type. Each visitor sees only the workspaces and actions their role allows. The local trial retains data on refresh. Type `stop` to discard it.

## Personal

| Screen | What to try | Shared link | Captures |
| --- | --- | --- | --- |
| Cards | Issue a virtual card, add test funds, freeze it and simulate a purchase. | `/app#personal/cards` | [Desktop](../landing/a-sala-oscura/public/screens/personal-cards.jpg) · [Mobile](../landing/a-sala-oscura/public/screens/personal-cards-mobile.jpg) |
| Funding | Inspect the original order and check a pending or interrupted top-up. | `/app#personal/funding` | [Desktop](../landing/a-sala-oscura/public/screens/personal-funding.jpg) · [Mobile](../landing/a-sala-oscura/public/screens/personal-funding-mobile.jpg) |
| Transactions | Filter by merchant and review the card balance after a purchase. | `/app#personal/transactions` | [Desktop](../landing/a-sala-oscura/public/screens/personal-transactions.jpg) · [Mobile](../landing/a-sala-oscura/public/screens/personal-transactions-mobile.jpg) |
| Help | Open a support case and review existing cases. | `/app#personal/help` | [Desktop](../landing/a-sala-oscura/public/screens/personal-help.jpg) · [Mobile](../landing/a-sala-oscura/public/screens/personal-help-mobile.jpg) |

## Business

[![Orbit Studio budget, pending requests and spending](../landing/a-sala-oscura/public/screens/business-overview.jpg)](../landing/a-sala-oscura/public/screens/business-overview.jpg)

| Screen | What to try | Shared link | Captures |
| --- | --- | --- | --- |
| Overview | Compare the available budget, pending requests and receipts. | `/app#business/overview` | [Desktop](../landing/a-sala-oscura/public/screens/business-overview.jpg) · [Mobile](../landing/a-sala-oscura/public/screens/business-overview-mobile.jpg) |
| Cards | Request funding and check the monthly employee limit. | `/app#business/cards` | [Desktop](../landing/a-sala-oscura/public/screens/business-cards.jpg) · [Mobile](../landing/a-sala-oscura/public/screens/business-cards-mobile.jpg) |
| People | Review roles, invite a member and manage their spending limit. | `/app#business/people` | [Desktop](../landing/a-sala-oscura/public/screens/business-people.jpg) · [Mobile](../landing/a-sala-oscura/public/screens/business-people-mobile.jpg) |
| Requests | Inspect an order and switch to the designated approver. | `/app#business/requests` | [Desktop](../landing/a-sala-oscura/public/screens/business-requests.jpg) · [Mobile](../landing/a-sala-oscura/public/screens/business-requests-mobile.jpg) |
| Transactions | Review employee expenses, match receipts and export filtered rows. | `/app#business/transactions` | [Desktop](../landing/a-sala-oscura/public/screens/business-transactions.jpg) · [Mobile](../landing/a-sala-oscura/public/screens/business-transactions-mobile.jpg) |
| Treasury | Check funds, reconcile balances and pause or resume funding. | `/app#business/treasury` | [Desktop](../landing/a-sala-oscura/public/screens/business-treasury.jpg) · [Mobile](../landing/a-sala-oscura/public/screens/business-treasury-mobile.jpg) |
| Activity | Review who requested, approved and completed each action. | `/app#business/activity` | [Desktop](../landing/a-sala-oscura/public/screens/business-activity.jpg) · [Mobile](../landing/a-sala-oscura/public/screens/business-activity-mobile.jpg) |
| Help | Open and track a case for this company. | `/app#business/help` | [Desktop](../landing/a-sala-oscura/public/screens/business-help.jpg) · [Mobile](../landing/a-sala-oscura/public/screens/business-help-mobile.jpg) |

## Which version is open?

- **Open Cardo** starts the interactive trial with PostgreSQL. Try the [purchase and approval walkthrough](rehearsal.md).
- **View screens** starts the recorded tour. A standalone site can [connect to a running trial](../landing/a-sala-oscura/README.md#connect-a-separate-landing).
- **Preview costs** opens the [read-only estimate](personal-card.md). A live quote depends on the provider. An estimate cannot issue or load a card.
- **Subscription demo** in the footer opens an independent earlier example.

The [screen code](../platform/web/screens.js), [dialogs](../platform/web/dialogs.js) and [server](../platform/http.js) are included here. The [platform guide](../platform/README.md) covers account setup, storage, permissions and recovery.
