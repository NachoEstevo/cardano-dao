# Cardo on Railway

[Cardo](https://cardo.cash/) · [Wallet](https://cardo-web-production.up.railway.app/app#wallet) · [Card](https://cardo-web-production.up.railway.app/app#card) · [Budgets](https://cardo-web-production.up.railway.app/app#teams) · [Health](https://cardo-web-production.up.railway.app/health)

**Public cost preview.** Anyone can open [Cards](https://cardo-web-production.up.railway.app/app#card), change the first top-up and compare separate live ADA estimates. This flow needs no account, never sends an email and creates no invoice. The [business walkthrough](https://cardo-web-production.up.railway.app/#screens/business-overview) shows sample data. The authenticated dashboard uses actual memberships, requests and budgets.

By default only the operator can place real orders. A passkey session and a matching Cardo ID are required for the operator account. Team roles grant no issuing rights. Monthly budgets govern manual expense approvals only. Receiving ADA in a wallet does not fund a card.

## Domains and sign-in

`cardo.cash` and `www.cardo.cash` each serve the landing and walkthrough directly. The apex is canonical. Point both to their individual Railway targets on port 8080, using ALIAS at the apex, CNAME for www and the two verification TXT records. Leave mail records unchanged.

Both domains redirect `/app` to the existing Railway origin. The browser preserves the fragment, including `#card`. Only that origin accepts account and API requests. Keep `CARDO_ORIGIN` pinned to `https://cardo-web-production.up.railway.app` even if Railway changes `RAILWAY_PUBLIC_DOMAIN`. A different passkey domain requires a migration for existing holders.

## Configure the services

Use one replica per service. Set secrets through Railway's editor or stdin. Keep them out of commands, logs, source and uploads. Generate independent 32-byte random values encoded as 64 lowercase hex characters for the runtime database password, internal token and journal key.

| Service | Network and storage | Configuration |
| --- | --- | --- |
| `cardo-db` | Private PostgreSQL on 5432. Mount `/var/lib/postgresql/data`. | Set a separate `POSTGRES_PASSWORD` and the restricted `CARDO_DB_PASSWORD`. Initialization runs only on an empty volume. |
| `cardo-issuer` | Private port 8081. Mount `/data`. Never attach a domain or TCP proxy. | Set `CARDO_INTERNAL`, `CARDO_OWNER_HASH`, `CARDO_JOURNAL_KEY`, `IZIPAY_COMPANY`, `IZIPAY_API_KEY` and `IZIPAY_SECRET`. Startup checks the live account name and fees. |
| `cardo-web` | Public HTTPS. Target `PORT=8080`. | Set `CARDO_ORIGIN` to the exact generated HTTPS origin without a trailing slash. Reference the database's `CARDO_DB_PASSWORD` and the issuer's `CARDO_INTERNAL` and `CARDO_OWNER_HASH`. Keep issuer credentials and the journal key private to the issuer. |

For wallet and budgets only, omit both issuer references on the web service. Register the operator's passkey on the final hostname. Set `CARDO_OWNER_HASH` to the lowercase SHA-256 hex digest of the exact Cardo ID without whitespace. Preserve the hostname for passkeys and the owner binding for recovery.

## Deploy and verify

1. From the repository root, run `node cardo/railway/verify.mjs` with Docker for isolated web, PostgreSQL and restore checks. Run `node --test cardo/platform/mainnet/issuer.test.js cardo/platform/mainnet/rail.test.js cardo/platform/mainnet/purchase.test.js` with local dependencies. These checks use no live funds.
2. Run `node cardo/railway/package.mjs db`, `node cardo/railway/package.mjs issuer` and `node cardo/railway/package.mjs web` separately. Inspect each generated directory. Upload only the contexts that changed. Deploy database changes separately with reviewed migrations for existing volumes.
3. Confirm the Railway project and environment. For each target run `railway up <directory> --path-as-root -p <project-id> -e <environment-id> -s <service-id> --detach`. Deploy the private issuer before enabling checkout on the web service. Git pushes alone do not deploy.
4. After rollout run `node cardo/railway/smoke.mjs <web-directory>`. It expects private issuing and wallet transfers enabled. Check the issuer startup revision against its own `revision.txt`. Health verifies service availability. When customer access is enabled, include `--public-issuing`. Add `--brand` after both certificates are ready. A real purchase requires the cardholder to confirm and pay.

## Operate checkout

Confirm [IZIPAY integration eligibility](https://izipay.me/terms-conditions) before use. Open **Cards → Get a card** and create a passkey or sign in. Enter your own email twice, review the fee and payment method, then confirm with your passkey. Issuance costs $10 and includes no top-up. The fee is nonrefundable. Each $5–$100 top-up is separate and costs 2.5% plus $0.10 on Polygon at the configured rate. Check the final credit with [IZIPAY](https://izipay.me/api-docs/).

**View card details** is for the authenticated cardholder on an active, unfrozen card. Pause recording and screen sharing first. Each reveal requires a fresh passkey assertion bound to the session, revision and a new browser public key. The private service receives card data from IZIPAY in memory and encrypts the three display fields for the browser. The web tier receives only ciphertext. The dialog clears after 30 seconds, on blur or when hidden. Purchase verification stays with IZIPAY.

Keep body capture, session recording, analytics and tracing of payloads disabled. Never capture, store or log a full card number, expiry or security code. The private service and browser handle sensitive data. Review issuer authorization and PCI scope before broader access. This deployment has no independent compliance assessment.

Before live use, verify that checkout locks each invoice to one payment method. Only the manual Polygon route should reveal the invoice address. Never pay an invoice twice.

- **Lace** sends ADA on Mainnet. **Review top-up** estimates the cost before opening an invoice. Keep at least 1.5 ADA extra for change and network fees, with confirmed ADA-only inputs under the same payment key. After invoice creation, Cardo sends wallet inputs to the private service and requests a signed [NEAR exact-output quote](https://docs.near-intents.org/integration/distribution-channels/1click-api/swap-types). Review the change address, amount and fee before signing. IZIPAY acceptance of transfers from liquidity providers remains unconfirmed. A successful swap alone cannot establish card credit.
- **Manual Polygon** requires the exact USDT amount at the disclosed invoice address before expiry. Cover any withdrawal or gas fees separately. Choose **Check status** after sending. Once active, choose **Add money** to create a separate invoice with a new address.
- **Business balance** (operator only) debits available issuer funds immediately after a fresh passkey challenge. Verify the amount first.

## Limited customer access

The default is off. A positive `CARDO_PUBLIC_CARD_LIMIT` opens self-funded checkout to passkey accounts without an invitation. Verify [partner terms and distribution rights](https://izipay.me/terms-conditions) with IZIPAY. A technical activation does not establish contractual approval. The live approval email describes API access. Third-party distribution rights and acceptance of NEAR payments remain unverified. The holder declaration cannot verify mailbox ownership or eligibility. Passkey recovery, independent compliance review and live end-user 3DS testing remain outstanding.

For a limited launch, set the same integer from 1 to 5 on the private issuer first and then the web service. Both services must allow access. The cap counts customer accounts across restarts. It does not reset daily. A valid confirmed request reserves a slot even if unpaid. Reducing a positive limit preserves existing accounts. Setting it to zero suspends all customer access, including existing cards in Cardo, so arrange continuity first. Keep the operator journal and all customer files. Retain the issuer's dedicated account and its existing bindings.

Each customer receives a separate encrypted journal. The authenticated database identity selects the journal on the server. New issues require agreement and a fresh passkey. Only individually paid USDT invoices are permitted, either direct or via Lace. The issuer’s business balance is unavailable to customers. Each journal allows one card and one outstanding order. A customer can never select the operator dashboard. The initial cap deliberately keeps the issuer within a single masked card-list page. Check existing cards and expired orders before expansion.

After activation run `node cardo/railway/smoke.mjs <web-directory> --public-issuing`. Verify two separate test identities and complete the operator-approved financial checks separately. Public smoke checks never spend funds.

## Recover safely

After a timeout, check the existing order in Cardo and IZIPAY. A pending payment may already be processing. Dismiss only an invoice confirmed expired and unpaid. Never retry an uncertain debit or clear the journal to unlock checkout.

Keep both volumes during rollbacks. The AES-GCM journal at `/data/orders/operator.sqlite` requires the original owner, account name and journal key. Keep the key separately backed up. After recovery reconcile outstanding transactions before reopening checkout. The launch workspace rejected scheduled [volume backups](https://docs.railway.com/volumes/backups). Arrange encrypted backups for both stores and rehearse recovery. Exclude sessions and challenges from logical database backups.
