/**
 * The append-only history of the orders (docs/order-lifecycle.md). It holds statuses, actor kinds, codes and hashes
 * only: no personal data.
 */
import type { Order, OrderStatus } from '@kalea/shared';
import type { ResolutionReason } from '../resolution.js';
import type { OrderEvidence } from './port.js';

/** `chain` is an escrow event and `system` is the API acting on its own. */
export type HistoryActor = 'integrator' | 'merchant' | 'chain' | 'system';

export type HistoryReason =
  | 'order_created'
  | 'requested'
  | 'escrow_event'
  | 'lock_timeout'
  | 'reconciliation'
  // The order stays disputed.
  | 'evidence_added'
  // Why a request was rejected.
  | 'invalid_transition'
  | 'forbidden_actor'
  | 'settled_on_chain'
  | 'lock_in_flight'
  // Why an escrow event did not move an order, or why an escrow was rejected.
  | 'terms_mismatch'
  | 'other_escrow'
  | 'chain_disagrees'
  | 'order_closed';

export interface HistoryEntry {
  orderId: string;
  outcome: 'applied' | 'rejected';
  /** Null when the order was created. */
  from: OrderStatus | null;
  /** The status reached or, when rejected, the one asked for. */
  to: OrderStatus;
  actor: HistoryActor;
  reason: HistoryReason;
  /** ISO 8601. */
  at: string;
  txHash: string | null;
  evidenceHash: string | null;
  /** Why the arbiter closed a dispute. Only in the entry of that change. */
  resolutionReason?: ResolutionReason;
}

/** Why an order changes status: what the order itself does not say. */
export interface OrderChange {
  actor: HistoryActor;
  reason: HistoryReason;
  txHash?: string;
  evidenceHash?: string;
  resolutionReason?: ResolutionReason | undefined;
}

/**
 * The entry of saving `order` over one in `previous` status, or undefined when the status stays. Throws when it
 * changes without a `change`, so that no adapter can store one without the other.
 */
export function transitionEntry(
  previous: OrderStatus | undefined,
  order: Order,
  change: OrderChange | undefined,
): HistoryEntry | undefined {
  if (previous === order.status) return undefined;
  if (!change) throw new Error(`Order ${order.id} cannot change status without a history entry`);
  return {
    orderId: order.id,
    outcome: 'applied',
    from: previous ?? null,
    to: order.status,
    actor: change.actor,
    reason: change.reason,
    at: order.updatedAt,
    txHash: change.txHash ?? null,
    evidenceHash: change.evidenceHash ?? null,
    ...(change.resolutionReason && { resolutionReason: change.resolutionReason }),
  };
}

/** The entry of adding evidence, which leaves the order as it was. */
export const evidenceEntry = ({ orderId, actor, at, hash }: OrderEvidence): HistoryEntry => ({
  orderId,
  outcome: 'applied',
  from: 'disputed',
  to: 'disputed',
  actor,
  reason: 'evidence_added',
  at,
  txHash: null,
  evidenceHash: hash,
});
