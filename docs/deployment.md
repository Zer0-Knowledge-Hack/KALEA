# Testnet pilot deployment

The API runs on [Cloudflare Workers](https://developers.cloudflare.com/workers/), configured in
[`apps/api/wrangler.jsonc`](../apps/api/wrangler.jsonc). Its PostgreSQL database is on [Neon](https://neon.com), reached
through [Hyperdrive](https://developers.cloudflare.com/hyperdrive/). Both use their free plans. The website stays on
Cloudflare Pages. The pilot uses Stellar testnet only: never use mainnet keys or real funds.

## First deployment

1. Create a Neon project and copy its **direct** connection string (not the pooled one).
2. Set the database limits once, in the Neon SQL editor, with the role of that connection string. The Worker cannot set
   them per connection:

   ```sql
   ALTER ROLE current_user SET lock_timeout = '10s';
   ALTER ROLE current_user SET statement_timeout = '15s';
   ALTER ROLE current_user SET idle_in_transaction_session_timeout = '15s';
   ```

3. Create the Hyperdrive configuration and put the printed id in `wrangler.jsonc`. Keep caching disabled: cached reads
   would return outdated orders and balances.

   ```bash
   pnpm --filter @kalea/api exec wrangler login
   pnpm --filter @kalea/api exec wrangler hyperdrive create kalea-pilot-db --caching-disabled \
     --connection-string="<neon-connection-string>"
   ```

4. Set `HOME_DOMAIN` in `wrangler.jsonc` to the host name of the Worker, without `https://`. Commit the file with both
   values and merge it to `main`: automatic deploys use what is committed.
5. Set the secrets before the first deploy, because the Worker does not start without the required ones. Each command
   asks for the value and, the first time, offers to create the Worker:

   ```bash
   pnpm --filter @kalea/api exec wrangler secret put <NAME>
   ```

   | Secret | Value |
   | --- | --- |
   | `JWT_SECRET` | Required. At least 32 random characters, for example from `openssl rand -hex 32` |
   | `SERVER_SIGNING_SECRET` | Required. Secret key of a new testnet account that only signs SEP-10 challenges |
   | `FEE_SPONSOR_SECRET` | Optional. Secret key of a new, funded testnet account that only pays the fees of the order transactions. A transaction usually takes about 0.1 XLM, and up to 12 XLM after a long pause (the limit of the API), so keep a small balance above that. With it, orders settle on the escrow and no request sets their status; `LOCK_TIMEOUT_SECS` must be at least 120. Without it, nothing is submitted |
   | `COINGECKO_API_KEY` | Optional. Without it, BRL and MXN quotes use demo rates. BOB and PEN come from Yadio, which `YADIO_RATES` in `wrangler.jsonc` turns on without a key |
   | `PRIVY_APP_ID`, `PRIVY_VERIFICATION_KEY` | Optional, set both or neither |

   Never commit them.

6. Create the tables, then deploy:

   ```bash
   DATABASE_URL="<neon-connection-string>" pnpm --filter @kalea/api db:prepare
   pnpm --filter @kalea/api deploy:worker
   ```

7. Check the API:

   ```bash
   curl https://<api-host>/health   # {"ok":true,"network":"testnet"}
   ```

Add integrators and merchants from your machine with the [operator guide](operator-guide.md), using the Neon connection
string as `DATABASE_URL`.

## Point the website at the API

1. In GitHub, open **Settings > Environments > production** and add the variable `PUBLIC_API_URL` with the value
   `https://<api-host>`, without a trailing slash.
2. Run **Actions > Deploy web > Run workflow** from `main`.

Removing the variable and running the workflow again returns the site to its local demo pricing.

## Automatic deploys

In the same GitHub environment, add the secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and `DATABASE_URL`. Then
open **Settings > Secrets and variables > Actions > Variables** and add the **repository** variable `DEPLOY_API` with the
value `true`: an environment variable is not available when the job decides whether to run. From then on, **Deploy API** migrates the database and publishes the
Worker when a change to the API reaches `main`. Data is in Neon, so a redeploy keeps it. To confirm it, create an order,
redeploy, and read the order again.

## Free plan limits

- A request may use 10 ms of CPU. This has not been measured on Cloudflare: if the logs show the limit exceeded, move to
  the paid Workers plan.
- Workers allows 100,000 requests a day and Hyperdrive 100,000 database queries a day. A request makes several queries,
  so the query limit is reached first.
- Neon suspends the database when idle, so the first request after a pause is slower, and limits monthly compute and
  storage.
- The Worker allows about 120 requests a minute per client address. The demo and login routes have lower limits, and
  the order transaction routes allow 60 a minute per integrator or merchant. Those are counted in each Worker instance.

## Recovery

| Problem | Action |
| --- | --- |
| A release misbehaves | `pnpm --filter @kalea/api exec wrangler rollback`, then revert on `main`. A rollback does not undo database migrations |
| Data is lost or damaged | Set `DEPLOY_API` to `false` so that no push publishes the Worker again, stop writes by disabling the `workers.dev` route in the Worker settings, then use **Restore** on the Neon branch, within the history window of the plan. Run `db:prepare` with its connection string, as a restore can undo migrations. Then enable the route and `DEPLOY_API` again |
| `JWT_SECRET` leaks | Replace it with `wrangler secret put`. Merchants sign in again |
| `SERVER_SIGNING_SECRET` leaks | Create a new testnet account and replace the secret |
| `FEE_SPONSOR_SECRET` leaks | Create a new funded testnet account and replace the secret. The account only holds what pays the fees |
| The database password leaks | Reset it in Neon, then run `wrangler hyperdrive update <id> --connection-string=...` and update the `DATABASE_URL` GitHub secret |
| An integrator API key leaks | Contact the operator |

## Escrow watcher

A [Cron Trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/) runs every minute. It applies
the new events of the escrow contract in `ESCROW_CONTRACT_ID` to the orders, and saves its position in the database, so
a redeploy continues where it stopped. Every tenth run, and any run that finds lost events, also compares up to 15 open
orders with their escrows (8 when `FEE_SPONSOR_SECRET` is set). The same run then applies the
[order timeouts](order-lifecycle.md#timeouts-configurable-parameters), and submits at most 2 `expire` or `dispute`
transactions. Keep the fee account funded: without funds each submission fails, and the run is marked as an error. A run that reaches the request limit of the plan
fails, and the next one continues.

After redeploying the contract, update `ESCROW_CONTRACT_ID` in `wrangler.jsonc` and delete the saved position, so that
the events of the new contract are read from the start. Orders locked in the old contract are no longer followed:

```sql
DELETE FROM watcher_cursors WHERE chain = 'stellar:testnet';
```

To check it, open the Worker logs: each run appears as a `scheduled` event, and a failed one is marked as an error and
retried by the next. This is the saved position:

```sql
SELECT * FROM watcher_cursors;
```

## Webhooks

A second Cron Trigger, also every minute, delivers the [webhooks](order-lifecycle.md#webhooks) in runs of its own. After
the first deployment, check in the Worker logs that `scheduled` events appear with both `* * * * *` and `*/1 * * * *`. A
failed delivery is logged and does not mark the run as an error.

## Fee sponsor balance monitoring

Every tenth scheduled run (the same cadence as reconciliation), when `FEE_SPONSOR_SECRET` is set, the Worker reads the
sponsor account's native XLM balance from Horizon with a single GET request and logs a warning if it is below
`FEE_SPONSOR_MIN_XLM` (default `20`). The secret is never logged. Operators can also check it on demand without a
database connection:

```bash
pnpm --filter @kalea/api operator sponsor:balance --account <G...>
```
