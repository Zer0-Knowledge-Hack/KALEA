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

| Parameter | Applies in | On expiry |
| --- | --- | --- |
| `lock_timeout` | `created` | `expired`, nothing to refund (merchant capacity and integrator fee are released) |
| `payment_timeout` | `escrow_locked` | `expired`, USDC refunded to the depositor |
| `confirmation_timeout` | `fiat_sent` | `disputed` (the escrow is never released or refunded automatically after fiat is marked sent) |

`lock_timeout` is global, set with `LOCK_TIMEOUT_SECS` (default 5 minutes). `payment_timeout` defaults to 5 minutes and `confirmation_timeout` to 15 minutes, set with `PAYMENT_TIMEOUT_SECS` and `CONFIRMATION_TIMEOUT_SECS`. An order keeps the values it was created with (`paymentTimeoutSecs`, `confirmationTimeoutSecs`), and its escrow must be locked with the same ones. `paymentDeadline` holds the exact end of the payment window once the escrow is locked.

On Cloudflare Workers, the `scheduled` handler runs every minute: it reads the escrow events and then expires the `created` orders past `lock_timeout`. On the network that settles on-chain, such an order expires only after its escrow has been looked up and none holds its funds (a rejected escrow does not count); it is kept when the events or the network cannot be read. A pass looks up at most 5 orders and leaves the rest to the next ones. With a fee sponsor configured (`FEE_SPONSOR_SECRET`), the same pass submits `expire` for an `escrow_locked` order past its `paymentDeadline` and `dispute` for a `fiat_sent` order past its `confirmation_timeout`, with the sponsor as the caller. The order moves only when the event arrives. A pass submits at most 2; a submission that may have run is not repeated for 5 minutes.

TODO (open decision): values per country and rail, and production defaults.

## Buy (on-ramp: end user pays fiat, receives USDC)

| Transition | Who acts | Fund movement |
| --- | --- | --- |
| -> `created` | Integrator (on behalf of the end user) | None |
| `created` -> `escrow_locked` | Merchant | Merchant locks the fixed USDC amount (end-user amount + reward + insurance) |
| `escrow_locked` -> `fiat_sent` | End user marks paid | End user pays the merchant in local fiat, off-chain |
| `fiat_sent` -> `released` | Merchant confirms receipt | USDC to the end user or integrator destination; reward to the merchant vault; insurance contribution to the fund; Kalea fee debited from the integrator balance |
| `created` -> `cancelled` | Integrator or merchant | None |
| `escrow_locked` -> `cancelled` | End user (the fiat payer) confirms a cancellation request before fiat is sent | Locked USDC refunded to the merchant |
| `created` / `escrow_locked` -> `expired` | Timeout | Locked USDC refunded to the merchant |
| `fiat_sent` -> `disputed` | Either party, or `confirmation_timeout` | Escrow frozen |

## Sell (off-ramp: end user sends USDC, receives fiat)

| Transition | Who acts | Fund movement |
| --- | --- | --- |
| -> `created` | Integrator (on behalf of the end user) | None |
| `created` -> `escrow_locked` | End user | End user locks the fixed USDC amount |
| `escrow_locked` -> `fiat_sent` | Merchant marks paid | Merchant pays the end user in local fiat, off-chain |
| `fiat_sent` -> `released` | End user confirms receipt | USDC to the merchant; reward to the merchant vault; insurance contribution to the fund; Kalea fee debited from the integrator balance |
| `created` -> `cancelled` | Integrator or merchant | None |
| `escrow_locked` -> `cancelled` | Merchant (the fiat payer) confirms a cancellation request before fiat is sent | Locked USDC refunded to the end user |
| `created` / `escrow_locked` -> `expired` | Timeout | Locked USDC refunded to the end user |
| `fiat_sent` -> `disputed` | Either party, or `confirmation_timeout` | Escrow frozen |

### QR payment (sell variant)

A QR payment is a sell order where the merchant pays a third-party local QR code (for example a store or a bill) instead of the end user's own account. It uses the same statuses and fund movements as a sell. The only difference is the fiat destination: the merchant attaches the payment receipt when marking `fiat_sent`, and the end user confirms the payee was paid.

## Transactions of an order

Where the API settles on-chain, the owner of each action signs it:

1. `POST /v1/orders/{id}/transactions` with an `action` (`lock`, `mark_paid`, `release`, `cancel` or `dispute`) returns what to sign. `mark_paid` also takes `evidence`, the SHA-256 of the payment receipt. Only the party that the tables above name can request it.
2. The owner signs it in their wallet within one minute.
3. `POST /v1/orders/{id}/transactions/{transactionId}/submit` takes the signed payload. The API accepts it only if it is what it built, pays the network fee and submits it once.

Submitting changes no status: the order moves when the event of its escrow arrives. No request sets a status there, with one exception: an order that is still `created` can be cancelled, as long as no `lock` was just sent and the network shows no escrow that holds its USDC.

## Cancellation requests

- Before the lock, either party (the integrator or the merchant) can cancel a `created` order directly with `POST /v1/orders/{id}/cancel` or `POST /v1/orders/{id}/cancel-request`.
- Once the order is `escrow_locked`, either party can call `POST /v1/orders/{id}/cancel-request`. This only stores a pending `cancellationRequest` (`requestedBy`, `requestedAt`) on the order; it changes no status and moves no funds. Both parties see it in the order.
- Only the fiat payer can answer it with `POST /v1/orders/{id}/cancel-request/answer` and `{ "confirm": true | false }`. `false` closes the request and the order continues. On a buy the fiat payer is the integrator (for the end user); on a sell it is the merchant.
- With `confirm: true`, a simulation cancels the order directly. Where the API settles on-chain, the answer returns the recipient's `cancel` transaction to sign and submit; the order cancels when the escrow event arrives.
- Marking the payment as sent closes the request and the order continues. If the fiat payer does not answer, the request does not extend `paymentDeadline`: the order expires as usual. After `fiat_sent`, cancellation requests are rejected and the parties can dispute.

## Disputes

- A dispute resolves to `released` (fiat was paid) or `cancelled` (fiat was not paid; USDC refunded to the depositor).
- The resolution reason and evidence are recorded in the order's event log.
- Losses from a resolved dispute can be covered by the merchant's unvested rewards and then by the insurance fund.
- The arbiter resolves disputes ([escrow-spec.md](escrow-spec.md), section 2.2). The depositor can also concede by releasing.
- TODO (open decision): the evidence and response deadlines.

## Rules for every transition

- An order takes its price and amounts from an unexpired quote (valid for five minutes) and they never change afterwards. A quote creates at most one order.
- An order names two different accounts on its network, fixed at creation: the end user's, supplied by the integrator, and the one linked to the merchant. The end user's account must be able to receive USDC.
- Every transition records the actor, timestamp, evidence and, when on-chain, the transaction hash.
- Retries are idempotent: repeating a transition returns the same order state, and repeating an order request with the same quote returns the original order.
- An on-chain event moves an order only if the escrow read from the network has the order's parties, amounts, timeouts and reference, and has reached the status the event names. Otherwise the event is recorded and reported, and the order does not change.
- Only the escrow of the accepted lock can move the order afterwards. An escrow with the same reference and other terms cannot cancel or expire it.
- A closed order never reopens. If its lock lands late, the order keeps the escrow id so that the escrow can be expired and refunded.
- Open orders are also compared with their escrows by a check that is meant to run periodically, which recovers lost events. The recovered transitions are dated with the time of the check. Without its lock event, an escrow is accepted only after its payment window ends, because only the event proves the window. An escrow rejected once is never accepted later.
