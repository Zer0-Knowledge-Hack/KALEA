# Escrow specification

The canonical rules of the Kalea per-order USDC escrow on every settlement network ([ADR 0001](adr/0001-multichain-settlement.md), decision 6). Each contract implements this document. A difference between a contract and this document is a defect of the contract unless section 9 marks it network-specific.

Related: [order lifecycle](order-lifecycle.md), [business model](business-model.md). The shared test vectors are in [escrow-test-vectors.json](escrow-test-vectors.json).

## 1. Lifecycle

The `created` status exists only in the API. An escrow exists on-chain from the moment the funds are locked.

| From | To | Action | Who signs | Condition |
| --- | --- | --- | --- | --- |
| none | `escrow_locked` | `lock` | Depositor | New locks are not paused |
| `escrow_locked` | `fiat_sent` | `mark_paid` | Recipient | Before the payment deadline; carries a 32-byte receipt hash |
| `escrow_locked` | `cancelled` | `cancel` | Recipient | None |
| `escrow_locked` | `expired` | `expire` | Anyone | At or after the payment deadline |
| `fiat_sent` | `released` | `release` | Depositor | None |
| `fiat_sent` | `disputed` | `dispute` | Depositor or recipient; anyone at or after the confirmation deadline | None |
| `disputed` | `released` | `release` | Depositor (concedes) | None |
| `disputed` | `released` | `resolve` (fiat paid) | Arbiter | None |
| `disputed` | `cancelled` | `resolve` (fiat not paid) | Arbiter | None |

- `released`, `cancelled` and `expired` are terminal. An order settles exactly once.
- After `fiat_sent` the escrow is never refunded automatically: it is released or disputed.
- Any other transition is rejected and changes nothing.

## 2. Actors

| Role | Meaning |
| --- | --- |
| **Depositor** | Provides the USDC and receives the fiat: the merchant on a buy, the end user on a sell |
| **Recipient** | Pays the fiat and receives the USDC: the end user on a buy, the merchant on a sell |
| **Merchant** | The liquidity provider, always one of the two above; earns the reward |
| **Arbiter** | Resolves disputes and does nothing else |
| **Admin** | Changes the configuration and the code; never moves order funds |

Authorization rules:

- The depositor and the recipient are different accounts.
- The arbiter is neither the depositor nor the recipient.
- Kalea holds no key that signs for a depositor or a recipient.
- Paying network fees authorizes no transition.

### 2.1 No operator role

There is no `operator`. Only the fiat payer can cancel a locked order, because only the fiat payer knows whether the payment has left. Other orders leave through `expire`.

Consequences:

- An integrator has no on-chain cancel after `lock`, unless it controls the recipient account.
- An integrator can cancel while the order is `created`, because nothing is on-chain.
- A cancellation request from the other party, confirmed by the recipient, needs no contract change. It belongs to the API.

### 2.2 Arbiter and admin custody

- The arbiter is a Kalea-operated multisig of at least 2 of 3 keys.
- The admin is a multisig. The arbiter shares no member with the admin or with the upgrade authority.
- A change of arbiter applies at once, and only to orders locked after it. No time lock is needed, because each order keeps the arbiter it was locked with.
- A code upgrade waits for open orders, not for deferred release payouts, which outlive their closed order. New code could therefore move USDC held for a deferred payout. This is accepted so a vault or fund that can never receive USDC cannot block upgrades indefinitely; upgrades must preserve the deferred storage key and retry entry point, and the admin multisig is trusted not to redirect deferred funds.

## 3. Amounts

`locked total = recipient amount + reward + insurance`

All three are fixed at `lock`, as integers in the base units of the network's USDC.

| Rule | Value |
| --- | --- |
| Minimum recipient amount | 1 USDC |
| Maximum reward | 3% of the recipient amount |
| Maximum insurance | 0.5% of the recipient amount |
| Reward and insurance | May be zero, never negative |

The business model sets the values in use (1.5% reward, about 0.1% insurance). The caps only bound a faulty quote. Kalea's fee is never taken from the escrow.

Each external reference is used once per depositor.

## 4. Timeouts

| Timeout | Starts at | Bounds | Effect |
| --- | --- | --- | --- |
| Payment | `lock` | 60 seconds to 7 days | `mark_paid` closes and `expire` opens |
| Confirmation | `mark_paid` | 60 seconds to 7 days | `dispute` opens to anyone |

A deadline is the start time plus the timeout. At the deadline itself the payment window is closed. No timeout moves an order by itself: someone sends the transaction.

Applications show the payment deadline to the fiat payer and leave a margin before it when they ask for a payment. A contract-level grace period is tracked in [#99](https://github.com/Zer0-Knowledge-Hack/KALEA/issues/99).

## 5. Release split and refunds

| Exit | Recipient | Reward vault | Insurance fund | Depositor |
| --- | --- | --- | --- | --- |
| `released` | recipient amount | reward | insurance | 0 |
| `cancelled` or `expired` | 0 | 0 | 0 | locked total |

- A release pays the recipient in the transaction; if the recipient cannot receive USDC, the release reverts.
- The reward and insurance parts are attempted in the same transaction. If either cannot receive USDC, the release still pays the recipient and keeps the unpaid amount in the escrow, recorded as owed to the address fixed at `lock`. Anyone can retry that payment to the same address; no caller or admin can redirect it through the contract functions. An upgrade can change that code (section 2.2). Deferred payments and retries emit events.
- A refund never depends on the recipient, the reward vault or the insurance fund being able to receive USDC.

## 6. Configuration

- The reward vault, the insurance fund and the arbiter are fixed in each order at `lock`. A configuration change, including `set_vaults`, applies only to orders locked after it.
- The reward vault and the insurance fund are different accounts.
- The depositor's signature covers these three values, and the lock fails if they differ from the configuration.
- Pausing blocks only new locks. Every exit keeps working.
- The admin is transferred in two steps: proposed, then accepted by the new admin.

## 7. Rewards and insurance

These rules hold on every network. Only the mechanism may differ.

- Rewards are locked for 7 days after the release that credits them.
- A dispute loss can be covered by the merchant's unvested rewards, then by the insurance fund.
- A slash or an insurance payout goes only to the party that bore the loss, or, for a slash, to the insurance fund that pays that party. Each one names a case reference that is used once.

Neither network meets these rules today (section 9, D4 and D5).

## 8. Events

Every transition and configuration change emits an event. Events carry enough for a watcher to rebuild the order: the order identity, the parties, the three amounts, the arbiter, reward vault and insurance fund at `lock`, the receipt hash at `mark_paid`, and the arbiter's decision at `resolve`. A deferred release payout emits its own event with the order, payout kind, pinned recipient and amount, and a successful retry emits another.

## 9. Differences between the contracts

`Change` means a contract must change to meet this document. `Network` means the difference is accepted.

| ID | Subject | Stellar (Soroban) | Solana (Anchor) | Outcome |
| --- | --- | --- | --- | --- |
| D1 | Cancel authority | Recipient | Recipient | None (resolved in [#139](https://github.com/Zer0-Knowledge-Hack/KALEA/issues/139); `no_operator` enabled) |
| D2 | Arbiter, vault and fund of an open order | Fixed at lock | Vault and fund fixed at lock; arbiter read at settlement | **Change Solana** (arbiter) |
| D3 | Arbiter as a party | Rejected | Allowed | **Change Solana** |
| D4 | 7-day reward lock and slashing | Plain account; [#42](https://github.com/Zer0-Knowledge-Hack/KALEA/pull/42) adds a vault contract | Plain token account | **Change both** (Solana: [#137](https://github.com/Zer0-Knowledge-Hack/KALEA/issues/137)) |
| D5 | Insurance fund payouts | Plain account; #42 adds a fund contract, to be aligned with section 7 | Plain token account | **Change both** (Solana: [#137](https://github.com/Zer0-Knowledge-Hack/KALEA/issues/137)) |
| D6 | Events | Full amounts and a `Resolved` event | `OrderLocked` carries only the total; no resolution event | **Change Solana** |
| D7 | Upgrades | Time-locked, only with no open order | Immediate | **Change Solana** before any non-devnet deployment: multisig, then time-locked or immutable |
| D8 | New locks while an upgrade is pending | Refused | No pending upgrades | Network |
| D9 | Outside deposits to the escrow | Ignored, stay in the contract | Refund: to the depositor. Release: to the insurance fund | Network |
| D10 | Fund isolation | One contract balance | One vault per order | Network |
| D11 | Initialization | Constructor | `initialize` by the upgrade authority | Network |
| D12 | Order identity and reference reuse | Sequential id; `DuplicateRef` | Address derived from depositor and reference; account already in use | Network |
| D13 | Reward vault equal to insurance fund | Rejected | Rejected | None |
| D14 | Resolution entry points | `resolve(fiat_was_paid)` | `resolve_release`, `resolve_refund` | Network |
| D15 | Configuration entry points | One setter per value | `set_roles`, `set_vaults` | Network |
| D16 | `expire` signature | None needed | Any signer | Network |
| D17 | Rent and storage | Storage lifetime is extended on use | Depositor pays rent; vault rent returns at settlement | Network |
| D18 | USDC decimals | 7 | 6 | Network |
| D19 | Token program | One token contract, set at initialization | Token interface, so Token-2022 mints are accepted; only classic SPL Token is tested | Network |
| D20 | Vault and fund at configuration | Any address | Token accounts of the USDC mint | Network |
| D21 | Vault or fund cannot receive USDC on release | Recipient paid; unpaid part deferred to the pinned address and retryable by anyone | Same. The accounts are checked before paying, because a failed transfer cannot be caught | None (resolved in [#191](https://github.com/Zer0-Knowledge-Hack/KALEA/issues/191)) |

Before any non-devnet deployment, the admin, arbiter and upgrade roles are held by separate keys.

## 10. Test vectors

[escrow-test-vectors.json](escrow-test-vectors.json) holds scenarios and expected outcomes that run against both contracts:

- Stellar: `cargo test` in `contracts/stellar`.
- Solana: `cargo build-sbf` in `contracts/solana/escrow`, then `cargo test` in `tests-litesvm`.

Add `-- --nocapture` to see how many vectors ran and which were skipped.

Amounts are decimal USDC strings; each runner converts them to base units. A vector that `requires` a rule a contract does not implement yet is skipped on that network:

| Requirement | Differences |
| --- | --- |
| `no_operator` | D1 |
| `pinned_config` | D2 |
| `arbiter_not_party` | D3 |

A change that closes a difference adds the requirement to that network's runner.
