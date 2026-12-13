# Run a private Cardo trial on a VPS

Use this setup for invited testers with fictitious names and sample receipts.
The website, API, queue worker, passkeys and PostgreSQL are functional. Card issuance,
funding, conversion and purchases use simulated funds and a local Cardano emulator.
The card trial offers an explicit fixed rate for offline use. Keep issuer secrets
and production data off this server.

**Preview costs** opens `/preview/` on the same site. This read-only page requests
a dry estimate for the gross amount from NEAR 1Click and reads the current Cardano
Preprod block through public Koios. Either provider can be unavailable. Sample fee
calculations and a reconstructed IZIPAY statement remain available independently.
The hosted preview rejects all writes and wallet inputs. For a Lace fee estimate
or a private Koios key, use the [local Preprod command](../README.md).

## Start from the repository root

Serve the entire trial at one origin. Point the proxy at the service below.
Publishing only the landing's `dist/` directory gives visitors a recorded tour.
On the full site, `/` shows **Open Cardo** and **For teams**. Check
`/app#personal/cards`, `/app#business/people` and `/preview/` through the proxy.
Each app link should retain its screen on refresh for a signed-in user with access.
For an existing landing on a different domain, [connect it to the trial](../landing/a-sala-oscura/README.md#connect-a-separate-landing).

Use a Linux host with Bash, OpenSSL, [Docker Engine](https://docs.docker.com/engine/install/)
28 or newer, Docker Compose v2.24 or newer and BuildKit. The build needs access to
GitHub, Docker Hub and npm. The Dockerfile pins Node 22, PostgreSQL is pinned in
Compose and the builder checks the Aiken 1.1.24 archive by SHA-256.
The image uses the component lockfiles and compiles the Cardo validator.

Use a dedicated subdomain that you control. Replace `cards.example.org` with that
name in every example. Use lowercase HTTPS with no trailing slash or path.
Confirm the selected revision with `git rev-parse HEAD`, then run

```sh
bash cardo/deploy/trial.sh https://cards.example.org
```

This creates local containers and waits for readiness. DNS, certificates and the
external proxy stay under the operator's control. Only the host loopback interface
listens on port 4192. Keep that port and PostgreSQL off the public network. See the
[Docker port publishing guide](https://docs.docker.com/engine/network/port-publishing/).
Use one web replica and one dedicated database per trial.

The default project is `cardo-trial`. The launcher reads its [example settings](.env.example)
and generates a random owner credential under `${XDG_CONFIG_HOME:-$HOME/.config}/cardo-trial/db.secret`
on first start. Run all commands as the same operator. The root project's connection
file is independent. No wallet, Docker socket, owner password or issuer credentials
are mounted in the web container. A short-lived job applies the checked SQL files
and creates a separate runtime login for the app and worker.

If another service uses 4192, export `CARDO_PORT=4392` before starting and change
the matching proxy upstream and checks below. For a second independent trial,
also set a distinct `CARDO_PROJECT` such as `cardo-rehearsal` and use a different
subdomain. Keep the same settings for all later commands.

## Connect the HTTPS site

Use the host's existing TLS reverse proxy. The [Nginx example](nginx.conf.example)
belongs in the `http` context and assumes a valid certificate and a private
[access file](https://nginx.org/en/docs/http/ngx_http_auth_basic_module.html).
Change the hostname, certificate paths, access file and port to match the host.
Use a password hash supported by the server and supply credentials interactively.
Validate with `nginx -t` before an authorized reload. Keep the invitation gate or
equivalent access control in place. A visitor can create demo accounts and upload
sample receipts. Use a dedicated hostname and retain request limits for the API.

Forward all paths to `http://127.0.0.1:4192`. Preserve the browser's original Host
(including a non-default port) and Origin. Strip proxy credentials, disable retries
for writes and skip caching. Cardo checks the configured host on every request,
requires a matching origin on writes and binds WebAuthn to this site. It ignores
forwarded host headers. A different hostname requires new passkey registration.

## Verify before sharing

```sh
bash cardo/deploy/trial.sh https://cards.example.org ps
curl -fsS -H 'Host: cards.example.org' http://127.0.0.1:4192/health
```

Expect healthy `db` and `web`, and `migrate` exited with code 0. Health checks
the database and reports `{"mode":"trial","funds":"simulated","network":"emulator"}`.
After connecting TLS, confirm the protected site prompts for access and the same
health response appears at `/health`. Use an invited browser on desktop and mobile.

1. Open `/`, choose **Open Cardo → Try Cardo** and get a card. Add $20 at the
   fixed demo rate and simulate an $8.99 purchase. Reload and check for one
   transaction and $11.01. This also exercises the worker.
2. Open **For business** from the landing. In **Orbit Studio → Check amount**,
   test $700 and $701. The latter should be blocked. Inspect **Cardano**.
3. In a fresh browser create a test account with a passkey. Sign out and back in.
   Verify the first browser's account remains separate.
4. Choose **Preview costs** on the landing. Check the timestamp under **Cardano
   Preprod** and expand **Inspect an IZIPAY sandbox example**. If Koios returns a
   stale block or fails, choose **Check block again**. It requests only a block.
   **Update estimate** requests a separate quote. Neither action sends a payment.

A 403 usually means a hostname or origin mismatch. Check the proxy and the configured
URL. A 503 on health means the database is unavailable. If startup fails, check
the owner credential, SQL checksums, disk space and free port before retrying.
For a pending operation, refresh the original order and check its history before
taking any action.

## Keep or roll back the trial

Stop the services without deleting data with

```sh
bash cardo/deploy/trial.sh https://cards.example.org stop
```

Before an update, stop the trial and take a consistent private snapshot of the
project's `data` and `credentials` volumes and the separate owner credential.
These contain confidential test state. Keep them outside Git. Record the current
commit. Run the start command again from the reviewed checkout to resume.
For a rollback, stop the new services, restore the matching snapshot if the schema
changed, and start the previous revision using the same project and origin.
Preserve the backups until the complete browser checks pass.

CI runs `deploy/smoke.test.mjs` against a separate loopback trial for
`https://cards.test`. It creates two synthetic sessions, checks company isolation
and signs both out. Run this test only against a disposable project. CI never
connects to the VPS.
