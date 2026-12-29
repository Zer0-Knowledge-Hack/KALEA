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

export interface WatchOptions {
  rpc: Rpc<GetSignaturesForAddressApi & GetTransactionApi>;
  programAddress: Address;
  cursor: CursorStore;
  pollIntervalMs: number;
  onError: (error: unknown) => void;
  externalRefOf: (order: Address) => Promise<string>;
  handler: (event: SettlementEvent) => Promise<void>;
}

const PAGE = 1000;

/**
 * Applies one poll: every finalized program transaction after the cursor, oldest first. The cursor
 * moves past a transaction only after the handler accepted all its events, so a failure is retried
 * on the next poll and an event can be delivered more than once (the API deduplicates by
 * `(chain, txHash, eventIndex)`, ADR 0001 decision 7).
 */
export async function pollEscrowEvents(options: Omit<WatchOptions, 'pollIntervalMs' | 'onError'>) {
  const { rpc, programAddress, cursor } = options;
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
  for (;;) {
    const page = await rpc
      .getSignaturesForAddress(programAddress, {
        until,
        limit: PAGE,
        commitment: 'finalized',
        ...(before ? { before } : {}),
      })
      .send();
    newestFirst.push(...page);
    if (page.length < PAGE) break;
    before = page[page.length - 1]!.signature;
  }

  for (const { signature, err } of newestFirst.reverse()) {
    if (err === null) {
      const tx = await rpc
        .getTransaction(signature, {
          commitment: 'finalized',
          encoding: 'json',
          maxSupportedTransactionVersion: 0,
        })
        .send();
      if (!tx) throw new Error(`Finalized transaction not available yet: ${signature}`);
      if (tx.meta && tx.meta.err === null) {
        const payloads = programDataFromLogs(tx.meta.logMessages ?? [], programAddress);
        for (const [eventIndex, data] of payloads.entries()) {
          const event = decodeOrderEvent(data);
          if (!event) continue;
          await options.handler({
            txHash: signature,
            eventIndex,
            escrow: { chain: SOLANA_CHAIN, escrowId: event.order },
            externalRef: event.externalRef ?? (await options.externalRefOf(event.order)),
            status: event.status,
          });
        }
      }
    }
    await cursor.save(signature);
  }
}

export function watchEscrowEvents(options: WatchOptions): Unsubscribe {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const loop = async () => {
    try {
      await pollEscrowEvents(options);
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
