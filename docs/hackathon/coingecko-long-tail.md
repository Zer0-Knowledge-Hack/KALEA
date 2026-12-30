# CoinGecko × Superteam "Long Tail" hackathon submission

> **Update (29 December 2026):** This document describes the API before [#179](https://github.com/Zer0-Knowledge-Hack/KALEA/issues/179). The API now prices BRL and MXN from Reflector on Stellar, cross-checked against Yadio, and no longer calls CoinGecko; the CoinGecko adapter remains only for the `devnet:quote` and `escrow:quote` scripts.

Track: Trading & Financial Markets with CoinGecko data. Issue: [#72](https://github.com/Zer0-Knowledge-Hack/KALEA/issues/72).

## What Kalea is

Kalea is B2B fiat <-> USDC ramp infrastructure for Latin America. Businesses (wallets, payment collection, SaaS) embed local-currency on-ramps, off-ramps and QR payments through one API. Independent merchants (liquidity providers) move local fiat under their own accounts; Kalea never holds local fiat. It matches orders, prices them per country, and settles only USDC through a per-order escrow with fixed amounts. Kalea is not a consumer exchange, a wallet or a P2P marketplace: its customers are the businesses that integrate it.

## The feature: live USDC reference rates

Every Kalea quote is an all-in price built on a mid-market reference rate: a buy markup or a sell discount, a merchant reward and an insurance fee on top of it. Until this feature, that reference rate was a hardcoded demo constant per currency. On 11 December 2026 the constants were 6.5% (BRL) and 7.8% (MXN) away from the market, more than the whole spread.

The new feature takes the reference rate from CoinGecko for the currencies CoinGecko quotes, and refuses to price an integrator order on an outdated value.

| Corridor | Currency | Reference rate |
| --- | --- | --- |
| Brazil | BRL | live from CoinGecko |
| Mexico | MXN | live from CoinGecko |
| Bolivia | BOB | demo rate at the time of this feature (CoinGecko does not quote BOB); live from Yadio since [#174](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/174) |
| Peru | PEN | demo rate at the time of this feature (CoinGecko does not quote PEN); live from Yadio since [#174](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/174) |

### How the CoinGecko API is used

- **Endpoint:** [`/simple/price`](https://docs.coingecko.com/reference/simple-price) with `ids=usd-coin`, the covered currencies as `vs_currencies` (`brl,mxn` today) and `include_last_updated_at=true`. One request covers every currency.
- **Plans:** `COINGECKO_API_PLAN=demo` calls `api.coingecko.com` with the `x-cg-demo-api-key` header; `pro` calls `pro-api.coingecko.com` with `x-cg-pro-api-key`. The key is sent in a header only, never in a URL, and never reaches the browser.
- **Call budget:** rates are fetched only when a request needs them, never on a background poller. Concurrent requests share one fetch, and its result, including a failure, is reused for 60 seconds. That is at most one call a minute under constant traffic.
- **Freshness:** the quote's `rateAsOf` is CoinGecko's `last_updated_at`, not the time Kalea fetched it. A rate older than 10 minutes is not served.
- **Validation:** a rate is accepted only if it is finite and positive, within 30% of the demo value, at most 10 minutes old and not in the future, and not older than the last accepted rate. A failed or rejected fetch keeps serving the last accepted rate while it is under 10 minutes old.
- **Degraded mode:** when BRL or MXN has no accepted rate, a quote for that corridor on the authenticated integrator endpoint `/v1/quotes` answers `503 reference_rate_unavailable` instead of pricing on the demo constant. An order is created only from a quote that is at most five minutes old, at its price. `/v1/corridors` and the public `/v1/demo/*` endpoints keep answering, labelled `rateSource: demo`.
- **Labelled responses:** every priced response and every corridor carries `rateSource` (`coingecko` or `demo`) and `rateAsOf`, and orders store both, so an integrator can tell which rate an order was priced on.

### In the quote widget

With [#80](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/80), the landing page's quote widget shows, under the all-in rate, where the reference rate came from: "Mid-market reference from CoinGecko, updated {time}" with a linked "Powered by CoinGecko", or "Demo reference rate, not live market data" for Bolivia and Peru.

The rate is live market data, but the quote is a demo: the API simulates the order lifecycle, the escrow contracts are deployed only on test networks (Solana devnet and Stellar testnet), and no real money moves.

| Brazil, CoinGecko rate | Mexico, CoinGecko rate (Spanish) | Bolivia, demo rate |
| --- | --- | --- |
| ![Quote widget for Brazil with the CoinGecko reference rate](../screenshots/coingecko-rate/br-coingecko-en.png) | ![Quote widget for Mexico in Spanish with the CoinGecko reference rate](../screenshots/coingecko-rate/mx-coingecko-es.png) | ![Quote widget for Bolivia labelled with a demo reference rate](../screenshots/coingecko-rate/bo-demo-en.png) |

The vendor stays behind a port. `apps/api/src/rates/port.ts` defines `RateSource`; `static.ts` serves the demo constants (the default, so tests stay deterministic); `coingecko.ts` is the CoinGecko adapter; only `apps/api/src/index.ts` chooses it, and only when `COINGECKO_API_KEY` is set. The pricing model itself (`computeQuote`, spreads, reward and insurance) is unchanged; only its `midRate` input is live.

### Example

With a key set, a Brazil buy quote for 100 USDC through the public demo endpoint:

```sh
curl -s -X POST localhost:8787/v1/demo/quote \
  -H 'content-type: application/json' \
  -d '{"country":"BR","side":"buy","rail":"pix","amount":100,"amountIn":"usdc"}'
```

```json
{
  "demo": true,
  "quote": {
    "side": "buy",
    "country": "BR",
    "fiatCurrency": "BRL",
    "rail": "pix",
    "rate": 5.8548,
    "fiatAmount": 585.48,
    "usdcAmount": 100,
    "expiresAt": "2026-12-13T16:25:33.176Z",
    "rateSource": "coingecko",
    "rateAsOf": "2026-12-13T16:20:16.000Z",
    "kind": "transfer"
  }
}
```

CoinGecko quoted USDC at 5.74 BRL; the 2% buy markup gives the all-in rate of 5.8548.

## How Solana is used

Kalea settles USDC through a per-order escrow. Stellar was the first settlement network, and Solana is the second one behind the same API ([ADR 0001](../adr/0001-multichain-settlement.md)).

- An Anchor port of the escrow is deployed on Solana devnet: program [`EENC3ZjZmVkcCFAXPAaiByTsW5bTeeq1MtTji6E85Zvu`](https://explorer.solana.com/address/EENC3ZjZmVkcCFAXPAaiByTsW5bTeeq1MtTji6E85Zvu?cluster=devnet), settling Circle devnet USDC.
- It enforces the same lifecycle as the Stellar contract: lock, fiat sent, release with an atomic three-way split (recipient, merchant reward vault, insurance fund), and the cancel, expiry and dispute exits. Every path is verified on devnet with signatures in [contracts/solana/escrow/deployments/devnet.md](../../contracts/solana/escrow/deployments/devnet.md).
- The escrow fixes the USDC amounts at lock time. Those amounts come from a Kalea quote, and the quote's reference rate is the one this feature now takes from CoinGecko.
- On 15 December 2026 a Brazil buy order for 20 BRL was priced from the live CoinGecko rate (USDC/BRL mid 5.78, all-in 5.8956) and run on devnet with [#78](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/78): order [`7qP9r8TG…4irq4ee1rUa59L1u`](https://explorer.solana.com/address/7qP9r8TG52jetAHjBECDuDa58cKe4irq4ee1rUa59L1u?cluster=devnet) locked 3.446637 USDC ([lock](https://explorer.solana.com/tx/5Rg2NGfWun6JwrvLekMDwTNzqAexWAUf1mMxxePCDE91nc2YyXuVuEkDLStewRCV4nA2zJxoYtJFh2BjimA4UEWa?cluster=devnet)); [mark_paid](https://explorer.solana.com/tx/4cotg61LbSUFi1B696odtivCLNf7oTYpXD5WMsjXZ4v2oU1ZfuMVNvamTU4WcwvyFcUjHw2253RXuFwMXu39LS8v?cluster=devnet) and [release](https://explorer.solana.com/tx/55J9vFNJM21b5nGxEvdtCQxveLVLV1fTs7S5cYxmP2gvB16R7ozwY9HVpdciqfKubT6shLkbADRTUpGNUUPd7rz5?cluster=devnet) then paid 3.39236 USDC to a test end user, 0.050885 to the merchant reward vault and 0.003392 to the insurance fund. The quote, amounts and balances are recorded in `contracts/solana/escrow/deployments/devnet.md` by #78.
- To repeat it, `pnpm --filter @kalea/api devnet:quote` prints the amounts for a live quote, and `contracts/solana/escrow/scripts/flows.mjs` simulates the lock, or sends it with `--send`.

The escrow is not wired into the API yet: the API still runs the order lifecycle as an in-memory simulation. Wiring it in is ADR 0001 steps 5 and 6.

## What was built since 1 December 2026

| Area | Work |
| --- | --- |
| Reference rates (this feature) | `RateSource` port and static adapter ([#74](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/74)); CoinGecko adapter, `rateSource` and `rateAsOf` fields, and the 503 when degraded ([#75](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/75)); the rate source and CoinGecko attribution in the web quote widget ([#80](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/80)) |
| Multichain architecture | ADR 0001: settlement through ports and chain adapters ([#50](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/50), [#67](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/67)) |
| Solana escrow | LiteSVM lifecycle tests ([#54](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/54), [#69](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/69)); IDL and a Codama-generated `@solana/kit` client ([#57](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/57)); a Docker toolchain that reproduces the deployed program ([#58](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/58)) |
| Security and CI | Issue gate, merge queue and Rust dependency audit ([#59](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/59)); Gitleaks rules for Solana keypairs ([#71](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/71)) |

The Solana escrow program itself was deployed on devnet on 29 November 2026 ([#48](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/48)), before the build window.

## Run it locally

Requirements: Node.js 22 and pnpm (version pinned in `package.json`).

```sh
pnpm install
cp apps/api/.env.example apps/api/.env
```

In `apps/api/.env`, set:

- `COINGECKO_API_KEY`: your CoinGecko API key. `apps/api/.env` is git-ignored: never commit it or paste the key into an issue or PR. Gitleaks scans every PR.
- `COINGECKO_API_PLAN`: `demo` for a free Demo key, `pro` for a paid or Analyst key.

Then start the API and check the corridors. The API reads `.env` only at startup, so restart it after editing the file.

```sh
pnpm dev:api
curl -s localhost:8787/v1/demo/corridors
```

BR and MX show `rateSource: coingecko` with CoinGecko's `rateAsOf`; BO and PE show `rateSource: demo`. Without a key, every corridor shows `rateSource: demo` and quotes still return. The demo endpoints need no integrator key; the authenticated `/v1/quotes` and `/v1/orders` need `INTEGRATOR_API_KEYS` (see [configuration.md](../configuration.md)).

With the API running, also run `pnpm dev:web` and open http://localhost:3000 to see the labels in the quote widget.

Tests use a mocked `fetch` and make no network calls:

```sh
pnpm test
```

## Limits

- CoinGecko does not quote BOB or PEN, so Bolivia and Peru keep their demo rates. A second source would be its own issue. (Update, 29 December 2026: that second source is now [Yadio](../../README.md#free-market-rates-from-yadio), which prices both from live free-market rates.)
- No API is hosted today, so the public website shows demo rates. The live rates run locally. (Update, 27 December 2026: an API is hosted now, and the public website shows its live rates for Brazil and Mexico.)
- Testnet and devnet only. Neither escrow is audited.

Powered by [CoinGecko](https://www.coingecko.com/en/api).
