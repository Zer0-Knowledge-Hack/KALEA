# Soroban contracts: escrow, reward vault and insurance fund

> **Status:** `escrow/`, `reward-vault/` and `insurance-fund/` implement the rules below. The pilot testnet deployment ([deployments/testnet.md](deployments/testnet.md)) still runs the previous escrow with plain accounts as vault and fund; a separate rehearsal deployment with this code is also recorded there, with the post-vesting withdrawal pending; see [Remaining gaps](#4-remaining-gaps).

---

## 1. Role and Design Principles

The contract serves as a minimal, non-custodial per-order USDC escrow. Following Kalea's architectural boundaries:
- **Lightweight on-chain state:** The contract does NOT handle merchant matching, reputation scoring, fiat verification, or integrator fees. Those responsibilities remain strictly off-chain in the API and domain layers.
- **USDC settlement only:** Local fiat never touches Stellar or the contract; it flows strictly peer-to-peer over local payment rails between the end user and the merchant.

---

## 2. Order Escrow (`kalea-escrow` v1)

Per-order USDC escrow following [docs/order-lifecycle.md](../../docs/order-lifecycle.md).

- **Single token:** Fixed to Stellar USDC (SAC / SEP-41).
- **Fixed amounts:** Set when locked (`recipient_amount + reward + insurance`).
- **Configurable timeouts:**
  - `payment_timeout`: If fiat is not marked sent, funds can be expired and refunded to the depositor.
  - `confirmation_timeout`: If fiat was marked sent but not confirmed, freezes to `Disputed`.
- **Atomic split on release:**
  1. `recipient`: Net USDC payout (end user on buy, merchant on sell).
  2. `merchant_reward_vault`: 1.5% merchant reward (locked in 7-day cycles for fraud buffer and retention).
  3. `insurance_fund`: ~0.1% dispute coverage fund.
- **Disputes:** Freezes the escrow; resolved by an authorized arbiter.
- **Symmetrical Buy/Sell:** The same contract handles Buy (on-ramp), Sell (off-ramp) and QR payments with inverted roles.

### Function reference

| Function | Signer | Effect |
|---|---|---|
| `lock` | depositor | Locks recipient amount + reward + insurance, all fixed at creation. Merchant must be the depositor (buy) or the recipient (sell). |
| `mark_paid` | recipient | `escrow_locked -> fiat_sent` before `payment_timeout`, stores a 32-byte evidence hash. |
| `release` | depositor | `fiat_sent` or `disputed -> released`: recipient amount to the recipient, reward transferred to the reward vault and credited to the merchant, insurance to the insurance fund. |
| `cancel` | recipient | `escrow_locked -> cancelled`, full refund. Not allowed after fiat is sent. |
| `expire` | anyone | `escrow_locked` after `payment_timeout -> expired`, full refund. Never refunds after fiat is sent. |
| `dispute` | either party; anyone after `confirmation_timeout` | `fiat_sent -> disputed`. |
| `resolve` | arbiter | `disputed -> released` or `cancelled`. |

There is no operator role: only the fiat payer can cancel a locked order. Who holds the `arbiter` and `admin` roles is in [docs/escrow-spec.md](../../docs/escrow-spec.md#2-actors).

### Security & Trust assumptions

- **Security:** `require_auth` per role, terminal states, state saved before transfers, reward capped at 3% and insurance at 0.5% of the recipient amount, minimum order of 1 USDC, timeouts between 60 s and 7 days, pause blocks only new locks, single token set in the constructor, external reference unique per depositor (nobody can squat another party's reference), checked arithmetic, two-step admin transfer, events for every role and config change, a reward vault and an insurance fund that are never the same account (`SameVaults`). The Kalea fee is not in the escrow: it is debited from the integrator's prefunded balance.
- **Vault checks:** `set_reward_vault` accepts only a vault registered to this escrow that holds the same token, and `lock` with a reward fails with `InvalidVault` if the vault does not accept this escrow. A release therefore never depends on a misconfigured vault.
- **Time-locked upgrades:** `propose_upgrade` (admin) announces a wasm hash, `upgrade` applies it only after 3 days and only when no order is open, and `cancel_upgrade` withdraws it; a new proposal replaces a pending one and restarts the delay. While a proposal is pending, `lock` is refused, so the new code never lands on an order that is still locked. A proposal not applied within 15 days of becoming ready (both 7-day timeouts plus a day for the arbiter) goes stale and stops blocking locks, so the longest order still settles inside the window. Operationally, an upgrade means at least 3 days without new orders, and any open order holds it back: an unreleased `fiat_sent` order until someone disputes it and the arbiter decides, an order whose party cannot receive USDC or whose arbiter key is lost for as long as it stays open. A change that cannot wait ships as a new deployment; a stale proposal must be proposed again.
- **Per-order settings:** the depositor names the current arbiter, reward vault and insurance fund in `lock`, which fails with `ConfigChanged` if they differ from the config. They are stored in the order, so its signature covers them and later config changes only affect new orders: the admin cannot redirect the reward or insurance of a locked order, nor pick who decides its dispute. The arbiter cannot be the depositor or the recipient of an order.
- **Trust assumptions:**
  - The arbiter decides disputed orders.
  - The admin, meant to be a multisig, can change the code after the upgrade delay, once no order is open.
  - Per-order settings cannot be repointed. If the reward vault or insurance fund of a locked order cannot receive USDC, its `release` fails and the arbiter can only refund the depositor. If the order's arbiter key is lost, its dispute stays open unless the depositor releases, and it holds every upgrade back while it is open.
  - If the recipient cannot receive USDC (no trustline, or frozen by the issuer), `release` fails. The order can then be disputed and the arbiter refunds the depositor. The API must check the recipient's trustline before `lock`.

### Verification

Tests: 66 for the escrow, 23 for the reward vault and 11 for the insurance fund, including buy and sell flows, every deadline edge, calls with no signatures and with the wrong signer, a frozen recipient, reference squatting, the upgrade time lock, its stale window, its wait for open orders and every exit that closes one, locks refused during a pending upgrade, per-order arbiter and payout addresses named in the lock, the instance TTL kept alive by exits and upgrade proposals, event fields and order, and a fund-conservation invariant over mixed orders. Mutation check: removing each of the 25 original security controls made the suite fail, and reverting each hardening fix fails at least one test. The same check over the vault, the fund and the vault guards of the escrow leaves one survivor, a redundant check whose removal returns the same error.

The review followed the security checklist of the official Stellar skill ([stellar/stellar-dev-skill](https://github.com/stellar/stellar-dev-skill)). CI builds the wasm with `source_repo` metadata (SEP-55).

```bash
cargo test
stellar contract build
```

---

## 2.1 Merchant reward vault (`kalea-reward-vault` v1)

Per-merchant reward ledger with 7-day vesting, rounded up to the next UTC day. On release the escrow transfers the reward to the vault and calls `credit(merchant, reward)` in the same transaction; `credit` rejects any amount the vault's token balance does not back.

| Function | Signer | Effect |
|---|---|---|
| `credit` | registered escrow | Adds a backed reward to the merchant's vesting-day bucket. |
| `withdraw` | merchant | Pays every vested reward. |
| `slash(merchant, amount, to, case_ref)` | arbiter | Applies a resolved dispute loss to unvested rewards only, oldest first; `to` must be the configured insurance fund and `case_ref` is used once. |
| `vested` / `unvested` / `total` / `total_owed` | anyone | Read a merchant ledger and the total liability. |
| `set_escrow` | admin | Registers the escrow, once. |
| `propose_arbiter` / `apply_arbiter` / `cancel_arbiter` | admin / anyone after 3 days / admin | Rotates the arbiter. |
| `propose_admin` / `accept_admin` | admin / proposed admin | Two-step admin transfer. |

The escrow of a vault cannot be changed, because every order keeps the vault named at lock. An escrow upgrade keeps its address; a new escrow deployment needs a new vault. Vested rewards are merged into one bucket on each credit, so a ledger never holds more than 9.

## 2.2 Insurance fund (`kalea-insurance-fund` v1)

Receives the insurance contribution of each release through ordinary token transfers, so its token balance is the fund balance.

| Function | Signer | Effect |
|---|---|---|
| `payout(to, amount, case_ref)` | admin | Pays a resolved dispute loss up to the balance; `case_ref` is used once. |
| `balance` | anyone | Token balance of the fund. |
| `propose_admin` / `accept_admin` | admin / proposed admin | Two-step admin transfer. |

Used case references are persistent entries, one per case. An archived entry is restored before it is read, so a case cannot be used again. The vault and the fund have no upgrade entry point.

## 2.3 Deployment order

1. Deploy the insurance fund with the admin and the USDC contract.
2. Deploy the reward vault with the admin, the arbiter, the USDC contract and the fund.
3. Deploy the escrow with the vault and the fund, or upgrade the existing one.
4. Call `set_escrow` on the vault.
5. On an existing escrow, call `set_reward_vault` and `set_insurance_fund`. Locks with a reward fail until the vault is registered.

---

## 3. Gasless UX: Fee Sponsorship

Interactions with `kalea-escrow` (`lock`, `mark_paid`, `release`, `cancel`, `expire`) are designed to be zero-gas for end users and merchants:
- Users sign only the Soroban authorization entry with their ed25519 key (Freighter or mobile wallet).
- A sponsor account is the transaction source and pays network fees ([ADR 0002](../../docs/adr/0002-stellar-testnet-pilot.md)).
- **Current status:** `packages/chain-stellar` implements it for every order action, up to a maximum fee per transaction. `pnpm demo:stellar` uses it on testnet for `lock`, `mark_paid` and `release`. The API does not use it yet.

The detailed lifecycle these contracts enforce is documented in [docs/order-lifecycle.md](../../docs/order-lifecycle.md).

---

## 4. Remaining gaps

1. The reward vault and insurance fund are not in the pilot testnet deployment yet: the orders there still pay plain accounts. A separate rehearsal deployment is recorded in [deployments/testnet.md](deployments/testnet.md); its withdrawal after vesting is pending until 2027-01-06.
2. The testnet arbiter and admin are single test accounts, not the multisigs that [docs/escrow-spec.md](../../docs/escrow-spec.md#22-arbiter-and-admin-custody) requires.
3. The contract builds with `soroban-sdk` 30 and needs `stellar-cli` 30 or later and a network running protocol 30 or later.
4. Static analyzers (Scout, OpenZeppelin detectors), GitHub build attestation and an external audit are not done yet.
5. The vault keeps its own arbiter, so rotate it together with the escrow arbiter.
6. The vault's insurance fund is fixed at deployment, so after `set_insurance_fund` on the escrow, slashed rewards still go to the old fund.
