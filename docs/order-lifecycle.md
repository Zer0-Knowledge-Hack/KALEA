# Order lifecycle

This is the single canonical order lifecycle for docs, shared types, API and web. It is escrow-first: USDC is locked in the order escrow before any fiat is sent. The on-chain rules (who signs each transition, amounts, timeouts and refunds) are in [escrow-spec.md](escrow-spec.md).

## Canonical statuses

```ts
type OrderStatus =
  | "created"
  | "escrow_locked"
  | "fiat_sent"
  | "released"
  | "cancelled"
  | "expired"
  | "disputed";
```

| Status | Meaning | Terminal |
| --- | --- | --- |
| `created` | Order created from a quote and matched with a merchant. No funds locked yet | No |
| `escrow_locked` | The USDC provider has locked the fixed amount in the escrow | No |
| `fiat_sent` | The fiat provider has marked the local payment as sent | No |
| `released` | Escrow released USDC to the recipient, reward vault and insurance fund | Yes |
| `cancelled` | Order cancelled; any locked USDC refunded to its depositor | Yes |
| `expired` | A timeout passed; any locked USDC refunded to its depositor | Yes |
| `disputed` | Escrow frozen until a dispute is resolved | No |

```mermaid
stateDiagram-v2
  [*] --> created
  created --> escrow_locked
  created --> cancelled
  created --> expired
  escrow_locked --> fiat_sent
  escrow_locked --> cancelled
  escrow_locked --> expired
  fiat_sent --> released
  fiat_sent --> disputed
  disputed --> released
  disputed --> cancelled
  released --> [*]
  cancelled --> [*]
  expired --> [*]
```

## Timeouts (configurable parameters)

| Parameter | Env var | Testnet default | Applies in | On expiry |
| --- | --- | --- | --- | --- |
| `lock_timeout` | `LOCK_TIMEOUT_SECONDS` | `300` (5 min) | `created` | `expired`, nothing to refund (reserved merchant capacity and integrator fee are released) |
| `payment_timeout` | `PAYMENT_TIMEOUT_SECONDS` | `300` (5 min) | `escrow_locked` | `expired`, USDC refunded to the depositor |
| `confirmation_timeout` | `CONFIRMATION_TIMEOUT_SECONDS` | `900` (15 min) | `fiat_sent` | `disputed` (the escrow is never released or refunded automatically after fiat is marked sent) |

All three env vars accept positive integers (in seconds) and are configured globally in the API. Per-country/rail overrides are deferred; production defaults remain open. On Cloudflare Workers, the `scheduled` handler runs every minute (`* * * * *`) with a PostgreSQL advisory lock so concurrent instances do not duplicate work.

## Buy (on-ramp: end user pays fiat, receives USDC)

| Transition | Who acts | Fund movement |
| --- | --- | --- |
| -> `created` | Integrator (on behalf of the end user) | None |
| `created` -> `escrow_locked` | Merchant | Merchant locks the fixed USDC amount (end-user amount + reward + insurance) |
| `escrow_locked` -> `fiat_sent` | End user marks paid | End user pays the merchant in local fiat, off-chain |
| `fiat_sent` -> `released` | Merchant confirms receipt | USDC to the end user or integrator destination; reward to the merchant vault; insurance contribution to the fund; Kalea fee debited from the integrator balance |
| `created` -> `cancelled` | End user or integrator | None |
| `escrow_locked` -> `cancelled` | End user (the fiat payer), before fiat is sent | Locked USDC refunded to the merchant |
| `created` / `escrow_locked` -> `expired` | Timeout | Locked USDC refunded to the merchant |
| `fiat_sent` -> `disputed` | Either party, or `confirmation_timeout` | Escrow frozen |

## Sell (off-ramp: end user sends USDC, receives fiat)

| Transition | Who acts | Fund movement |
| --- | --- | --- |
| -> `created` | Integrator (on behalf of the end user) | None |
| `created` -> `escrow_locked` | End user | End user locks the fixed USDC amount |
| `escrow_locked` -> `fiat_sent` | Merchant marks paid | Merchant pays the end user in local fiat, off-chain |
| `fiat_sent` -> `released` | End user confirms receipt | USDC to the merchant; reward to the merchant vault; insurance contribution to the fund; Kalea fee debited from the integrator balance |
| `created` -> `cancelled` | Merchant or integrator | None |
| `escrow_locked` -> `cancelled` | Merchant (the fiat payer), before fiat is sent | Locked USDC refunded to the end user |
| `created` / `escrow_locked` -> `expired` | Timeout | Locked USDC refunded to the end user |
| `fiat_sent` -> `disputed` | Either party, or `confirmation_timeout` | Escrow frozen |

### QR payment (sell variant)

A QR payment is a sell order where the merchant pays a third-party local QR code (for example a store or a bill) instead of the end user's own account. It uses the same statuses and fund movements as a sell. The only difference is the fiat destination: the merchant attaches the payment receipt when marking `fiat_sent`, and the end user confirms the payee was paid.

## Disputes

- A dispute resolves to `released` (fiat was paid) or `cancelled` (fiat was not paid; USDC refunded to the depositor).
- The resolution reason and evidence are recorded in the order's event log.
- Losses from a resolved dispute can be covered by the merchant's unvested rewards and then by the insurance fund.
- The arbiter resolves disputes ([escrow-spec.md](escrow-spec.md), section 2.2). The depositor can also concede by releasing.
- TODO (open decision): the evidence and response deadlines.

## Rules for every transition

- An order takes its price and amounts from an unexpired quote (valid for five minutes) and they never change afterwards. A quote creates at most one order.
- Every transition records the actor, timestamp, evidence and, when on-chain, the transaction hash.
- Retries are idempotent: repeating a transition returns the same order state, and repeating an order request with the same quote returns the original order.
