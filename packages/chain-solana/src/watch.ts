import type { SettlementEvent, Unsubscribe } from '@kalea/settlement';
import type {
  Address,
  GetSignaturesForAddressApi,
  GetTransactionApi,
  Rpc,
  Signature,
} from '@solana/kit';
import { SOLANA_CHAIN } from './accounts.ts';
import { decodeOrderEvent, programDataFromLogs } from './events.ts';

/** Persists the last program signature whose events were all applied. */
export interface CursorStore {
  load(): Promise<Signature | null>;
  save(cursor: Signature): Promise<void>;
}

/**
 * A program transaction whose events could not all be read: its logs were truncated, or it could
 * not be fetched after several polls. The watcher moves past it; the caller has to reconcile the
 * open orders through `getEscrow` (ADR 0001 decision 7), because an event may be missing.
 */
export class IncompleteTransactionError extends Error {
  override name = 'IncompleteTransactionError';
  constructor(
    readonly signature: Signature,
    readonly reason: 'logs_truncated' | 'unavailable',
  ) {
    super(`Events of ${signature} may be missing (${reason}); reconcile open orders`);
  }
}

export interface PollOptions {
  rpc: Rpc<GetSignaturesForAddressApi & GetTransactionApi>;
  programAddress: Address;
  cursor: CursorStore;
  externalRefOf: (order: Address) => Promise<string>;
  handler: (event: SettlementEvent) => Promise<void>;
  /** Receives every `IncompleteTransactionError`; the poll continues after it. */
  onIncomplete?: (error: IncompleteTransactionError) => void;
  /** Polls a transaction may be unavailable before it is reported and skipped. Default 30. */
  maxAttempts?: number;
  /** Shared across polls to count attempts per transaction. */
  attempts?: Map<Signature, number>;
  /** Checked before each handler call, so an unsubscribe stops delivery mid-poll. */
  isStopped?: () => boolean;
}

const PAGE = 1000;
/** Above this, the cursor is almost certainly unknown to the RPC (for example after a node change). */
const MAX_PAGES = 20;

/**
 * Applies one poll: every finalized program transaction after the cursor, oldest first. The cursor
 * moves past a transaction only after the handler accepted all its events, so a failure is retried
 * on the next poll and an event can be delivered more than once (the API deduplicates by
 * `(chain, txHash, eventIndex)`, ADR 0001 decision 7).
 */
export async function pollEscrowEvents(options: PollOptions): Promise<void> {
  const { rpc, programAddress, cursor } = options;
  const stopped = options.isStopped ?? (() => false);
  const attempts = options.attempts ?? new Map<Signature, number>();
  const until = await cursor.load();
  if (!until) {
    // First run: start from the newest finalized transaction. Earlier orders are recovered by the
    // periodic reconciliation of open orders, not by replaying the program's history.
    const [latest] = await rpc
      .getSignaturesForAddress(programAddress, { limit: 1, commitment: 'finalized' })
      .send();
    if (latest) await cursor.save(latest.signature);
    return;
  }

  const newestFirst = [];
  let before: Signature | undefined;
  for (let page = 0; ; page++) {
    if (page === MAX_PAGES)
      throw new Error(`Cursor ${until} not found in the last ${PAGE * MAX_PAGES} transactions`);
    const batch = await rpc
      .getSignaturesForAddress(programAddress, {
        until,
        limit: PAGE,
        commitment: 'finalized',
        ...(before ? { before } : {}),
      })
      .send();
    newestFirst.push(...batch);
    if (batch.length < PAGE) break;
    before = batch[batch.length - 1]!.signature;
  }

  for (const { signature, err } of newestFirst.reverse()) {
    if (stopped()) return;
    if (err === null) {
      const tx = await rpc
        .getTransaction(signature, {
          commitment: 'finalized',
          encoding: 'json',
          maxSupportedTransactionVersion: 1,
        })
        .send();
      if (!tx) {
        const count = (attempts.get(signature) ?? 0) + 1;
        attempts.set(signature, count);
        if (count < (options.maxAttempts ?? 30))
          throw new Error(`Finalized transaction not available yet: ${signature}`);
        attempts.delete(signature);
        options.onIncomplete?.(new IncompleteTransactionError(signature, 'unavailable'));
      } else if (tx.meta && tx.meta.err === null) {
        const logs = tx.meta.logMessages ?? [];
        const { payloads, truncated } = programDataFromLogs(logs, programAddress);
        for (const [eventIndex, data] of payloads.entries()) {
          const event = decodeOrderEvent(data);
          if (!event) continue;
          if (stopped()) return;
          await options.handler({
            txHash: signature,
            eventIndex,
            escrow: { chain: SOLANA_CHAIN, escrowId: event.order },
            externalRef: event.externalRef ?? (await options.externalRefOf(event.order)),
            status: event.status,
          });
        }
        if (truncated)
          options.onIncomplete?.(new IncompleteTransactionError(signature, 'logs_truncated'));
      }
    }
    await cursor.save(signature);
  }
}

export interface WatchOptions extends Omit<PollOptions, 'attempts' | 'isStopped'> {
  pollIntervalMs: number;
  onError: (error: unknown) => void;
}

export function watchEscrowEvents(options: WatchOptions): Unsubscribe {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const attempts = new Map<Signature, number>();
  const loop = async () => {
    try {
      await pollEscrowEvents({ ...options, attempts, isStopped: () => stopped });
    } catch (error) {
      options.onError(error);
    }
    if (!stopped) timer = setTimeout(loop, options.pollIntervalMs);
  };
  void loop();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
