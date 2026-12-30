/** One pass over a network: applies its new escrow events and, when due, checks the open orders. */
import type { CursorStore, SettlementPort } from '@kalea/settlement';
import type { ChainId } from '@kalea/shared';
import type { Persistence } from './persistence/port.js';
import {
  createEscrowEventProcessor,
  cursorStoreOf,
  type EventProcessorConfig,
} from './settlement-events.js';
import { reconcileOpenOrders } from './settlement-reconciliation.js';

/** How often the open orders are checked. New events are read on every pass. */
export const RECONCILE_EVERY_MS = 10 * 60_000;
const RETRY_RECONCILE_MS = 60_000;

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
  ) => Pick<SettlementPort, 'chain' | 'poll' | 'getEscrow' | 'getDeferredPayments' | 'findEscrow'>,
  report?: EventProcessorConfig['report'],
): SettlementSync {
  const settlement = connect(cursorStoreOf(persistence, chain));
  const process = createEscrowEventProcessor({
    persistence,
    settlement,
    ...(report ? { report } : {}),
  });
  return async ({ reconcile, ...bounds }) => {
    let checked = false;
    const check = async () => {
      await reconcileOpenOrders({ persistence, settlement, ...bounds });
      checked = true;
    };
    let failure: { error: unknown } | undefined;
    try {
      await settlement.poll(process, {
        signal: bounds.signal,
        onMissedEvents: async () => {
          await check();
          // Out of time: some orders were not checked, so the next pass has to find the loss again.
          bounds.signal?.throwIfAborted();
        },
      });
    } catch (error) {
      failure = { error };
    }
    // An event that keeps failing must not stop the recovery of the other orders.
    if (reconcile && !checked)
      await check().catch((error: unknown) => {
        // Only one error can be thrown, so the first one is logged here.
        if (failure) console.warn('Escrow events not read:', failure.error);
        throw error;
      });
    if (failure) throw failure.error;
  };
}

/** For servers that keep running: a pass every five seconds, never two at once. */
export function runSettlementLoop(sync: SettlementSync): void {
  let checkAt = 0;
  const loop = async () => {
    const reconcile = Date.now() >= checkAt;
    let wait = RECONCILE_EVERY_MS;
    try {
      await sync({ reconcile });
    } catch (error) {
      console.warn('Settlement sync:', error);
      wait = RETRY_RECONCILE_MS;
    }
    if (reconcile) checkAt = Date.now() + wait;
    setTimeout(loop, 5_000);
  };
  void loop();
}
