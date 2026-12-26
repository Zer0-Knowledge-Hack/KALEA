/**
 * Brings the open orders of a network up to date with their escrows, without events (ADR 0001 decision 7). It
 * recovers what the watcher missed: events older than the history the network keeps, or an event it could not apply.
 */
import type { EscrowState, SettlementPort } from '@kalea/settlement';
import { ORDER_TRANSITIONS, isTerminalStatus, type Order, type OrderStatus } from '@kalea/shared';
import { escrowTermsOf } from './escrow-terms.js';
import { applyTransition } from './lifecycle.js';
import type { Persistence, Repositories } from './persistence/port.js';
import { hasReached, mismatches, rejectEscrow } from './settlement-events.js';

/** An open order that could not be brought up to date. */
export type ReconciliationProblem = { orderId: string } & (
  | { reason: 'terms_mismatch'; escrowId: string; fields: string[] }
  | { reason: 'chain_disagrees'; escrowId: string; status: OrderStatus; onChain: OrderStatus }
  /** The network does not know the escrow of the order. */
  | { reason: 'escrow_missing'; escrowId: string }
  | { reason: 'unreadable'; error: unknown }
);

export interface ReconciliationConfig {
  persistence: Persistence;
  settlement: Pick<SettlementPort, 'chain' | 'getEscrow' | 'findEscrow'>;
  /** Epoch milliseconds. Recovered transitions get this time, because the network's is not known. */
  now?: () => number;
  report?: (problem: ReconciliationProblem) => void;
}

/** Difference allowed between the clocks of the API and the network. */
const CLOCK_SKEW_MS = 60_000;

/** The shortest way from one status to another, without the first; undefined if there is none. */
function pathTo(from: OrderStatus, to: OrderStatus): OrderStatus[] | undefined {
  if (from === to) return [];
  const paths = ORDER_TRANSITIONS[from]
    .map((next) => ({ next, rest: pathTo(next, to) }))
    .flatMap(({ next, rest }) => (rest ? [[next, ...rest]] : []));
  return paths.sort((a, b) => a.length - b.length)[0];
}

async function catchUp(
  repos: Repositories,
  order: Order,
  escrow: EscrowState,
  now: number,
): Promise<ReconciliationProblem | undefined> {
  const { escrowId } = escrow.ref;
  const orderId = order.id;
  let current = order;
  if (order.escrowId === null) {
    // The contract does not store when it locked, so this only rules out a lock from before the order.
    const deadline = Date.parse(escrow.paymentDeadline);
    const fields = mismatches(
      order,
      escrow,
      (secs) => deadline - secs * 1000 >= Date.parse(order.createdAt) - CLOCK_SKEW_MS,
    );
    if (fields.length > 0) {
      // Clocks can differ, so the window alone does not reject the escrow for good: its lock event can accept it.
      if (fields.some((field) => field !== 'paymentTimeoutSecs'))
        await rejectEscrow(repos, order, escrowId);
      return { reason: 'terms_mismatch', orderId, escrowId, fields };
    }
    // Only the lock event proves the payment timeout. Until the window ends, a shorter one could still hurt the payer.
    if (now < deadline + CLOCK_SKEW_MS) return undefined;
    const lock = { escrowId, paymentDeadline: escrow.paymentDeadline };
    current = await applyTransition(repos, order, 'escrow_locked', now, lock);
  }
  // The watcher moved the order after the escrow was read, or the node that answered is behind.
  if (hasReached(current.status, escrow.status)) return undefined;
  const path = pathTo(current.status, escrow.status);
  if (!path)
    return {
      reason: 'chain_disagrees',
      orderId,
      escrowId,
      status: current.status,
      onChain: escrow.status,
    };
  for (const status of path) current = await applyTransition(repos, current, status, now);
  return undefined;
}

/**
 * Checks every open order of the network once. A problem with one order never stops the others. It rejects only when
 * the storage fails. It can run beside the watcher: both apply a transition only from the status the order has.
 */
export async function reconcileOpenOrders({
  persistence,
  settlement,
  now = Date.now,
  report: tell = (problem) => console.warn('Order not reconciled:', problem),
}: ReconciliationConfig): Promise<void> {
  const report = (problem: ReconciliationProblem) => {
    try {
      tell(problem);
    } catch (error) {
      console.error('Order reconciliation: report threw', error, 'for', problem);
    }
  };
  /** Undefined for an order that cannot have an escrow. */
  const read = async (order: Order): Promise<EscrowState | null | undefined> => {
    if (order.escrowId !== null)
      return settlement.getEscrow({ chain: order.chain, escrowId: order.escrowId });
    let terms: ReturnType<typeof escrowTermsOf>;
    try {
      terms = escrowTermsOf(order);
    } catch {
      return undefined;
    }
    return settlement.findEscrow(terms.depositor, terms.externalRef);
  };

  for (const order of await persistence.orders.open(settlement.chain)) {
    const orderId = order.id;
    let escrow: EscrowState | null | undefined;
    try {
      // Read before the unit of work, which blocks every other writer.
      escrow = await read(order);
    } catch (error) {
      report({ reason: 'unreadable', orderId, error });
      continue;
    }
    if (!escrow) {
      if (order.escrowId !== null)
        report({ reason: 'escrow_missing', orderId, escrowId: order.escrowId });
      continue;
    }
    const { escrowId } = escrow.ref;
    const found = escrow;
    const problem = await persistence.transaction(async (repos) => {
      const current = await repos.orders.get(orderId);
      if (!current || isTerminalStatus(current.status)) return undefined;
      if (current.rejectedEscrowId === escrowId) return undefined;
      if (current.escrowId !== null && current.escrowId !== escrowId) return undefined;
      return catchUp(repos, current, found, now());
    });
    if (problem) report(problem);
  }
}

export interface ReconciliationJob {
  /** Runs as soon as possible instead of waiting for the interval, for example after an `EventHistoryGapError`. */
  trigger(): void;
  stop(): void;
}

/** Runs at once and then `intervalMs` after each run ends, so two runs never overlap. */
export function startReconciliation({
  run,
  intervalMs,
  onError = (error) => console.warn('Order reconciliation:', error),
}: {
  run: () => Promise<void>;
  intervalMs: number;
  onError?: (error: unknown) => void;
}): ReconciliationJob {
  let stopped = false;
  let running = false;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const loop = async () => {
    running = true;
    again = false;
    try {
      await run();
    } catch (error) {
      try {
        onError(error);
      } catch (failure) {
        console.error('Order reconciliation: onError threw', failure, 'while reporting', error);
      }
    }
    running = false;
    if (!stopped) timer = setTimeout(loop, again ? 0 : intervalMs);
  };
  void loop();

  return {
    trigger() {
      if (stopped) return;
      again = true;
      if (running) return;
      clearTimeout(timer);
      void loop();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
