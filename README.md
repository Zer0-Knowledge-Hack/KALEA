# Kalea

**B2B fiat <-> USDC ramp infrastructure for Latin America.**

Website: [getkalea.pages.dev](https://getkalea.pages.dev)

Kalea lets any business add local-currency on-ramps and off-ramps to its product through one API. Local fiat moves directly between end users and independent merchants (liquidity providers) under their own accounts. Kalea never holds local fiat: it matches orders, prices them per country, and settles only USDC through a per-order escrow with fixed amounts. Stellar is the first settlement network and Solana is being added behind the same API ([ADR 0001](docs/adr/0001-multichain-settlement.md)).

Kalea is not a consumer exchange, a wallet, or a P2P marketplace. Its customers are the businesses that integrate it.

> **Status:** early stage, testnet only and not audited. The Soroban escrow v1 is deployed on Stellar testnet and its buy, sell, cancel, expire and dispute flows are verified on-chain ([Stellar (testnet)](#stellar-testnet)). The API is hosted for the pilot. It follows the events of the contract, but it does not build or send its transactions yet, so its lifecycle is still a simulation. The reward vault and insurance fund contracts are pending. See [Current status](#current-status).

## How to run

Requirements: Git, Node.js 22.23.4 or later, and pnpm (the version is pinned in `package.json`). `corepack enable` provides pnpm on Node.js 22 and 24; later versions do not include Corepack, so use `npm install -g pnpm`.

**Run a buy order on Stellar testnet.** One command, with no keys, wallet, Stellar CLI or `.env` file:

```sh
git clone https://github.com/Zer0-Knowledge-Hack/KALEA.git
cd KALEA
pnpm install
pnpm demo:stellar
```

It takes about a minute, uses test money only, and prints a link to every transaction. [What it does and what is simulated](#run-a-buy-order-yourself).

**Run the website and the API.** They also start without a `.env` file:

```sh
pnpm dev          # web on http://localhost:3000, API on http://localhost:8787
```

To enable more of the API, copy `apps/api/.env.example` to `apps/api/.env` and set what you need. Use testnet keys only, and never commit the file.

| Variable | What it enables | When unset |
| --- | --- | --- |
| `INTEGRATOR_API_KEYS` | Integrators can call `/v1` | No integrator can authenticate, except those added to the database with the [operator commands](docs/operator-guide.md), which need `DATABASE_URL`. The public demo quotes still work |
| `MERCHANT_ACCOUNTS` | Merchants can sign in with their Stellar account | No merchant can sign in with Stellar, except those added to the database with the same commands |
| `JWT_SECRET` | Merchant sessions that survive a restart | Random at every start |
| `SERVER_SIGNING_SECRET` | A fixed account that signs the SEP-10 challenges | Random at every start |
| `COINGECKO_API_KEY` | Live reference rates for BRL and MXN | Demo rates, labelled as such |
| `YADIO_RATES=true` | Live free-market reference rates for BOB and PEN from Yadio, no key | Demo rates, labelled as such |
| `REFLECTOR_NETWORK=testnet` | Cross-check of the CoinGecko rates against Reflector on Stellar; needs `COINGECKO_API_KEY` | No cross-check |
| `ESCROW_CONTRACT_ID` | The API follows the events of that Stellar escrow. `STELLAR_RPC_URL` sets the RPC server: optional on testnet, required on `stellar:pubnet` | No escrow watcher; orders move only through the simulated lifecycle |
| `FEE_SPONSOR_SECRET` | The scheduled pass of the Worker submits `expire` and `dispute` when they are due, paid by that account; needs `ESCROW_CONTRACT_ID` | Nothing is submitted |
| `DATABASE_URL` | State in PostgreSQL. The demo integrators and merchants are then created only with `SEED_DEMO_DATA=true` | State in memory, lost on restart |

`apps/api/.env.example` describes every variable in it, and [Local development](#local-development) explains the formats.

## Who does what

| Actor | Role | Sees | Pays | Earns |
| --- | --- | --- | --- | --- |
| **Integrator** | Business that embeds the ramp (wallet, payment collection, SaaS, others). Kalea's only customer. | API quotes, orders, balance and fee statements | Per-transaction fee from a prefunded USDC balance, with volume tiers | Its own optional markup on the end-user price |
| **End user** | The integrator's customer | One all-in price; receives or sends the exact amount | The all-in price only (no Kalea fee line) | — |
| **Merchant / LP** | Moves local fiat under their own accounts and provides USDC liquidity | Exact order amounts plus a separate "earned X USDC" line | Nothing to Kalea | Reward per order, locked in 7-day cycles |
| **Kalea** | Matching, pricing, escrow, disputes, insurance fund | All orders and settlement | — | Integrator fees |

Details: [docs/business-model.md](docs/business-model.md).

## How an order works

Every order is escrow-first: the USDC side is locked in an on-chain escrow before anyone sends fiat.

1. The integrator requests a quote for a country, side (buy or sell) and amount. Kalea returns one all-in price.
2. The integrator creates the order. Kalea matches it with a merchant.
3. The party that provides USDC locks it in the escrow (the merchant on a buy, the end user on a sell).
4. The party that provides fiat pays the other party through a local rail and marks the order as paid.
5. The fiat recipient confirms, and the escrow releases USDC, the merchant reward and the insurance contribution.
6. Timeouts refund the locked USDC; disputes freeze the escrow until resolved.

The canonical lifecycle is `created -> escrow_locked -> fiat_sent -> released`, with `cancelled`, `expired` and `disputed` as exits. See [docs/order-lifecycle.md](docs/order-lifecycle.md).

## Why Stellar

- **USDC on Stellar** is a widely used settlement asset with fast finality and very low network fees, which matters for small LATAM tickets.
- **SEP standards** (SEP-10 web authentication today, other SEPs as they fit) give merchants and wallets a shared way to authenticate and interoperate.
- **Soroban** smart contracts let the escrow enforce fixed amounts, timeouts and the release split (recipient, merchant reward, insurance) on-chain.
- **On-chain price oracles:** Reflector publishes USDC and local-currency prices on Stellar, which gives Kalea a second source to check its [reference rates](#reference-rates).

Architecture: [docs/architecture.md](docs/architecture.md).

## Stellar (testnet)

The reviewed `kalea-escrow` v1 runs on Stellar testnet and settles Circle's testnet USDC. It was deployed on 26 December 2026 and replaces the 25 December build, which had an `operator` role.

| Piece | Address |
| --- | --- |
| Escrow contract | [`CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH`](https://stellar.expert/explorer/testnet/contract/CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH) |
| USDC (Circle testnet, Stellar Asset Contract) | [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) |
| Reflector foreign-exchange oracle | [`CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W`](https://stellar.expert/explorer/testnet/contract/CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W) |
| Reflector crypto oracle | [`CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63`](https://stellar.expert/explorer/testnet/contract/CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63) |

### Stellar tools used

- **Soroban** (`soroban-sdk`): the escrow contract, in [contracts/stellar/](contracts/stellar/README.md).
- **Stellar Asset Contract:** the escrow holds and pays USDC through it.
- **Stellar CLI:** builds and deploys the contract, and simulates and sends the testnet flows.
- **SEP-10 and Freighter:** merchants sign in to the dashboard with their Stellar account.
- **Reflector (SEP-40):** cross-checks live reference rates. See [Reference rates](#reference-rates).

### Verified flows

The amounts come from live quotes for Brazil. In the buy order, 3.048 USDC were locked, then released in one transaction: 3 to the end user, 0.045 to the merchant reward vault and 0.003 to the insurance fund.

| Flow | Final transaction |
| --- | --- |
| Buy | [release](https://stellar.expert/explorer/testnet/tx/1102bcb285403911c27a0b0d3c45d85e9239d11907758922e645a95c52202fa0) |
| Sell | [release](https://stellar.expert/explorer/testnet/tx/5298b48e7a485e8a43fe66340a1b948e3a943e9656370fff7a466d7b79e1073f) |
| Cancel before fiat is sent | [cancel](https://stellar.expert/explorer/testnet/tx/5248cf81b8318cd8e42e54356f02b0fca27d179ec87e84a105507a1df7de1aa1) |
| Expire after the payment timeout | [expire](https://stellar.expert/explorer/testnet/tx/4b3a7058c85e43a238f251a3f74f686242dde1018c8f93335602da8582add231) |
| Dispute, released to the recipient | [resolve](https://stellar.expert/explorer/testnet/tx/35fb5a34c3cfa5bfcc9f27a04062be2e7675eab5f5bdca90dc0ef0283dc42975) |
| Dispute, refunded to the depositor | [resolve](https://stellar.expert/explorer/testnet/tx/f3a359deb8d341d37fb6aada679e01ee1bcde8c4dc5e2f3524bdac88c3112f12) |

Every transaction and the WASM hash are in [contracts/stellar/deployments/testnet.md](contracts/stellar/deployments/testnet.md).

### Run a buy order yourself

This runs a whole buy order on the testnet escrow in about a minute. It needs no keys, no wallet and no Stellar CLI:

```sh
pnpm install
pnpm demo:stellar
```

The command:

1. Prices 3 USDC in Brazilian reais from the Reflector oracles on Stellar.
2. Creates throwaway accounts, funded by Friendbot, and buys Circle's test USDC on the testnet exchange.
3. Runs `lock`, `mark_paid` and `release`, and prints a link to each transaction. The merchant and the user sign only the authorization of each call; a sponsor account sends it and pays the fee.
4. Reads the order back from the network and checks that the user received the USDC.

The Pix payment is simulated, and the API is not involved. To include it, run the same order through the API:

```sh
pnpm demo:stellar:api
```

This starts the Kalea API on your computer, with its state in memory, and takes about a minute:

1. An integrator requests a quote and creates the order through `/v1`, with an API key generated for the run.
2. The merchant locks the accounts and amounts that the API stored for that order.
3. The API reads the escrow events from Stellar, and only they move the order to `escrow_locked`, `fiat_sent` and `released`.
4. The command fails unless the API and the network both report the order as released, the user received the USDC and the integrator fee was charged once.

The Pix payment is simulated here too, and the command plays the merchant and the user: the API does not build or send their transactions yet (see [Limits](#limits)).

This way of sponsoring fees is provisional: it follows [ADR 0002](docs/adr/0002-stellar-testnet-pilot.md), whose status is still `Proposed`.

### Check an order

This reads order 0, the first buy order in [Verified flows](#verified-flows), with the Stellar CLI. It is a simulation, so it needs no keys and sends nothing. The result shows the amounts in base units (7 decimals) and `"status":"Released"`.

```sh
stellar contract invoke \
  --id CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH \
  --source-account GB4SR75Q5Q6BPW6ZBOFWPCMCHUDN3FY2L2KPV3ANUZ5SD63FIVPFPMVR \
  --rpc-url https://soroban-testnet.stellar.org \
  --network-passphrase "Test SDF Network ; September 2015" \
  --send=no -- get_order --id 0
```

### Run the flows

Requires `stellar-cli` 30 or later, `COINGECKO_API_KEY` in `apps/api/.env`, and the addresses and key aliases listed in the [scripts guide](contracts/stellar/scripts/README.md).

```sh
# 1. Price an order. The last line prints the --chain, --amounts and --quote-expires values.
pnpm --filter @kalea/api escrow:quote stellar:testnet BR buy 20 fiat

# 2. Simulate the lock. Add --send before the flow name to run the whole flow on testnet.
bash contracts/stellar/scripts/flows.sh --chain stellar:testnet \
  --amounts <recipient>,<reward>,<insurance> --quote-expires <expiresAt> buy
```

### Limits

- Testnet only, and not audited.
- With `ESCROW_CONTRACT_ID` set, the API moves its orders from the events of the escrow. Its lifecycle endpoints do not build or send transactions yet, so they are still a simulation ([#112](https://github.com/Zer0-Knowledge-Hack/KALEA/issues/112)); with `FEE_SPONSOR_SECRET`, only `expire` and `dispute` are submitted, by the Worker.
- The reward vault and insurance fund are plain accounts, so the 7-day reward lock is not enforced on-chain yet ([#40](https://github.com/Zer0-Knowledge-Hack/KALEA/issues/40)).

## Solana (devnet)

A Solana port of the escrow runs on devnet with the same lifecycle, signer rules and release split as `kalea-escrow` v1. It settles Circle devnet USDC and is an additional settlement network; the Stellar code is unchanged. It is not wired into the API yet, and it does not yet apply the 7-day reward lock.

| Piece | Address |
| --- | --- |
| Escrow program | [`EENC3ZjZmVkcCFAXPAaiByTsW5bTeeq1MtTji6E85Zvu`](https://explorer.solana.com/address/EENC3ZjZmVkcCFAXPAaiByTsW5bTeeq1MtTji6E85Zvu?cluster=devnet) |
| Config PDA | `J7bXJ1WMfY4MUMtGzEBHaTCWyLnfGdEXdJ8hBSC2gs6g` |
| USDC mint (devnet) | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` |

Buy, sell, cancel, expiry and both dispute outcomes are verified on devnet with transaction signatures in [contracts/solana/escrow/deployments/devnet.md](contracts/solana/escrow/deployments/devnet.md). Build, deploy and script instructions: [contracts/solana/escrow/README.md](contracts/solana/escrow/README.md).

## Reference rates

Kalea prices every order the same way on every settlement network: one all-in price over a mid-market reference rate. Each currency has its own source: CoinGecko, which can be cross-checked against Reflector, or [Yadio](https://yadio.io). The network only changes the decimals of the settled USDC amounts.

### How CoinGecko API is used

Quotes are priced over a mid-market reference rate. For BRL and MXN the API takes it live from the [CoinGecko API](https://www.coingecko.com/en/api) (`simple/price` for USDC); BOB and PEN, which CoinGecko does not quote, come from [Yadio](#free-market-rates-from-yadio). Every priced response carries `rateSource` (`coingecko`, `yadio` or `demo`) and `rateAsOf`. If a live rate is unavailable or older than 10 minutes, `/v1/quotes` for that corridor answers `503 reference_rate_unavailable` instead of pricing on a demo value. Set `COINGECKO_API_KEY` and `COINGECKO_API_PLAN` in `apps/api/.env` (git-ignored, never committed; see `apps/api/.env.example`) to turn it on; without a key BRL and MXN use their demo rates.

The quote widget on the landing page shows where each reference rate came from: "Powered by CoinGecko", linked to the CoinGecko API page, next to a CoinGecko rate, a link to yadio.io next to a Yadio rate, and "Demo reference rate, not live market data" when the API prices a corridor on a demo rate. The public site uses the hosted API, which prices Brazil and Mexico from live rates cross-checked with Reflector, and Bolivia and Peru from Yadio. If the API cannot be reached, the widget falls back to local demo pricing, labelled "Demo pricing · illustrative values" ([#80](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/80)).

| Brazil, CoinGecko rate | Mexico, CoinGecko rate (Spanish) | Bolivia without a live source |
| --- | --- | --- |
| ![Quote widget for Brazil with the CoinGecko reference rate](docs/screenshots/coingecko-rate/br-coingecko-en.png) | ![Quote widget for Mexico in Spanish with the CoinGecko reference rate](docs/screenshots/coingecko-rate/mx-coingecko-es.png) | ![Quote widget for Bolivia labelled with a demo reference rate](docs/screenshots/coingecko-rate/bo-demo-en.png) |

### Free-market rates from Yadio

With `YADIO_RATES=true`, BOB and PEN are priced from [Yadio](https://yadio.io), a public API without a key that follows the free market of each country. It quotes 17 Latin American currencies in one request, so a new corridor does not need a new source: every currency except BRL, MXN and USD is read from it.

- Yadio quotes the US dollar, and Kalea takes 1 USDC as 1 USD for these rates. They do not follow USDC if it loses its peg.
- It updates every 5 minutes. A rate older than 15 minutes, or more than 30% away from the demo value, is not used: `/v1/quotes` answers `503 reference_rate_unavailable`.
- No second source checks these rates yet.
- [Its terms](https://yadio.io/terms.html) require naming and linking yadio.io wherever a rate is used or shown, and access can end without notice.

### Reflector cross-check

With `REFLECTOR_NETWORK=testnet`, each CoinGecko rate is also cross-checked against the [Reflector](https://reflector.network) price oracles on Stellar, whichever network the order settles on. Quotes carry `rateCheckedBy`: `reflector`, or `null` when no fresh oracle price was available. A difference above `REFLECTOR_MAX_DIVERGENCE` (default 2%) degrades the corridor, which answers the same `503 reference_rate_unavailable`.

## CoinGecko hackathon submission

Live reference rates are Kalea's submission to the CoinGecko × Superteam "Long Tail" hackathon. The full write-up, with the example response and the limits, is in [docs/hackathon/coingecko-long-tail.md](docs/hackathon/coingecko-long-tail.md).

### How Solana is used

The quote fixes the USDC amounts, and the Solana escrow program on devnet ([details](#solana-devnet)) locks and settles them. A Brazil buy order for 20 BRL, priced from the live CoinGecko USDC/BRL rate, was locked, marked paid and released on devnet: 3.446637 USDC locked, then 3.39236 to the end user, 0.050885 to the merchant reward vault and 0.003392 to the insurance fund in one release ([order 7qP9r8TG…](https://explorer.solana.com/address/7qP9r8TG52jetAHjBECDuDa58cKe4irq4ee1rUa59L1u?cluster=devnet), signatures in [#78](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/78)). `pnpm --filter @kalea/api devnet:quote` prints the amounts for a live quote, and `contracts/solana/escrow/scripts/flows.mjs` simulates the lock, or sends it with `--send`.

### Built since 1 December 2026

- Reference rates: a `RateSource` port ([#74](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/74)), the CoinGecko adapter with `rateSource`, `rateAsOf` and the 503 when degraded ([#75](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/75)), and the rate source and attribution in the web quote widget ([#80](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/80)).
- Live quotes into the Solana escrow on devnet ([#78](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/78)).
- Around it: multichain settlement ports (ADR 0001), Solana escrow tests and a generated `@solana/kit` client, and CI security checks. The full list is in the [submission](docs/hackathon/coingecko-long-tail.md#what-was-built-since-1-december-2026). The Solana escrow itself was deployed on 29 November, before the window.

Powered by [CoinGecko](https://www.coingecko.com/en/api).

## Repository layout

```text
KALEA/
├── apps/
│   ├── web/        # Astro landing and merchant app (Preact islands)
│   └── api/        # Hono API: quotes, orders, SEP-10 auth
├── packages/
│   ├── shared/           # Domain types, pricing, order lifecycle and demo data
│   ├── settlement/       # Chain-agnostic settlement ports
│   ├── chain-stellar/    # Stellar adapter: SEP-10, escrow reader and watcher, testnet demo
│   └── rates-reflector/  # Reads the Reflector oracles on Stellar
├── contracts/
│   ├── stellar/    # Soroban escrow v1 (reward vault, insurance pending)
│   └── solana/     # Solana escrow program (Anchor) and devnet scripts
├── legacy/         # Frozen historical prototype
├── brand/          # Logo and visual identity explorations
└── docs/           # Product and technical documentation
```

## Local development

The requirements and the first steps are in [How to run](#how-to-run).

| Command | What it does |
| --- | --- |
| `pnpm dev` | Runs all apps in parallel |
| `pnpm dev:web` | Runs only the web app |
| `pnpm dev:api` | Runs only the API |
| `pnpm format` | Formats every file with Prettier |
| `pnpm format:check` | Checks the formatting with Prettier |
| `pnpm typecheck` | Type-checks every package |
| `pnpm test` | Runs every package's tests |
| `pnpm test:unit` | Runs the unit tests, without the order lifecycle test |
| `pnpm test:integration` | Runs the order lifecycle test of the API |
| `pnpm test:e2e` | Runs the browser tests of the website (Playwright; see [AGENTS.md](AGENTS.md#43-end-to-end-e2e-tests) for the one-time setup) |
| `pnpm build` | Builds every package |
| `pnpm demo:stellar` | Runs a buy order on Stellar testnet ([details](#run-a-buy-order-yourself)) |
| `pnpm demo:stellar:api` | Runs the same order through the API ([details](#run-a-buy-order-yourself)) |
| `pnpm brand:kit` | Regenerates the downloadable brand kit |

The API reads its settings from `apps/api/.env`. `SERVER_SIGNING_SECRET` is a Stellar secret key used to sign SEP-10 challenges, and `JWT_SECRET` has at least 32 random characters. Locally both are optional; `JWT_SECRET` is required when `NODE_ENV=production`. Use testnet keys only.

Demo credentials use comma-separated `<id>:<value>` pairs:

- API `DATABASE_URL`: PostgreSQL connection string (`postgres://user:password@host:5432/kalea`). Migrations run at startup. Unset keeps state in memory, which a restart loses.
- API `ESCROW_CONTRACT_ID`: Stellar escrow contract whose events move the orders. Unset runs no watcher. `STELLAR_RPC_URL` sets its RPC server; the public one is the default on testnet, and `stellar:pubnet` requires it.
- API `FEE_SPONSOR_SECRET`: Stellar secret key (`S...`) of an account that only pays network fees. With it and `ESCROW_CONTRACT_ID`, the scheduled pass of the Worker submits `expire` and `dispute` when they are due. Use a testnet account of its own, and never commit it.
- API `SEED_DEMO_DATA`: `true` or `false`. Unset seeds the demo integrators and merchants only without `DATABASE_URL`. See [docs/operator-guide.md](docs/operator-guide.md) to add real pilot users.
- API `INTEGRATOR_API_KEYS`: integrator id and raw API key (at least 24 characters), e.g. `int_wallet:<key>,int_payments:<key>`. Keys are hashed at startup. The integrator must be stored: with `DATABASE_URL`, `int_wallet` and the other demo ids exist only with `SEED_DEMO_DATA=true`. The same applies to the merchant ids in `MERCHANT_*`. A missing one is named in a startup warning.
- API `MERCHANT_ACCOUNTS`: merchant id and the Stellar public key it signs SEP-10 challenges with, e.g. `mer_andes:G...,mer_rio:G...,mer_azteca:G...`.
- API `PRIVY_APP_ID` and `PRIVY_VERIFICATION_KEY` (optional, set together): enable `POST /v1/merchants/auth/privy`, which verifies a Privy access token (ES256, issuer and audience pinned) and returns the same merchant JWT as SEP-10. Use the app's public verification key, never the Privy app secret. `MERCHANT_PRIVY_USERS` links merchants to Privy users as `<merchantId>:<did:privy:...>` pairs.
- API `MERCHANT_SOLANA_ACCOUNTS`: `<merchantId>:<base58 public key>` pairs allowed to sign in with a Solana wallet message (`GET /v1/merchants/auth/solana/challenge`, `POST /v1/merchants/auth/solana/token`). The challenge is single use, expires in 5 minutes and is bound to the account, the home domain and `solana:devnet`. No third party is involved. Set `HOME_DOMAIN` to the host of the web app that shows the sign-in button: the wallet compares it with the page it is signing for and warns when they differ.
- API `LOCK_TIMEOUT_SECS`: seconds after which an order whose escrow was not locked expires, from 60 to 604800 (default `300`).
- API `PAYMENT_TIMEOUT_SECS` and `CONFIRMATION_TIMEOUT_SECS`: escrow timeouts of new orders in seconds, from 60 to 604800 (defaults `300` and `900`). The first is the time to pay the fiat after the lock, the second the time to confirm it after it was marked as paid.
- API `TRUST_PROXY`: number of reverse proxies in front of the API (default `0`). Rate limits (demo routes 30/min, `/v1/merchants/auth/*` 60/min, per client address) use the socket address, or with a value above 0 the Nth entry from the right of `X-Forwarded-For`. Set the real number: with `0` behind a proxy every client shares one bucket, and a value larger than the real one lets clients pick their own.
- Web `PUBLIC_API_URL`: API base URL, inlined at build time (default `http://localhost:8787`). Set it in the environment or in `apps/web/.env`.

The web is a static Astro site; only the quote demo and the merchant dashboard ship JavaScript (Preact islands). The landing quote demo calls the API's public demo endpoints (`GET /v1/demo/corridors`, `POST /v1/demo/quote`), which are unauthenticated and rate limited per IP, so the web holds no integrator key. If the API is unreachable, the demo falls back to local demo pricing.

CI (`.github/workflows/ci.yml`) runs `pnpm typecheck`, `pnpm test` and the web build on every pull request.

## Current status

| Area | In code today | Planned |
| --- | --- | --- |
| Domain model | Countries, fiat currencies, rails, integrators, merchants, all-in quotes, QR payments, one order lifecycle (demo data) | — |
| API | `/v1` integrator API (hashed API keys, corridors, quotes, orders, prefunded balance and fee debit), merchant SEP-10 login, simulated escrow lifecycle with a 7-day reward lock, state in memory or PostgreSQL. Hosted for the pilot on Cloudflare Workers with PostgreSQL ([deployment](docs/deployment.md), [health check](https://kalea-pilot-api.moisescisnerosdl.workers.dev/health)) | Real Soroban escrow, webhooks, integrator SDK |
| Web | B2B landing in English, Spanish and Portuguese, corridor quote demo, merchant dashboard (orders and rewards) | Integrator dashboard |
| Escrow | Soroban escrow v1 with the review fixes, deployed on testnet ([Stellar (testnet)](#stellar-testnet)). Solana port deployed on devnet ([Solana (devnet)](#solana-devnet)). Neither is audited. | API integration, merchant reward vault and insurance fund contracts, external audit ([contracts/README.md](contracts/README.md)) |
| Identity | Not implemented | KYC, liveness and social-proof providers behind ports |
| Regulation | Out of MVP scope | Licensing requirements will be assessed per country |

Integrators, merchants and offers in the current code are demo data on testnet. Prices use demo rates unless a live source is configured: CoinGecko for BRL and MXN, Yadio for BOB and PEN.

## Documentation

- [Business model](docs/business-model.md)
- [Architecture](docs/architecture.md)
- [Order lifecycle](docs/order-lifecycle.md)
- [Escrow specification](docs/escrow-spec.md)
- [Testnet pilot deployment](docs/deployment.md)
- [Solana tooling research](docs/solana-research.md)
- [CoinGecko hackathon submission](docs/hackathon/coingecko-long-tail.md)
- [Stellar "Build Your Bridge" hackathon record](docs/hackathon/stellar-build-your-bridge.md)
- [Stellar "Full Orbit" hackathon record](docs/hackathon/stellar-full-orbit.md)
- [Contributing](CONTRIBUTING.md)
- [Contracts](contracts/README.md)
- [Legacy prototype](legacy/README.md)

## License

[Apache 2.0](LICENSE).
