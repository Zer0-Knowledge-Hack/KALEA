import type { CursorStore, SettlementEvent, Unsubscribe } from '@kalea/settlement';
import type {
  Address,
  GetSignatureStatusesApi,
  GetSignaturesForAddressApi,
  GetTransactionApi,
  Rpc,
  Signature,
} from '@solana/kit';
import { SOLANA_CHAIN } from './accounts.ts';
import { decodeOrderEvent, programDataFromLogs } from './events.ts';

/**
 * Events that could not all be read: the logs of a transaction were truncated, it could not be fetched after several
 * polls, or the RPC no longer keeps the history after the cursor. The watcher moves past it; the caller has to reconcile the
 * open orders through `getEscrow` (ADR 0001 decision 7), because an event may be missing.
 */
export class IncompleteTransactionError extends Error {
  override name = 'IncompleteTransactionError';
  constructor(
    readonly signature: Signature,
    readonly reason: 'logs_truncated' | 'unavailable' | 'history_gap',
  ) {
    super(`Events of ${signature} may be missing (${reason}); reconcile open orders`);
  }
}

export interface PollOptions {
  rpc: Rpc<GetSignaturesForAddressApi & GetTransactionApi & GetSignatureStatusesApi>;
  programAddress: Address;
  cursor: CursorStore;
  externalRefOf: (order: Address) => Promise<string>;
  handler: (event: SettlementEvent) => Promise<void>;
  /** Receives every `IncompleteTransactionError`; the position does not move until it resolves. */
  onIncomplete?: (error: IncompleteTransactionError) => void | Promise<void>;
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
  const until = (await cursor.load()) as Signature | null;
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
    if (page === MAX_PAGES) {
      // Too far behind to replay: the caller reconciles and reading starts again from the newest.
      await options.onIncomplete?.(new IncompleteTransactionError(until, 'history_gap'));
      await cursor.save(newestFirst[0]!.signature);
      return;
    }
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

  if (newestFirst.length > 0) {
    const { value } = await rpc
      .getSignatureStatuses([until], { searchTransactionHistory: true })
      .send();
    if (!value[0])
      await options.onIncomplete?.(new IncompleteTransactionError(until, 'history_gap'));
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
      // Without its time the event cannot be reported, so it is read again.
      if (!tx || (tx.meta?.err === null && tx.blockTime === null)) {
        const count = (attempts.get(signature) ?? 0) + 1;
        attempts.set(signature, count);
        if (count < (options.maxAttempts ?? 30))
          throw new Error(`Finalized transaction not available yet: ${signature}`);
        attempts.delete(signature);
        await options.onIncomplete?.(new IncompleteTransactionError(signature, 'unavailable'));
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
            at: new Date(Number(tx.blockTime) * 1000).toISOString(),
          });
        }
        if (truncated)
          await options.onIncomplete?.(new IncompleteTransactionError(signature, 'logs_truncated'));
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
