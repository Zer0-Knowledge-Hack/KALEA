# Kalea

**B2B fiat <-> USDC ramp infrastructure for Latin America.**

Website: [getkalea.pages.dev](https://getkalea.pages.dev)

Kalea lets any business add local-currency on-ramps and off-ramps to its product through one API. Local fiat moves directly between end users and independent merchants (liquidity providers) under their own accounts. Kalea never holds local fiat: it matches orders, prices them per country, and settles only USDC through a per-order escrow with fixed amounts. Stellar is the first settlement network and Solana is being added behind the same API ([ADR 0001](docs/adr/0001-multichain-settlement.md)).

Kalea is not a consumer exchange, a wallet, or a P2P marketplace. Its customers are the businesses that integrate it.

> **Status:** early stage. The API and escrow lifecycle run as an in-memory simulation on testnet; the reviewed Soroban escrow v1 is deployed on Stellar testnet and its flows are verified on-chain ([Stellar (testnet)](#stellar-testnet)), but the API does not use it yet; the reward vault and insurance fund contracts are pending. See [Current status](#current-status).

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

The reviewed `kalea-escrow` v1 runs on Stellar testnet and settles Circle's testnet USDC. It was deployed on 25 December 2026 and replaces the 7 November build.

| Piece | Address |
| --- | --- |
| Escrow contract | [`CBPQB6FNP3MB7ISLCXNOVBRVPWHSLEDZPDTCE7ON377KEPPJ2MVQNPZP`](https://stellar.expert/explorer/testnet/contract/CBPQB6FNP3MB7ISLCXNOVBRVPWHSLEDZPDTCE7ON377KEPPJ2MVQNPZP) |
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
| Buy | [release](https://stellar.expert/explorer/testnet/tx/18d2a8efcabbce7b34914f419bfecd77f142c85781a85d8a8ca94016fdb4e9c8) |
| Sell | [release](https://stellar.expert/explorer/testnet/tx/ea595fb6ad6e2ee7b145ad4b4031fd06f7af6b92464c7e21f19570f7e3b57795) |
| Cancel before fiat is sent | [cancel](https://stellar.expert/explorer/testnet/tx/0be2941b2238a9bbc5fb7dc9522cff076d8226d7b593184a7af0ecd20f52eeec) |
| Expire after the payment timeout | [expire](https://stellar.expert/explorer/testnet/tx/a49c08cfeefc507b2b884c7a58126f892e6a5984bc9792da6dcff20867ed2049) |
| Dispute, released to the recipient | [resolve](https://stellar.expert/explorer/testnet/tx/0f68e4a3d100f1ce26bf48437b833a340c1c31237b08c126c2396b6767ff31f7) |
| Dispute, refunded to the depositor | [resolve](https://stellar.expert/explorer/testnet/tx/d33164c149d026a854ece6df88317e05100e3cf7ba7662829ea226b84c79ccf1) |

Every transaction, the WASM hash and the final balances are in [contracts/stellar/deployments/testnet.md](contracts/stellar/deployments/testnet.md).

### Check an order

This reads the buy order above from testnet. It is a simulation, so it needs no keys and sends nothing. The result shows the amounts in base units (7 decimals) and `"status":"Released"`.

```sh
stellar contract invoke \
  --id CBPQB6FNP3MB7ISLCXNOVBRVPWHSLEDZPDTCE7ON377KEPPJ2MVQNPZP \
  --source-account GB4SR75Q5Q6BPW6ZBOFWPCMCHUDN3FY2L2KPV3ANUZ5SD63FIVPFPMVR \
  --rpc-url https://soroban-testnet.stellar.org \
  --network-passphrase "Test SDF Network ; September 2015" \
  --send=no -- get_order --id 0
```

### Run one buy order with no keys

From a clean clone (Node.js 22 and pnpm only; no keys, wallet, or Stellar CLI):

```sh
pnpm install
pnpm demo:stellar
```

The script generates three throwaway in-memory keypairs (sponsor, merchant, user) without writing any key to disk or printing any secret seed, funds them via Friendbot, adds Circle testnet USDC trustlines, acquires Circle testnet USDC through an SDEX path-payment (if testnet SDEX lacks liquidity it exits cleanly with an explicit message instead of asking for keys or falling back to another issuer), reads the BRL/USDC reference rate from the Reflector oracles on Stellar testnet, and runs `lock -> mark_paid -> release` on `kalea-escrow`. The sponsor is the transaction source and pays network fees for every transaction; for the escrow calls (`lock`, `mark_paid`, `release`), the merchant and user sign only their Soroban authorization entries (classic setup ops `changeTrust` and SDEX path-payment carry a classic operation signature because Stellar classic operations do not use Soroban authorization entries). It then verifies on-chain that the order status is `Released` and that the user holds the exact expected USDC balance.

**What is simulated:** the local Pix payment is simulated (a random receipt hash is attached to `mark_paid`), and the API does not use the escrow contract yet.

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
- The API still simulates the order lifecycle in memory; it does not call the escrow yet ([#64](https://github.com/Zer0-Knowledge-Hack/KALEA/issues/64)).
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

Kalea prices every order the same way on every settlement network: one all-in price over a mid-market reference rate. The rate comes from CoinGecko and can be cross-checked against Reflector. The network only changes the decimals of the settled USDC amounts.

### How CoinGecko API is used

Quotes are priced over a mid-market reference rate. For BRL and MXN the API takes it live from the [CoinGecko API](https://www.coingecko.com/en/api) (`simple/price` for USDC); BOB and PEN, which CoinGecko does not quote, keep their demo rates. Every priced response carries `rateSource` (`coingecko` or `demo`) and `rateAsOf`. If a live rate is unavailable or older than 10 minutes, `/v1/quotes` for that corridor answers `503 reference_rate_unavailable` instead of pricing on a demo value. Set `COINGECKO_API_KEY` and `COINGECKO_API_PLAN` in `apps/api/.env` (git-ignored, never committed; see `apps/api/.env.example`) to turn it on; without a key every corridor uses its demo rate.

The quote widget on the landing page shows where each reference rate came from: "Powered by CoinGecko", linked to the CoinGecko API page, next to a live rate, and "Demo reference rate, not live market data" when the API prices a corridor on a demo rate. No API is hosted yet, so the public site falls back to local demo pricing, labelled "Demo pricing · illustrative values" ([#80](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/80)).

| Brazil, CoinGecko rate | Mexico, CoinGecko rate (Spanish) | Bolivia, demo rate |
| --- | --- | --- |
| ![Quote widget for Brazil with the CoinGecko reference rate](docs/screenshots/coingecko-rate/br-coingecko-en.png) | ![Quote widget for Mexico in Spanish with the CoinGecko reference rate](docs/screenshots/coingecko-rate/mx-coingecko-es.png) | ![Quote widget for Bolivia labelled with a demo reference rate](docs/screenshots/coingecko-rate/bo-demo-en.png) |

### Reflector cross-check

With `REFLECTOR_NETWORK=testnet`, each live rate is also cross-checked against the [Reflector](https://reflector.network) price oracles on Stellar, whichever network the order settles on. Quotes carry `rateCheckedBy`: `reflector`, or `null` when no fresh oracle price was available. A difference above `REFLECTOR_MAX_DIVERGENCE` (default 2%) degrades the corridor, which answers the same `503 reference_rate_unavailable`.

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
│   ├── shared/           # Shared domain types and demo data
│   ├── settlement/       # Chain-agnostic settlement ports and ChainRegistry
│   ├── chain-stellar/    # Stellar SEP-10 auth, escrow reader/watcher, testnet buy demo
│   └── rates-reflector/  # Reflector SEP-40 oracle reader
├── contracts/
│   ├── stellar/    # Soroban escrow v1 (reward vault, insurance pending)
│   └── solana/     # Solana escrow program (Anchor) and devnet scripts
├── legacy/         # Frozen historical prototype
├── brand/          # Logo and visual identity explorations
└── docs/           # Product and technical documentation
```

## Local development

Requirements: Node.js 22 and pnpm (version pinned in `package.json`).

```sh
pnpm install
cp apps/api/.env.example apps/api/.env
pnpm dev          # web on :3000, api on :8787
```

| Command | What it does |
| --- | --- |
| `pnpm dev` | Runs all apps in parallel |
| `pnpm dev:web` | Runs only the web app |
| `pnpm dev:api` | Runs only the API |
| `pnpm demo:stellar` | Runs one full buy order on Stellar testnet with throwaway keys |
| `pnpm typecheck` | Type-checks every package |
| `pnpm format:check` | Checks formatting with Prettier |
| `pnpm test` | Runs every package's tests |
| `pnpm test:unit` | Runs unit tests across packages |
| `pnpm test:integration` | Runs the API lifecycle integration test |
| `pnpm test:e2e` | Runs the web app Playwright E2E suite |
| `pnpm build` | Builds every package |

The API needs `SERVER_SIGNING_SECRET` (a Stellar secret key used to sign SEP-10 challenges) and `JWT_SECRET` (at least 32 random characters, required when `NODE_ENV=production`) in `apps/api/.env`. Use testnet keys only.

Demo credentials use comma-separated `<id>:<value>` pairs:

- API `DATABASE_URL`: PostgreSQL connection string (`postgres://user:password@host:5432/kalea`). Migrations run at startup. Unset keeps state in memory, which a restart loses.
- API `SEED_DEMO_DATA`: `true` or `false`. Unset seeds the demo integrators and merchants only without `DATABASE_URL`. See [docs/operator-guide.md](docs/operator-guide.md) to add real pilot users.
- API `INTEGRATOR_API_KEYS`: integrator id and raw API key (at least 24 characters), e.g. `int_wallet:<key>,int_payments:<key>`. Keys are hashed at startup. The integrator must be stored: with `DATABASE_URL`, `int_wallet` and the other demo ids exist only with `SEED_DEMO_DATA=true`. The same applies to the merchant ids in `MERCHANT_*`. A missing one is named in a startup warning.
- API `MERCHANT_ACCOUNTS`: merchant id and the Stellar public key it signs SEP-10 challenges with, e.g. `mer_andes:G...,mer_rio:G...,mer_azteca:G...`.
- API `PRIVY_APP_ID` and `PRIVY_VERIFICATION_KEY` (optional, set together): enable `POST /v1/merchants/auth/privy`, which verifies a Privy access token (ES256, issuer and audience pinned) and returns the same merchant JWT as SEP-10. Use the app's public verification key, never the Privy app secret. `MERCHANT_PRIVY_USERS` links merchants to Privy users as `<merchantId>:<did:privy:...>` pairs.
- API `MERCHANT_SOLANA_ACCOUNTS`: `<merchantId>:<base58 public key>` pairs allowed to sign in with a Solana wallet message (`GET /v1/merchants/auth/solana/challenge`, `POST /v1/merchants/auth/solana/token`). The challenge is single use, expires in 5 minutes and is bound to the account, the home domain and `solana:devnet`. No third party is involved. Set `HOME_DOMAIN` to the host of the web app that shows the sign-in button: the wallet compares it with the page it is signing for and warns when they differ.
- API `TRUST_PROXY`: number of reverse proxies in front of the API (default `0`). Rate limits (demo routes 30/min, `/v1/merchants/auth/*` 60/min, per client address) use the socket address, or with a value above 0 the Nth entry from the right of `X-Forwarded-For`. Set the real number: with `0` behind a proxy every client shares one bucket, and a value larger than the real one lets clients pick their own.
- Web `PUBLIC_API_URL`: API base URL, inlined at build time (default `http://localhost:8787`). Set it in the environment or in `apps/web/.env`.

The web is a static Astro site; only the quote demo and the merchant dashboard ship JavaScript (Preact islands). The landing quote demo calls the API's public demo endpoints (`GET /v1/demo/corridors`, `POST /v1/demo/quote`), which are unauthenticated and rate limited per IP, so the web holds no integrator key. If the API is unreachable, the demo falls back to local demo pricing.

CI (`.github/workflows/ci.yml`) runs `pnpm typecheck`, `pnpm test` and the web build on every pull request.

## Current status

| Area | In code today | Planned |
| --- | --- | --- |
| Domain model | Countries, fiat currencies, rails, integrators, merchants, all-in quotes, QR payments, one order lifecycle, and PostgreSQL persistence behind repository ports | — |
| API | `/v1` integrator API (hashed API keys, corridors, quotes, orders, prefunded balance and fee debit), merchant SEP-10 login, simulated escrow lifecycle with a 7-day reward lock | Real Soroban escrow, webhooks, integrator SDK |
| Web | Localized B2B landing (`en`, `es`, `pt-br`), corridor quote demo, merchant dashboard (orders and rewards) | Integrator dashboard |
| Escrow | Soroban escrow v1 with the review fixes, deployed on testnet ([Stellar (testnet)](#stellar-testnet)). Solana port deployed on devnet ([Solana (devnet)](#solana-devnet)). Neither is audited. | API integration, merchant reward vault and insurance fund contracts, external audit ([contracts/README.md](contracts/README.md)) |
| Identity | Not implemented | KYC, liveness and social-proof providers behind ports |
| Regulation | Out of MVP scope | Licensing requirements will be assessed per country |

All prices and offers in the current code are demo data on testnet.

## Documentation

- [Business model](docs/business-model.md)
- [Architecture](docs/architecture.md)
- [Order lifecycle](docs/order-lifecycle.md)
- [Testnet pilot deployment](docs/deployment.md)
- [Solana tooling research](docs/solana-research.md)
- [CoinGecko hackathon submission](docs/hackathon/coingecko-long-tail.md)
- [Stellar "Build Your Bridge" hackathon record](docs/hackathon/stellar-build-your-bridge.md)
- [Contributing](CONTRIBUTING.md)
- [Contracts](contracts/README.md)
- [Legacy prototype](legacy/README.md)

## License

[Apache 2.0](LICENSE).
