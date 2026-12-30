# Stellar "Full Orbit" hackathon

A record of the Stellar work merged into Kalea from 14 to 29 December 2026, for "Stellar Hacks: Full Orbit". Dates are in UTC. Last updated: 29 December. Issue: [#164](https://github.com/Zer0-Knowledge-Hack/KALEA/issues/164).

## What Kalea is

Kalea is B2B fiat <-> USDC ramp infrastructure for Latin America. Businesses embed local-currency on-ramps and off-ramps through one API. Independent merchants (liquidity providers) move local fiat under their own accounts, and Kalea settles only USDC through a per-order escrow with fixed amounts. Stellar is its first settlement network.

To run a buy order on testnet with one command, see [How to run](../../README.md#how-to-run).

## Before 14 December

- Merchant sign-in with SEP-10 ([#2](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/2), 7 November).
- The first Soroban escrow ([#5](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/5), 8 November). Its v0 and v1 builds were deployed on testnet on 7 November.
- ADR 0001, the multichain settlement design ([#50](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/50), [#67](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/67), 10 and 11 December).

## Merged from 14 to 21 December

The ["Build Your Bridge" record](stellar-build-your-bridge.md) already covers this work:

| Area | Work |
| --- | --- |
| Settlement architecture | Chain identifiers and settlement ports ([#66](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/66)), and the chain on orders and merchants ([#81](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/81)) |
| Stellar adapter | SEP-10 sign-in moved to `packages/chain-stellar` ([#76](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/76)) |
| Escrow hardening | Upgrades wait for open orders, and each order fixes its arbiter and payout accounts when it is locked ([#103](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/103)) |
| Reference rates | Live rates cross-checked against the Reflector oracles on Stellar ([#104](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/104)) |

## Merged from 24 December

| Area | Work |
| --- | --- |
| Escrow specification | One specification for every network, with shared test vectors ([#132](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/132), [#138](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/138)) |
| Escrow contract | The `operator` role is removed, so only the party that pays the fiat can cancel a locked order, and the reward vault and insurance fund must be different accounts ([#147](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/147)) |
| Testnet deployments | A quote and flow script ([#121](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/121)), the deployment of 25 December ([#129](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/129)) and the current one of 26 December ([#147](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/147)) |
| Stellar adapter | Reads escrows and watches their events from a saved position ([#135](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/135)). Builds, authorizes and sends `lock`, `mark_paid` and `release`, paid by a sponsor account; the owner signs only the Soroban authorization ([#160](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/160)). It also builds `cancel`, `expire`, `dispute` and `resolve`, and the sponsor pays only for a call that matches what the adapter built ([#170](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/170)) |
| One-command demo | `pnpm demo:stellar` runs a whole buy order on testnet with throwaway accounts ([#161](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/161)) |
| The same order through the API | `pnpm demo:stellar:api` creates the order through `/v1` and settles it on testnet. Only the escrow events move the order ([#168](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/168)) |
| Orders and quotes | The escrow's minimum of 1 USDC applies to quotes ([#93](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/93)), and an order keeps the price and amounts of its quote ([#94](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/94)) |
| Orders on-chain | An order records its two on-chain accounts and its escrow timeouts, the adapter checks that an account can receive USDC, and escrow events can be applied to an order after a check against the network. The hosted API does not run the USDC check yet ([#136](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/136)) |
| Missed events | One pass compares every open order with its escrow and applies the transitions that the events did not deliver ([#152](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/152)) |
| Escrow watcher | The API reads the new escrow events every minute on Cloudflare Workers, or every five seconds on Node.js, and continues from its saved position after a restart. It also runs the check of missed events. The hosted API has run it since 27 December ([#162](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/162)). Reading the event history stays within the request limit of a Worker run ([#171](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/171)) |
| Order timeouts | A scheduled pass expires the orders that were never locked ([#159](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/159)). With a fee sponsor account, it also submits `expire` and `dispute` when their timeouts pass, and the order follows the escrow events ([#175](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/175)). The hosted API does not have that account yet |
| Pilot API | State in PostgreSQL ([#122](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/122)), commands to add integrators and merchants ([#130](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/130)), merchant sessions tied to a chain-qualified account ([#120](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/120)) and hosting on Cloudflare Workers ([#148](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/148)) |
| Design and documentation | ADR 0002, the design of the testnet pilot, still `Proposed` ([#119](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/119)), the layout of the on-chain code ([#106](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/106)) and the Stellar section of the README ([#133](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/133)) |

The Solana, CoinGecko and website work of the same period is not listed here, and neither are test, CI and dependency updates.

## On testnet

| Piece | Address |
| --- | --- |
| Escrow contract | [`CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH`](https://stellar.expert/explorer/testnet/contract/CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH) |
| USDC (Circle testnet, Stellar Asset Contract) | [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) |

Six flows ran on this contract. This is the transaction that ends each one:

| Flow | Final transaction |
| --- | --- |
| Buy | [release](https://stellar.expert/explorer/testnet/tx/1102bcb285403911c27a0b0d3c45d85e9239d11907758922e645a95c52202fa0) |
| Sell | [release](https://stellar.expert/explorer/testnet/tx/5298b48e7a485e8a43fe66340a1b948e3a943e9656370fff7a466d7b79e1073f) |
| Cancel before fiat is sent | [cancel](https://stellar.expert/explorer/testnet/tx/5248cf81b8318cd8e42e54356f02b0fca27d179ec87e84a105507a1df7de1aa1) |
| Expire after the payment timeout | [expire](https://stellar.expert/explorer/testnet/tx/4b3a7058c85e43a238f251a3f74f686242dde1018c8f93335602da8582add231) |
| Dispute, released to the recipient | [resolve](https://stellar.expert/explorer/testnet/tx/35fb5a34c3cfa5bfcc9f27a04062be2e7675eab5f5bdca90dc0ef0283dc42975) |
| Dispute, refunded to the depositor | [resolve](https://stellar.expert/explorer/testnet/tx/f3a359deb8d341d37fb6aada679e01ee1bcde8c4dc5e2f3524bdac88c3112f12) |

All their transactions, the WASM hash and the earlier deployments are in [testnet.md](../../contracts/stellar/deployments/testnet.md).

## Stellar tools used

- **Soroban:** the escrow contract, in [contracts/stellar/](../../contracts/stellar/README.md).
- **Soroban authorization entries:** in `pnpm demo:stellar` and in the buy, sell, cancel and expire flows above, the owner signs only the authorization, and a sponsor account sends the transaction and pays the fee.
- **Stellar Asset Contract:** the escrow holds and pays Circle's testnet USDC through it.
- **Reflector (SEP-40):** its oracles price the demo, and the API can cross-check its live CoinGecko rates against them. The hosted API runs this check for Brazil and Mexico.
- **SEP-10 and Freighter:** merchants sign in to the dashboard with their Stellar account.
- **Stellar RPC, Friendbot and the testnet exchange:** the adapter reads and sends through the RPC; the demo gets its test XLM and USDC from the other two.
- **Stellar CLI:** builds and deploys the contract. The flow script uses it.

## Simulated or unfinished

- Testnet only, and not audited.
- Fiat payments are simulated.
- The API follows the events of the escrow. With a fee sponsor configured, it also builds the order transactions for their owners to sign, and submits them. The pilot has not enabled that yet, so its own lifecycle endpoints are still a simulation ([#64](https://github.com/Zer0-Knowledge-Hack/KALEA/issues/64)). `pnpm demo:stellar` calls the contract directly; in `pnpm demo:stellar:api` the command plays the merchant and the user, and the API follows the order from the events.
- Bolivia and Peru use free-market reference rates from Yadio, and no second source checks them yet.
- The reward vault and insurance fund are plain accounts, so the 7-day reward lock is not enforced on-chain ([#40](https://github.com/Zer0-Knowledge-Hack/KALEA/issues/40)).
- The arbiter and the admin are single test accounts, not the multisigs that the specification requires.
