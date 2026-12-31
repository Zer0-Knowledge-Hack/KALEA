# ADR 0002: Stellar testnet pilot on the ADR 0001 ports

- **Status:** Accepted (2026-12-29, #185). Proposed in #119 for #109.
- **Date:** 2026-12-24
- **Scope:** `apps/api`, `apps/web`, `packages/settlement`, `packages/chain-stellar`
- **Extends and amends:** [ADR 0001](0001-multichain-settlement.md). It keeps who signs each transition and replaces how the fee is sponsored on Stellar (section 6).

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
- Order history, append-only: every transition and every request for one stores the actor, time, reason code, evidence hash and transaction hash, as [order-lifecycle.md](../order-lifecycle.md) requires. An integrator reads the history of its own orders only.
- Payment receipt files go to private storage behind a port. Only their hash goes on-chain, and the stored file must match it. Receipts hold personal data, so they are never public.
- Operations that must not interleave (reserving merchant capacity, reserving the integrator fee, applying an event) run in one unit of work.
- Accounts are stored as CAIP-10 and chains as CAIP-2, as in ADR 0001 section 3.

### 2. The integrator supplies the end user's account at order creation

- The order stores it as a CAIP-10 `AccountRef` on `Order.chain`, fixed like the amounts. On a buy it is the recipient; on a sell it is the depositor.
- The merchant side is the account linked to the merchant for that chain.
- `WalletAuthPort.isValidAccount` checks the format. `SettlementPort` gains one domain operation that reports whether an account can receive the order's USDC (a trustline on Stellar, a token account on Solana). The API runs this check at order creation and again right before building `lock`, because the receiving setup can be removed in between.
- Kalea still holds no end-user key.

### 3. Build, authorize, submit

1. The caller asks the API for one order action.
2. The API checks that the caller's role may take that action and builds it through `SettlementPort`, with the fee sponsor paying.
3. The owner authorizes it in their wallet (`WalletPort`): the merchant in the web dashboard, the end user in the integrator's app. What the wallet signs is adapter-encoded and covers the action and its arguments, not the chain state it was built against.
4. The caller returns the authorization. The API accepts it only if it covers exactly the invocation it built for that order and action, and nothing that spends from the sponsor's account.
5. The adapter rebuilds the transaction against current state, adds the sponsor's signature and submits it. The API enforces a short validity window on every authorization (60 seconds for the pilot, as in the x402 Stellar example) and rejects any authorization that expires later. If submission fails because the state moved, the adapter rebuilds and resubmits with the same authorization only while it is still valid; after that the owner signs again. While a `cancel` authorization can still land, the order tells the payer not to pay.
6. The order status changes only when the finalized event is observed and reconciled (ADR 0001 section 7). Submitting a transaction changes no status.

`resolve` needs two of the arbiter's three signatures on one authorization. The pilot collects them with operator commands ([operator-guide.md](../operator-guide.md)), not with the integrator API, and they submit it only when both are present. Each signer works on their own machine, so this authorization lasts one hour instead of 60 seconds. The longer window adds no risk of paying twice: the contract resolves a dispute once.

This refines the `WalletPort` and `FeeSponsorPort` signatures, which today exchange signed transactions, as ADR 0001 section 1 allows.

### 4. The simulation becomes an adapter

The simulated escrow moves behind `SettlementPort` as an in-memory adapter, for tests and local development. The API has one order flow and no simulation branch. The pilot environment registers only real adapters, so a status cannot be set by calling the API.

### 5. Timers belong to the API, funds belong to the escrow

The API expires `created` orders after `lock_timeout` (nothing is on-chain yet). After a lock, it builds and submits the permissionless transactions (`expire`, and `dispute` after the confirmation timeout) and follows the resulting events.

- A `lock` authorization expires before `lock_timeout`, and the API does not close a `created` order while a `lock` is in flight until its result is known.
- If the watcher still observes a `lock` for an already closed order (for example, submitted directly without the API), the API keeps the order closed, asks nobody to pay, and submits `expire` after the payment deadline so the depositor is refunded.
- Because `mark_paid` is rejected after the payment deadline and anyone can submit `expire`, the API stops showing payment details shortly before the payment deadline so the payer has a margin to mark the payment. Handling a payment that is not marked in time (#99) must be decided before real funds.

### 6. Fee sponsor for the pilot

On Stellar, the sponsor is the source account of the transaction, and the owner signs only the Soroban authorization entry. This replaces the CAP-0015 fee-bump that ADR 0001 names for `FeeSponsorPort`. A fee-bump keeps the owner's signed transaction, and that transaction fails on testnet when another `lock` lands first: the order id comes from a shared counter, so the ledger entry it declared is no longer the one it writes.

`packages/chain-stellar` implements the port with a testnet account that only pays fees. Its sequence number serializes submissions; more throughput needs additional channel accounts. A hosted relayer can replace it behind the same port if it supports this flow, which has not been verified for Pollar.

### 7. Limits of the pilot

- Testnet only. No real funds: fiat payments are simulated, and users must be told so.
- The `operator` and `arbiter` roles follow `docs/escrow-spec.md` (#63). This ADR decides neither.
- Reward and insurance amounts go to configured testnet accounts until #40.
- Only the fiat payer can cancel a locked order (`docs/escrow-spec.md`), so the pilot escrow must be a deployment without the `operator` role.
- Integrators poll `GET /v1/orders`; webhooks come later.
- The following need their own issue or ADR and are not decided here: cancellation requests between the parties, the reason code catalog, fault and case records, evidence retention and access, and extending a payment deadline (#99). A merchant guarantee in place of the locked reward would change [business-model.md](../business-model.md).
- KYC, licensing, audits and mainnet are out of scope.

## Delivery order

1. Specification and testnet redeploy: #63, #101.
2. Persistence (section 1).
3. Order accounts (section 2) and the Stellar settlement adapter with its watcher (#64).
4. Transaction endpoints and merchant signing (section 3). Verify early in #113 that Freighter can sign only the authorization entry, since the whole flow depends on it.
5. Onboarding, timers and disputes.
6. Hosted environment and an end-to-end pilot run.

## Consequences

**Positive**

- Solana joins the pilot by implementing the same ports; the persistence, endpoints and order flow do not change.
- Tests run the same order flow as production against the in-memory adapters.

**Negative**

- The pilot needs a PostgreSQL instance and a hosted API.
- A transition takes two API calls and a signature.
- The wallet must be able to sign an authorization on its own, not only a whole transaction.
- The fee account has to be funded and monitored.

## Alternatives considered

- **Keep state in memory for the pilot:** rejected; a restart would leave locked escrows with no order behind them.
- **The API signs for users:** rejected; it breaks ADR 0001 section 1a.
- **The owner signs the whole transaction and the sponsor adds a fee-bump:** rejected; a concurrent `lock` makes the signed transaction fail and the fee is still charged, and two transactions built together for one account collide on its sequence number.
- **Build transactions in the web app:** rejected; it puts contract knowledge outside the adapter and leaves integrators to reimplement it.
