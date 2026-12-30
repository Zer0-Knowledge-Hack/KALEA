/**
 * Brings the open orders of a network up to date with their escrows, without events (ADR 0001 decision 7). It
 * recovers what the watcher missed: events older than the history the network keeps, or an event it could not apply.
 */
import type { DeferredPayment, EscrowState, SettlementPort } from '@kalea/settlement';
import { ORDER_TRANSITIONS, isTerminalStatus, type Order, type OrderStatus } from '@kalea/shared';
import { creditDeferredPayment, recordDeferredPayments } from './deferred-payouts.js';
import { escrowTermsOf } from './escrow-terms.js';
import { SIMULATED_ESCROW, applyTransition } from './lifecycle.js';
import type { OrderChange } from './persistence/history.js';
import type { Persistence, Repositories, StoredDeferredPayout } from './persistence/port.js';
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
  settlement: Pick<SettlementPort, 'chain' | 'getEscrow' | 'getDeferredPayments' | 'findEscrow'>;
  /** Most orders to check in one pass. Each pass starts at a random order, so that all get their turn. */
  limit?: number;
  /** Stops the pass between two orders. */
  signal?: AbortSignal;
  /** Epoch milliseconds. Recovered transitions get this time, because the network's is not known. */
  now?: () => number;
  report?: (problem: ReconciliationProblem) => void;
}

/** Difference allowed between the clocks of the API and the network. */
const CLOCK_SKEW_MS = 60_000;

const RECOVERED: OrderChange = { actor: 'system', reason: 'reconciliation' };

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
  deferred: readonly DeferredPayment[],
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
      if (fields.some((field) => field !== 'paymentTimeoutSecs')) {
        await rejectEscrow(repos, order, escrowId);
        await repos.history.recordRejection({
          orderId,
          outcome: 'rejected',
          from: order.status,
          to: 'escrow_locked',
          actor: 'system',
          reason: 'terms_mismatch',
          at: new Date(now).toISOString(),
          txHash: null,
          evidenceHash: null,
        });
      }
      return { reason: 'terms_mismatch', orderId, escrowId, fields };
    }
    // Only the lock event proves the payment timeout. Until the window ends, a shorter one could still hurt the payer.
    if (now < deadline + CLOCK_SKEW_MS) return undefined;
    const lock = { escrowId, paymentDeadline: escrow.paymentDeadline };
    current = await applyTransition(repos, order, 'escrow_locked', now, RECOVERED, lock);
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
  for (const status of path) {
    if (status === 'released' && deferred.length > 0)
      await recordDeferredPayments(repos, current, deferred, new Date(now).toISOString());
    current = await applyTransition(repos, current, status, now, RECOVERED);
  }
  return undefined;
}

/**
 * Checks the open orders of the network once. The caller schedules it, and runs it again after an
 * `EventHistoryGapError`. A problem with one order never stops the others. It rejects only when
 * the storage fails. It can run beside the watcher: both apply a transition only from the status the order has.
 */
export async function reconcileOpenOrders({
  persistence,
  settlement,
  limit = Infinity,
  signal,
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

  const open = (await persistence.orders.open(settlement.chain)).filter(
    ({ escrowId }) => !escrowId?.startsWith(SIMULATED_ESCROW),
  );

  // Deferred payouts outlive their released order. Pending ones share the pass limit with open orders, so a
  // large backlog cannot exceed the request budget and both kinds get their turn across passes.
  const pendingByOrder = new Map<string, StoredDeferredPayout[]>();
  for (const record of await persistence.ledger.pendingDeferredPayouts()) {
    const list = pendingByOrder.get(record.orderId) ?? [];
    list.push(record);
    pendingByOrder.set(record.orderId, list);
  }
  const pending: { order: Order; records: StoredDeferredPayout[] }[] = [];
  for (const [orderId, records] of pendingByOrder) {
    const order = await persistence.orders.get(orderId);
    if (
      order &&
      order.chain === settlement.chain &&
      order.escrowId !== null &&
      !order.escrowId.startsWith(SIMULATED_ESCROW)
    )
      pending.push({ order, records });
  }

  type Task =
    | { kind: 'open'; order: Order }
    | { kind: 'pending'; order: Order; records: StoredDeferredPayout[] };
  const tasks: Task[] = [
    ...open.map((order): Task => ({ kind: 'open', order })),
    ...pending.map(({ order, records }): Task => ({ kind: 'pending', order, records })),
  ];
  const start = tasks.length > limit ? Math.floor(Math.random() * tasks.length) : 0;
  for (const task of [...tasks.slice(start), ...tasks.slice(0, start)].slice(0, limit)) {
    if (signal?.aborted) return;
    const orderId = task.order.id;
    if (task.kind === 'open') {
      const order = task.order;
      let escrow: EscrowState | null | undefined;
      let deferred: DeferredPayment[] = [];
      try {
        // Read before the unit of work, which blocks every other writer.
        escrow = await read(order);
        if (escrow?.status === 'released')
          deferred = await settlement.getDeferredPayments(escrow.ref);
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
      const foundDeferred = deferred;
      const problem = await persistence.transaction(async (repos) => {
        const current = await repos.orders.get(orderId);
        if (!current || isTerminalStatus(current.status)) return undefined;
        if (current.rejectedEscrowId === escrowId) return undefined;
        if (current.escrowId !== null && current.escrowId !== escrowId) return undefined;
        return catchUp(repos, current, found, now(), foundDeferred);
      });
      if (problem) report(problem);
      continue;
    }

    const escrowId = task.order.escrowId!;
    let escrow: EscrowState | null;
    let outstanding: DeferredPayment[];
    try {
      escrow = await settlement.getEscrow({ chain: task.order.chain, escrowId });
      if (!escrow) {
        report({ reason: 'escrow_missing', orderId, escrowId });
        continue;
      }
      // A node that has not seen the release yet also answers with no deferred payments; do not credit on that.
      if (escrow.status !== 'released') continue;
      outstanding = await settlement.getDeferredPayments(escrow.ref);
    } catch (error) {
      report({ reason: 'unreadable', orderId, error });
      continue;
    }
    const stillOwed = new Set(outstanding.map((payment) => payment.kind));
    for (const record of task.records) {
      if (stillOwed.has(record.kind)) continue;
      await persistence.transaction(async (repos) => {
        const current = await repos.orders.get(orderId);
        if (current?.status === 'released')
          await creditDeferredPayment(repos, current, record.kind, new Date(now()).toISOString());
      });
    }
  }
}
