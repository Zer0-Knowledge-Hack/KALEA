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

export interface PollOptions {
  server: rpc.Server;
  contractId: string;
  cursor: CursorStore;
  /** Null for an event that changes no order. */
  decode: (event: rpc.Api.EventResponse) => Promise<SettlementEvent | null>;
  handler: (event: SettlementEvent) => Promise<void>;
  /** The cursor stays before the gap until this resolves. */
  onGap: (gap: EventHistoryGapError) => void | Promise<void>;
  signal?: AbortSignal | undefined;
}

export interface WatchOptions extends Omit<PollOptions, 'onGap' | 'signal'> {
  pollIntervalMs: number;
  onError: (error: unknown) => void;
}

const PAGE = 100;

/** Requests for the oldest events in one poll, before the failure is left to the next one. */
const MAX_FIRST_READS = 3;

/** The RPC uses the same code for every invalid request, and the SDK throws its answer as a plain object. */
const isLedgerRangeError = (error: unknown) =>
  String((error as { message?: unknown } | null)?.message).includes(
    'must be within the ledger range',
  );

/** RPC cursors start with the ledger in the high 32 bits of a 64-bit position. */
const ledgerOf = (cursor: string) => Number(BigInt(cursor.split('-')[0]!) >> 32n);

/**
 * Reads the contract's new events once, oldest first. Stellar ledgers are final once closed, so every event is final. The
 * cursor moves past an event only after the handler accepted it: a failure is retried on the next poll before any
 * later event, and an event can be delivered more than once (the API deduplicates by `(chain, txHash, eventIndex)`,
 * ADR 0001 decision 7).
 */
export async function pollEscrowEvents(options: PollOptions): Promise<void> {
  const { server, cursor, signal } = options;
  const filters: rpc.Api.EventFilter[] = [{ type: 'contract', contractIds: [options.contractId] }];

  const oldestLedger = async () => (await server.getHealth()).oldestLedger;

  /**
   * The network drops its oldest ledger every few seconds, so `startLedger` can be gone when it is read. Only that
   * failure is repeated: a slow one always finds a newer oldest ledger, and would never end.
   */
  async function readFrom(startLedger: number): Promise<[rpc.Api.GetEventsResponse, number]> {
    for (let attempt = 1; ; attempt++) {
      try {
        return [await server.getEvents({ filters, startLedger, limit: PAGE }), startLedger];
      } catch (error) {
        if (!isLedgerRangeError(error) || attempt === MAX_FIRST_READS || signal?.aborted)
          throw error;
        const oldest = await oldestLedger();
        if (oldest <= startLedger) throw error;
        startLedger = oldest;
      }
    }
  }

  async function readPage(position: string | null): Promise<rpc.Api.GetEventsResponse> {
    if (position === null) return (await readFrom(await oldestLedger()))[0];
    try {
      return await server.getEvents({ filters, cursor: position, limit: PAGE });
    } catch (error) {
      const oldest = await oldestLedger();
      if (ledgerOf(position) >= oldest) throw error;
      const [page, start] = await readFrom(oldest);
      await options.onGap(new EventHistoryGapError(ledgerOf(position), start));
      return page;
    }
  }

  let position = await cursor.load();
  while (!signal?.aborted) {
    const page = await readPage(position);
    for (const raw of page.events) {
      const event = await options.decode(raw);
      if (signal?.aborted) return;
      if (event) await options.handler(event);
      await cursor.save(raw.id);
    }
    // One request scans a limited range of ledgers, so an empty page does not mean the end was reached.
    if (page.cursor !== position) await cursor.save(page.cursor);
    if (page.cursor === position || ledgerOf(page.cursor) >= page.latestLedger) return;
    position = page.cursor;
  }
}

/** Polls again `pollIntervalMs` after each poll ends, until it is stopped. */
export function watchEscrowEvents(options: WatchOptions): Unsubscribe {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** A callback that throws must not end the polling, or a gap would never be passed. */
  const report = (error: unknown) => {
    try {
      options.onError(error);
    } catch (failure) {
      console.error('Escrow watcher: onError threw', failure, 'while reporting', error);
    }
  };

  const loop = async () => {
    try {
      await pollEscrowEvents({ ...options, onGap: report, signal: stop.signal });
    } catch (error) {
      report(error);
    }
    if (!stop.signal.aborted) timer = setTimeout(loop, options.pollIntervalMs);
  };
  void loop();
  return () => {
    stop.abort();
    clearTimeout(timer);
  };
}
