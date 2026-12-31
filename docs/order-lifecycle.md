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

## Transactions of an order

Where the API settles on-chain, the owner of each action signs it:

1. `POST /v1/orders/{id}/transactions` with an `action` (`lock`, `mark_paid`, `release`, `cancel` or `dispute`) returns what to sign. `mark_paid` also takes `evidence`, the SHA-256 of the payment receipt. Only the party that the tables above name can request it.
2. The owner signs it in their wallet within one minute.
3. `POST /v1/orders/{id}/transactions/{transactionId}/submit` takes the signed payload. The API accepts it only if it is what it built, pays the network fee and submits it once.

`confirmed: false` in the answer means that the result is not known yet, and submitting the same transaction again returns the same answer. If the order has not moved two minutes later, its owner can request and sign a new one. The contract refuses an action that already ran, so it never happens twice.

Submitting changes no status: the order moves when the event of its escrow arrives. No request sets a status there, with one exception: an order that is still `created` can be cancelled, as long as no `lock` was just sent and the network shows no escrow that holds its USDC.

An order that was locked in the simulation (its escrow id starts with `sim_escrow_`) before the network settled on-chain stays in the simulation until it ends: requests still move it, and it has no transactions. `GET /v1/merchants/me/orders` marks each order with `settlesOnChain`.

## Disputes

- A dispute resolves to `released` (fiat was paid) or `cancelled` (fiat was not paid; USDC refunded to the depositor).
- The resolution reason and evidence are recorded in the order's event log.
- While the order is `disputed`, either party adds files with `POST /v1/orders/{id}/evidence`: JPEG, PNG or PDF, up to 2,000,000 bytes each and five per party. Each party sees only its own, also in the history.
- A file and its record are stored together, in PostgreSQL. The record (party, category, type, size, SHA-256 and time) is never changed or deleted. The file is in a table apart: it cannot be changed, but it can be deleted later while its hash stays.
- TODO (open decision): how long the files are kept. Until it is decided, only test files are allowed, because a real receipt has personal data.
- Losses from a resolved dispute can be covered by the merchant's unvested rewards and then by the insurance fund.
- The arbiter resolves disputes ([escrow-spec.md](escrow-spec.md), section 2.2). The depositor can also concede by releasing.
- TODO (open decision): the evidence and response deadlines.

## History

The history of an order is append-only: the database refuses to change or delete its entries. Each entry has:

| Field | Meaning |
| --- | --- |
| `outcome` | `applied`, or `rejected` when the order did not change |
| `from`, `to` | Statuses. `from` is null for the creation; on a rejection `to` is the one asked for |
| `actor` | `integrator`, `merchant`, `chain` (an escrow event) or `system` |
| `reason` | `order_created`, `requested`, `escrow_event`, `lock_timeout` or `reconciliation` when applied, and `evidence_added` for a file added to a dispute, which leaves the order `disputed`. For a rejected request: `invalid_transition`, `forbidden_actor`, `settled_on_chain` or `lock_in_flight`. For an escrow event that moved nothing: `terms_mismatch`, `other_escrow`, `chain_disagrees`, `order_closed` or `invalid_transition`. For an escrow that reconciliation rejected (actor `system`, `to` is `escrow_locked`): `terms_mismatch` |
| `at` | Time of the change; the network's time for an escrow event |
| `txHash`, `evidenceHash` | Present where they exist, otherwise null |

- An order and the entry of its change are stored together.
- It holds no personal data.
- An integrator reads the history of its own orders with `GET /v1/orders/{id}/history`, oldest first, in pages of `limit` entries (1 to 100, default 50). While `nextCursor` is not null, sending it back as `cursor` reads the next page.
- Events that name no stored order are reported and not stored: the escrow is public, so anyone could grow the history.
- A rejected escrow has one entry. A payment window that only looks wrong to reconciliation rejects nothing and adds none.
- Orders created before the history existed have no earlier entries.

## Webhooks

An integrator with an endpoint, set by an [operator](operator-guide.md#set-the-webhooks-of-an-integrator), receives:

| Type | When |
| --- | --- |
| `order.status_changed` | Every change of status. Creating the order is not one: the integrator gets it in the response |
| `order.payment_reminder` | Once, 90 seconds before `paymentDeadline`, while the order is `escrow_locked`. Not sent when a `mark_paid` transaction is already confirmed |

- A change and its webhook are stored in one unit of work (`recordStatusChange` in `apps/api/src/webhooks.ts`), and another process sends it. A failed delivery never delays or changes an order.
- A failed delivery is retried after 30 seconds, 2 and 10 minutes, and 1, 6 and 24 hours. Reminders go before the other deliveries, and one that did not arrive by the deadline is logged and deleted.
- The address must be public and use `https`. It is checked again on every delivery, and redirects are not followed.
- The body has the order id, its statuses, side and payment deadline, and `actionRequiredBy` (`end_user`, `merchant` or null). It holds no personal data.
- The signature follows [Standard Webhooks](https://www.standardwebhooks.com). The [API documentation](https://getkalea.pages.dev/docs/#api-webhooks) has an example that verifies it.

## Rules for every transition

- An order takes its price and amounts from an unexpired quote (valid for five minutes) and they never change afterwards. A quote creates at most one order.
- An order names two different accounts on its network, fixed at creation: the end user's, supplied by the integrator, and the one linked to the merchant. The end user's account must be able to receive USDC.
- Every transition records the actor, timestamp, evidence and, when on-chain, the transaction hash (see [History](#history)).
- Retries are idempotent: repeating a transition returns the same order state, and repeating an order request with the same quote returns the original order.
- An on-chain event moves an order only if the escrow read from the network has the order's parties, amounts, timeouts and reference, and has reached the status the event names. Otherwise the event is recorded and reported, and the order does not change.
- Only the escrow of the accepted lock can move the order afterwards. An escrow with the same reference and other terms cannot cancel or expire it.
- A closed order never reopens. If its lock lands late, the order keeps the escrow id so that the escrow can be expired and refunded.
- Open orders are also compared with their escrows by a check that is meant to run periodically, which recovers lost events. The recovered transitions are dated with the time of the check. Without its lock event, an escrow is accepted only after its payment window ends, because only the event proves the window. An escrow rejected once is never accepted later.
