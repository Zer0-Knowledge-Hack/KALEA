/**
 * Applies the escrow events of a network to the orders (ADR 0001 decision 7). An event only announces a change: the
 * order moves when the escrow read from the chain is the one the order must have and agrees with the event.
 */
import type {
  CursorStore,
  DeferredPayment,
  EscrowState,
  LockEscrowInput,
  SettlementEvent,
  SettlementPort,
} from '@kalea/settlement';
import {
  ORDER_TRANSITIONS,
  canTransition,
  isTerminalStatus,
  type BaseAmount,
  type ChainId,
  type Order,
  type OrderStatus,
} from '@kalea/shared';
import { creditDeferredPayment, recordDeferredPayments } from './deferred-payouts.js';
import { escrowTermsOf } from './escrow-terms.js';
import { applyTransition } from './lifecycle.js';
import type { OrderChange } from './persistence/history.js';
import type { EventKey, Persistence, Repositories } from './persistence/port.js';

/** An event that moved no order. None of them is fixed by a retry. */
export type EventProblem = { event: SettlementEvent } & (
  | { reason: 'unknown_order' }
  /** The escrow uses the order's reference with other terms, listed in `fields`. */
  | { reason: 'terms_mismatch'; orderId: string; fields: string[] }
  /** The order has another escrow, or none because its lock was rejected or missed. */
  | { reason: 'other_escrow'; orderId: string }
  | { reason: 'chain_disagrees'; orderId: string; onChain: OrderStatus }
  /** The order closed before this event, for example when a lock lands after a cancellation. */
  | { reason: 'order_closed'; orderId: string; status: OrderStatus }
  /** An earlier event is missing. Reconciling the open orders recovers it. */
  | { reason: 'invalid_transition'; orderId: string; status: OrderStatus }
);

export interface EventProcessorConfig {
  persistence: Persistence;
  settlement: Pick<SettlementPort, 'getEscrow' | 'getDeferredPayments'>;
  /** Epoch milliseconds, when an event is processed. */
  now?: () => number;
  report?: (problem: EventProblem) => void;
}

/** Whether an escrow that is now `current` has been in `status`: the chain can be ahead of the event. */
export const hasReached = (current: OrderStatus, status: OrderStatus): boolean =>
  current === status || ORDER_TRANSITIONS[status].some((next) => hasReached(current, next));

const sameAmount = (a: BaseAmount, b: BaseAmount) =>
  a.units === b.units && a.decimals === b.decimals;

/**
 * The terms of the lock that differ from the ones the order must have. The escrow does not say when it was locked,
 * so the caller checks the payment timeout.
 */
export function mismatches(
  order: Order,
  escrow: EscrowState,
  isPaymentTimeout: (secs: number) => boolean,
): string[] {
  let terms: LockEscrowInput;
  try {
    terms = escrowTermsOf(order);
  } catch {
    // The order cannot have an escrow: one of its accounts is missing, or it has less than the contract minimum.
    return ['order'];
  }
  const equal = {
    externalRef: escrow.externalRef === terms.externalRef,
    depositor: escrow.depositor === terms.depositor,
    recipient: escrow.recipient === terms.recipient,
    merchant: escrow.merchant === terms.merchant,
    recipientAmount: sameAmount(escrow.recipientAmount, terms.recipientAmount),
    reward: sameAmount(escrow.reward, terms.reward),
    insurance: sameAmount(escrow.insurance, terms.insurance),
    paymentTimeoutSecs: isPaymentTimeout(terms.paymentTimeoutSecs),
    confirmationTimeoutSecs: escrow.confirmationTimeoutSecs === terms.confirmationTimeoutSecs,
  };
  return Object.entries(equal)
    .filter(([, same]) => !same)
    .map(([field]) => field);
}

/** Remembers an escrow with other terms, so that no later check accepts it. */
export const rejectEscrow = (repos: Repositories, order: Order, escrowId: string): Promise<void> =>
  repos.orders.save({ ...order, rejectedEscrowId: escrowId });

async function apply(
  repos: Repositories,
  order: Order,
  event: SettlementEvent,
  escrow: EscrowState,
  now: number,
  deferred: readonly DeferredPayment[],
): Promise<EventProblem | undefined> {
  const { status } = event;
  const { escrowId } = event.escrow;
  const orderId = order.id;
  const isLock = status === 'escrow_locked' && order.escrowId === null;
  // Only a verified lock ties an escrow to the order. Without this, a rejected escrow could cancel the order.
  if (!isLock && order.escrowId !== escrowId) return { reason: 'other_escrow', orderId, event };
  if (!hasReached(escrow.status, status))
    return { reason: 'chain_disagrees', orderId, onChain: escrow.status, event };

  const lock = isLock ? { escrowId, paymentDeadline: escrow.paymentDeadline } : undefined;
  if (status === 'escrow_locked') {
    // Only this event proves the payment window, so it is also checked on an escrow that was already reconciled.
    const window = Date.parse(escrow.paymentDeadline) - Date.parse(event.at);
    const fields = mismatches(order, escrow, (secs) => window === secs * 1000);
    if (fields.length > 0) {
      // Anyone can lock with this reference, but only the order's depositor can use it up.
      if (lock && !fields.includes('depositor')) await rejectEscrow(repos, order, escrowId);
      return { reason: 'terms_mismatch', orderId, fields, event };
    }
  }
  // Already there, or further along the same history when the order was reconciled before this event arrived.
  if (order.status === status) return undefined;
  // A closed order counts only if its escrow closed the same way: the API can have cancelled it on its own.
  const included =
    !lock &&
    order.rejectedEscrowId !== escrowId &&
    hasReached(order.status, status) &&
    (!isTerminalStatus(order.status) || hasReached(escrow.status, order.status));
  if (included) return undefined;
  if (isTerminalStatus(order.status)) {
    // The funds are in an escrow the order no longer expects: keep it, so that it can be expired. The lock can be
    // older than the closing, so its time could move `updatedAt` back.
    if (lock)
      await repos.orders.save({
        ...order,
        ...lock,
        rejectedEscrowId: escrowId,
        updatedAt: new Date(now).toISOString(),
      });
    return { reason: 'order_closed', orderId, status: order.status, event };
  }
  if (!canTransition(order.status, status))
    return { reason: 'invalid_transition', orderId, status: order.status, event };
  if (status === 'released' && deferred.length > 0)
    await recordDeferredPayments(repos, order, deferred, event.at);
  const change: OrderChange = { actor: 'chain', reason: 'escrow_event', txHash: event.txHash };
  await applyTransition(repos, order, status, Date.parse(event.at), change, lock);
  return undefined;
}

/**
 * The handler for `SettlementPort.watch`. It rejects only when the chain or the storage fails, so that the watcher
 * retries the event. A problem of the event itself is reported, and recorded in the history of its order if it has
 * one: retrying it would hold back every other order.
 */
export function createEscrowEventProcessor({
  persistence,
  settlement,
  now = Date.now,
  report = ({ event, ...problem }) =>
    console.warn('Escrow event not applied:', {
      ...problem,
      escrowId: event.escrow.escrowId,
      status: event.status,
      txHash: event.txHash,
    }),
}: EventProcessorConfig): (event: SettlementEvent) => Promise<void> {
  return async (event) => {
    const { txHash, eventIndex, externalRef } = event;
    const key: EventKey = { chain: event.escrow.chain, txHash, eventIndex };
    if (await persistence.chainEvents.isApplied(key)) return;

    // The network is read before the unit of work, which blocks every other writer.
    const known = await persistence.orders.byExternalRef(externalRef);
    const escrow = known && (await settlement.getEscrow(event.escrow));
    if (known && !escrow) throw new Error(`Escrow ${event.escrow.escrowId} is not available yet`);
    // Events are final and an escrow only moves forward, so an earlier status comes from a node that is behind.
    if (escrow && escrow.status !== event.status && hasReached(event.status, escrow.status))
      throw new Error(`The state of escrow ${event.escrow.escrowId} is behind its event`);
    const deferred =
      known && escrow && !event.payout && event.status === 'released'
        ? await settlement.getDeferredPayments(event.escrow)
        : [];

    const problem = await persistence.transaction<EventProblem | undefined>(async (repos) => {
      if (!(await repos.chainEvents.markApplied(key))) return undefined;
      const order = await repos.orders.byExternalRef(externalRef);
      if (event.payout) {
        if (!order || !escrow) return { reason: 'unknown_order', event };
        if (order.escrowId !== event.escrow.escrowId)
          return { reason: 'other_escrow', orderId: order.id, event };
        if (event.payout.outcome === 'deferred')
          await recordDeferredPayments(repos, order, [event.payout], event.at);
        else await creditDeferredPayment(repos, order, event.payout.kind, event.at);
        return undefined;
      }
      const found: EventProblem | undefined =
        !order || !escrow
          ? { reason: 'unknown_order', event }
          : await apply(repos, order, event, escrow, now(), deferred);
      // The escrow is public, so an event of no stored order is only reported: anyone could grow the history. An
      // escrow that was already rejected has its entry.
      if (
        order &&
        found &&
        found.reason !== 'unknown_order' &&
        order.rejectedEscrowId !== event.escrow.escrowId
      )
        await repos.history.recordRejection({
          orderId: order.id,
          outcome: 'rejected',
          from: order.status,
          to: event.status,
          actor: 'chain',
          reason: found.reason,
          at: event.at,
          txHash,
          evidenceHash: null,
        });
      return found;
    });
    if (problem) report(problem);
  };
}

/** Keeps the position of a network's watcher with the rest of the state. */
export const cursorStoreOf = (persistence: Persistence, chain: ChainId): CursorStore => ({
  load: async () => (await persistence.chainEvents.cursor(chain)) ?? null,
  save: (cursor) => persistence.chainEvents.setCursor(chain, cursor),
});
