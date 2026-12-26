import type { rpc } from '@stellar/stellar-sdk';
import type { CursorStore, SettlementEvent, Unsubscribe } from '@kalea/settlement';

/**
 * The saved position is older than the events the RPC still keeps (7 days on the public testnet), so the events in
 * between cannot be read. The watcher continues from `toLedger`; the caller has to reconcile its open orders.
 */
export class EventHistoryGapError extends Error {
  override name = 'EventHistoryGapError';
  constructor(
    readonly fromLedger: number,
    readonly toLedger: number,
  ) {
    super(`Escrow events from ledger ${fromLedger} to ${toLedger} are lost; reconcile open orders`);
  }
}

export interface WatchOptions {
  server: rpc.Server;
  contractId: string;
  cursor: CursorStore;
  /** Null for an event that changes no order. */
  decode: (event: rpc.Api.EventResponse) => Promise<SettlementEvent | null>;
  handler: (event: SettlementEvent) => Promise<void>;
  pollIntervalMs: number;
  onError: (error: unknown) => void;
}

const PAGE = 100;

/** RPC cursors start with the ledger in the high 32 bits of a 64-bit position. */
const ledgerOf = (cursor: string) => Number(BigInt(cursor.split('-')[0]!) >> 32n);

/**
 * Polls the contract's events, oldest first. Stellar ledgers are final once closed, so every event is final. The
 * cursor moves past an event only after the handler accepted it: a failure is retried on the next poll before any
 * later event, and an event can be delivered more than once (the API deduplicates by `(chain, txHash, eventIndex)`,
 * ADR 0001 decision 7).
 */
export function watchEscrowEvents(options: WatchOptions): Unsubscribe {
  const { server, cursor } = options;
  const filters: rpc.Api.EventFilter[] = [{ type: 'contract', contractIds: [options.contractId] }];
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** A callback that throws must not end the polling, or a gap would never be passed. */
  const report = (error: unknown) => {
    try {
      options.onError(error);
    } catch (failure) {
      console.error('Escrow watcher: onError threw', failure, 'while reporting', error);
    }
  };

  const fromOldest = async () => {
    const { oldestLedger } = await server.getHealth();
    return {
      oldestLedger,
      read: () => server.getEvents({ filters, startLedger: oldestLedger, limit: PAGE }),
    };
  };

  async function readPage(position: string | null): Promise<rpc.Api.GetEventsResponse> {
    if (position === null) return (await fromOldest()).read();
    try {
      return await server.getEvents({ filters, cursor: position, limit: PAGE });
    } catch (error) {
      const oldest = await fromOldest();
      if (ledgerOf(position) >= oldest.oldestLedger) throw error;
      const page = await oldest.read();
      report(new EventHistoryGapError(ledgerOf(position), oldest.oldestLedger));
      return page;
    }
  }

  async function poll(): Promise<void> {
    let position = await cursor.load();
    while (!stopped) {
      const page = await readPage(position);
      for (const raw of page.events) {
        const event = await options.decode(raw);
        if (stopped) return;
        if (event) await options.handler(event);
        await cursor.save(raw.id);
      }
      // One request scans a limited range of ledgers, so an empty page does not mean the end was reached.
      if (page.cursor !== position) await cursor.save(page.cursor);
      if (page.cursor === position || ledgerOf(page.cursor) >= page.latestLedger) return;
      position = page.cursor;
    }
  }

  const loop = async () => {
    try {
      await poll();
    } catch (error) {
      report(error);
    }
    if (!stopped) timer = setTimeout(loop, options.pollIntervalMs);
  };
  void loop();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
