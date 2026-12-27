# Stellar "Build Your Bridge" hackathon

A record of the Stellar work done on Kalea during "Build Your Bridge", the hackathon by Stellar Chile, Stellar Türkiye and Rise In (8 to 20 December 2026). Issue: [#102](https://github.com/Zer0-Knowledge-Hack/KALEA/issues/102).

## What Kalea is

Kalea is B2B fiat <-> USDC ramp infrastructure for Latin America. Businesses embed local-currency on-ramps and off-ramps through one API. Independent merchants (liquidity providers) move local fiat under their own accounts, and Kalea settles only USDC through a per-order escrow with fixed amounts. Stellar is its first settlement network.

## Before the hackathon

The first Soroban escrow builds, v0 and v1, were deployed on testnet on 7 November 2026. They settled a test USDC issued by Kalea through its Stellar Asset Contract. The buy, sell, dispute and expire flows of v1 are recorded in [testnet.md](../../contracts/stellar/deployments/testnet.md).

## What was built

| Area | Work |
| --- | --- |
| Escrow hardening | Upgrades wait for open orders, and each order fixes its arbiter, reward vault and insurance fund when it is locked ([#103](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/103)) |
| Reference rates | Live CoinGecko rates are cross-checked against the Reflector oracles on Stellar testnet; a difference above 2% stops integrator quotes for that corridor ([#104](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/104), written by 20 December and merged on 21 December UTC) |
| Settlement architecture | ADR 0001 ([#50](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/50), [#67](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/67)), chain identifiers and settlement ports ([#66](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/66)), and the chain on orders and merchants ([#81](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/81)) |
| Stellar adapter | SEP-10 sign-in extracted into `packages/chain-stellar` ([#76](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/76)) |

## Stellar tools used

- **Soroban:** the per-order escrow contract, in [contracts/stellar/](../../contracts/stellar/README.md).
- **Stellar Asset Contract:** the test USDC issued by Kalea, which the 7 November builds settle.
- **Reflector:** its foreign-exchange and crypto oracles give USDC/BRL and USDC/MXN. Reads are simulated Soroban calls, so they need no account, signature or fee.
- **SEP-10:** merchant sign-in with a Stellar account.

## After the hackathon

The hardened escrow was deployed on testnet on 25 December 2026, with Circle's testnet USDC and amounts from live quotes. It is recorded in [testnet.md](../../contracts/stellar/deployments/testnet.md). The Stellar work after 20 December is in the ["Full Orbit" record](stellar-full-orbit.md).

## Limits

- Testnet only, and not audited.
- The API simulates the order lifecycle in memory and does not call the escrow yet.
- The reward vault and insurance fund are plain accounts; their contracts are not implemented.
