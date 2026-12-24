# ADR 0002: Stellar testnet pilot on the ADR 0001 ports

- **Status:** Proposed
- **Date:** 2026-12-24
- **Scope:** `apps/api`, `apps/web`, `packages/settlement`, `packages/chain-stellar`
- **Extends:** [ADR 0001](0001-multichain-settlement.md). It changes none of its decisions.

## Context

The goal is a pilot that test users can run on Stellar testnet: real escrow transactions with test USDC, and simulated fiat.

ADR 0001 defines the settlement ports, chain identifiers and the rule that chain events enter the domain through `canTransition()`. A pilot needs answers that ADR 0001 does not give:

- The API keeps its state in memory (`apps/api/src/store.ts`), so a restart loses orders, balances, applied events and watcher cursors.
- An order has no on-chain account for the end user, so `LockEscrowInput.depositor` or `recipient` cannot be filled.
- ADR 0001 says who signs each transition, but not how an unsigned transaction reaches the signer and comes back.

The pilot runs on Stellar only. That is a configuration choice (`KALEA_CHAINS=stellar:testnet`), not a design limit: nothing below may name Stellar outside `packages/chain-stellar` and the web app's Stellar wallet module.

## Decision

### 1. State lives behind repository ports

`apps/api` defines persistence ports expressed in domain terms, following the existing `apps/api/src/rates/port.ts` pattern. It has two adapters: in-memory (tests and local development) and PostgreSQL (hosted environments).

- Stored state: integrators and hashed API keys, merchants and their account links, quotes, orders, idempotency keys, the fee ledger and prefunded balances, applied event keys `(chain, txHash, eventIndex)` and one watcher cursor per chain.
- Operations that must not interleave (reserving merchant capacity, reserving the integrator fee, applying an event) run in one unit of work.
- Accounts are stored as CAIP-10 and chains as CAIP-2, as in ADR 0001 section 3.

### 2. The integrator supplies the end user's account at order creation

- The order stores it as a CAIP-10 `AccountRef` on `Order.chain`, fixed like the amounts. On a buy it is the recipient; on a sell it is the depositor.
- The merchant side is the account linked to the merchant for that chain.
- `WalletAuthPort.isValidAccount` checks the format. `SettlementPort` gains one domain operation that reports whether an account can receive the order's USDC (a trustline on Stellar, a token account on Solana).
- Kalea still holds no end-user key.

### 3. Build, sign, submit

1. The caller asks the API for the transaction of one order action.
2. The API checks that the caller's role may take that action and builds it through `SettlementPort`.
3. The owner signs it in their wallet (`WalletPort`): the merchant in the web dashboard, the end user in the integrator's app.
4. The caller returns the signed transaction. The API accepts it only if it matches the one it built for that order and action, sponsors it through `FeeSponsorPort` and submits it.
5. The order status changes only when the finalized event is observed and reconciled (ADR 0001 section 7). Submitting a transaction changes no status.

### 4. The simulation becomes an adapter

The simulated escrow moves behind `SettlementPort` as an in-memory adapter, for tests and local development. The API has one order flow and no simulation branch. The pilot environment registers only real adapters, so a status cannot be set by calling the API.

### 5. Timers belong to the API, funds belong to the escrow

The API expires `created` orders after `lock_timeout` (nothing is on-chain yet). After a lock, it builds and submits the permissionless transactions (`expire`, and `dispute` after the confirmation timeout) and follows the resulting events.

### 6. Fee sponsor for the pilot

`packages/chain-stellar` implements `FeeSponsorPort` with a CAP-0015 fee-bump signed by a testnet account that only pays fees. A hosted relayer such as Pollar can replace it behind the same port.

### 7. Limits of the pilot

- Testnet only. No real funds: fiat payments are simulated, and users must be told so.
- The `operator` and `arbiter` roles follow `docs/escrow-spec.md` (#63). This ADR decides neither.
- Reward and insurance amounts go to configured testnet accounts until #40.
- Integrators poll `GET /v1/orders`; webhooks come later.
- KYC, licensing, audits and mainnet are out of scope.

## Delivery order

1. Specification and testnet redeploy: #63, #101.
2. Persistence (section 1).
3. Order accounts (section 2) and the Stellar settlement adapter with its watcher (#64).
4. Transaction endpoints and merchant signing (section 3).
5. Onboarding, timers and disputes.
6. Hosted environment and an end-to-end pilot run.

## Consequences

**Positive**

- Solana joins the pilot by implementing the same ports; the persistence, endpoints and order flow do not change.
- Tests run the same order flow as production against the in-memory adapters.

**Negative**

- The pilot needs a PostgreSQL instance and a hosted API.
- A transition takes two API calls and a signature.
- The fee account has to be funded and monitored.

## Alternatives considered

- **Keep state in memory for the pilot:** rejected; a restart would leave locked escrows with no order behind them.
- **The API signs for users:** rejected; it breaks ADR 0001 section 1a.
- **Build transactions in the web app:** rejected; it puts contract knowledge outside the adapter and leaves integrators to reimplement it.
