/** One pass over a network: applies its new escrow events and, when due, checks the open orders. */
import type { CursorStore, SettlementPort } from '@kalea/settlement';
import type { ChainId } from '@kalea/shared';
import type { Persistence } from './persistence/port.js';
import { createEscrowEventProcessor, cursorStoreOf } from './settlement-events.js';
import { reconcileOpenOrders } from './settlement-reconciliation.js';

export interface SettlementSyncOptions {
  /** Also check the open orders. It happens anyway when events were lost. */
  reconcile: boolean;
  /** Most orders to check in this pass. */
  limit?: number;
  /** Stops the pass early. The next one continues. */
  signal?: AbortSignal;
}

export type SettlementSync = (options: SettlementSyncOptions) => Promise<void>;

/** It keeps no state in memory, and overlapping passes settle nothing twice, so any scheduler can call it. */
export function createSettlementSync(
  persistence: Persistence,
  chain: ChainId,
  connect: (
    cursor: CursorStore,
  ) => Pick<SettlementPort, 'chain' | 'poll' | 'getEscrow' | 'findEscrow'>,
): SettlementSync {
  const settlement = connect(cursorStoreOf(persistence, chain));
  const process = createEscrowEventProcessor({ persistence, settlement });
  return async ({ reconcile, ...bounds }) => {
    let due = reconcile;
    let failure: { error: unknown } | undefined;
    try {
      const { missedEvents } = await settlement.poll(process, bounds.signal);
      due ||= missedEvents;
    } catch (error) {
      failure = { error };
    }
    // An event that keeps failing must not stop the recovery of the other orders.
    if (due) await reconcileOpenOrders({ persistence, settlement, ...bounds });
    if (failure) throw failure.error;
  };
}
