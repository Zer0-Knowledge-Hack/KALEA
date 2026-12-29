# Configuration

How to start the project is in the [README](../README.md#how-to-run). `apps/api/.env.example` lists every variable of the API.

The API reads its settings from `apps/api/.env`. `SERVER_SIGNING_SECRET` is a Stellar secret key used to sign SEP-10 challenges, and `JWT_SECRET` has at least 32 random characters. Locally both are optional; `JWT_SECRET` is required when `NODE_ENV=production`. Use testnet keys only.

Demo credentials use comma-separated `<id>:<value>` pairs:

- API `DATABASE_URL`: PostgreSQL connection string (`postgres://user:password@host:5432/kalea`). Migrations run at startup. Unset keeps state in memory, which a restart loses.
- API `ESCROW_CONTRACT_ID`: Stellar escrow contract whose events move the orders. Unset runs no watcher. `STELLAR_RPC_URL` sets its RPC server; the public one is the default on testnet, and `stellar:pubnet` requires it.
- API `FEE_SPONSOR_SECRET`: Stellar secret key (`S...`) of an account that only pays network fees. With it and `ESCROW_CONTRACT_ID`, the API builds and submits the order transactions, orders change only through their escrow, and the scheduled pass of the Worker submits `expire` and `dispute` when they are due. `LOCK_TIMEOUT_SECS` must then be at least 120. Use a testnet account of its own, and never commit it.
- API `SEED_DEMO_DATA`: `true` or `false`. Unset seeds the demo integrators and merchants only without `DATABASE_URL`. See [operator-guide.md](operator-guide.md) to add real pilot users.
- API `INTEGRATOR_API_KEYS`: integrator id and raw API key (at least 24 characters), e.g. `int_wallet:<key>,int_payments:<key>`. Keys are hashed at startup. The integrator must be stored: with `DATABASE_URL`, `int_wallet` and the other demo ids exist only with `SEED_DEMO_DATA=true`. The same applies to the merchant ids in `MERCHANT_*`. A missing one is named in a startup warning.
- API `MERCHANT_ACCOUNTS`: merchant id and the Stellar public key it signs SEP-10 challenges with, e.g. `mer_andes:G...,mer_rio:G...,mer_azteca:G...`.
- API `PRIVY_APP_ID` and `PRIVY_VERIFICATION_KEY` (optional, set together): enable `POST /v1/merchants/auth/privy`, which verifies a Privy access token (ES256, issuer and audience pinned) and returns the same merchant JWT as SEP-10. Use the app's public verification key, never the Privy app secret. `MERCHANT_PRIVY_USERS` links merchants to Privy users as `<merchantId>:<did:privy:...>` pairs.
- API `MERCHANT_SOLANA_ACCOUNTS`: `<merchantId>:<base58 public key>` pairs allowed to sign in with a Solana wallet message (`GET /v1/merchants/auth/solana/challenge`, `POST /v1/merchants/auth/solana/token`). The challenge is single use, expires in 5 minutes and is bound to the account, the home domain and `solana:devnet`. No third party is involved. Set `HOME_DOMAIN` to the host of the web app that shows the sign-in button: the wallet compares it with the page it is signing for and warns when they differ.
- API `LOCK_TIMEOUT_SECS`: seconds after which an order whose escrow was not locked expires, from 60 to 604800 (default `300`).
- API `PAYMENT_TIMEOUT_SECS` and `CONFIRMATION_TIMEOUT_SECS`: escrow timeouts of new orders in seconds, from 60 to 604800 (defaults `300` and `900`). The first is the time to pay the fiat after the lock, the second the time to confirm it after it was marked as paid.
- API `TRUST_PROXY`: number of reverse proxies in front of the API (default `0`). Rate limits (demo routes 30/min, `/v1/merchants/auth/*` 60/min, per client address) use the socket address, or with a value above 0 the Nth entry from the right of `X-Forwarded-For`. Set the real number: with `0` behind a proxy every client shares one bucket, and a value larger than the real one lets clients pick their own.
- Web `PUBLIC_API_URL`: API base URL, inlined at build time (default `http://localhost:8787`). Set it in the environment or in `apps/web/.env`.
