import { Asset, Keypair, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import type { CursorStore, SettlementEvent } from '@kalea/settlement';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventHistoryGapError, createStellarSettlementReader } from './index';
import recorded from './fixtures/testnet-escrow.json';
import { LATEST, endOf, recordedTestnetRpc } from './testing';

const CHAIN = 'stellar:testnet';
const MERCHANT = 'stellar:testnet:GB4SR75Q5Q6BPW6ZBOFWPCMCHUDN3FY2L2KPV3ANUZ5SD63FIVPFPMVR';
const USER = 'stellar:testnet:GBDQ3IJVB5IS5TNGFC4Q3KNRMVLHHLZMBEVD35SSX4EIZY5WP5I2FCR4';
const ref = (id: number | string) =>
  ({
    chain: CHAIN,
    escrowId: `${recorded.contractId}:${id}`,
  }) as const;

const USDC = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
const USER_ID = Keypair.fromPublicKey(USER.split(':')[2]!).xdrAccountId();
const USDC_TRUSTLINE_KEY = xdr.LedgerKey.trustline(
  new xdr.LedgerKeyTrustLine({ accountId: USER_ID, asset: USDC.toTrustLineXdrObject() }),
).toXDR('base64');
const trustline = (fields: { balance?: bigint; limit?: bigint; flags?: number; buying?: bigint }) =>
  xdr.LedgerEntryData.trustline(
    new xdr.TrustLineEntry({
      accountId: USER_ID,
      asset: USDC.toTrustLineXdrObject(),
      balance: fields.balance ?? 0n,
      limit: fields.limit ?? 1_000n,
      flags: fields.flags ?? 1,
      ext:
        fields.buying === undefined
          ? xdr.TrustLineEntryExt.v0()
          : xdr.TrustLineEntryExt.v1(
              new xdr.TrustLineEntryV1({
                liabilities: new xdr.Liabilities({ buying: fields.buying, selling: 0n }),
                ext: xdr.TrustLineEntryV1Ext.v0(),
              }),
            ),
    }),
  ).toXDR('base64');

const rawAddress = (account: string) => account.split(':')[2]!;
const deferredValue = (fields: {
  kind: 'Reward' | 'Insurance';
  recipient: string;
  amount: bigint;
  orderId?: bigint;
}) =>
  xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('kind'),
      val: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(fields.kind)]),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('recipient'),
      val: nativeToScVal(rawAddress(fields.recipient), { type: 'address' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('amount'),
      val: nativeToScVal(fields.amount, { type: 'i128' }),
    }),
    ...(fields.orderId === undefined
      ? []
      : [
          new xdr.ScMapEntry({
            key: xdr.ScVal.scvSymbol('order_id'),
            val: nativeToScVal(fields.orderId, { type: 'u64' }),
          }),
        ]),
  ]).toXDR('base64');

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function memoryCursor(initial: string | null = null) {
  const store = {
    value: initial,
    load: async () => store.value,
    save: async (cursor: string) => void (store.value = cursor),
  };
  return store satisfies CursorStore;
}

async function reader(
  options: {
    cursor?: CursorStore;
    oldestLedger?: number;
    pollIntervalMs?: number;
    onError?: (error: unknown) => void;
  } = {},
) {
  const rpc = await recordedTestnetRpc(options);
  cleanups.push(rpc.close);
  const errors: unknown[] = [];
  const port = createStellarSettlementReader({
    chain: CHAIN,
    rpcUrl: rpc.url,
    escrowContractId: recorded.contractId,
    cursor: options.cursor ?? memoryCursor(),
    pollIntervalMs: options.pollIntervalMs ?? 5,
    onError: (error) => {
      errors.push(error);
      options.onError?.(error);
    },
  });
  /** Watches until the test ends. */
  const watch = (handler: (event: SettlementEvent) => Promise<void>) => {
    const stop = port.watch(handler);
    cleanups.push(stop);
    return stop;
  };
  return { ...rpc, port, errors, watch };
}

const statuses = (events: SettlementEvent[]) =>
  events.map((e) => `${e.escrow.escrowId.split(':')[1]} ${e.status}`);
/** Orders 0 to 5 of the recorded run; resolutions add no status of their own. */
const HISTORY = [
  ['0 escrow_locked', '0 fiat_sent', '0 released'],
  ['1 escrow_locked', '1 cancelled'],
  ['2 escrow_locked', '2 expired'],
  ['3 escrow_locked', '3 fiat_sent', '3 disputed', '3 released'],
  ['4 escrow_locked', '4 fiat_sent', '4 disputed', '4 cancelled'],
  ['5 escrow_locked', '5 fiat_sent', '5 released'],
];
const byOrder = (events: SettlementEvent[]) =>
  HISTORY.map((_, id) => statuses(events).filter((s) => s.startsWith(`${id} `)));
const TOTAL = HISTORY.flat().length;

describe('getEscrow', () => {
  it('returns the parties, amounts and timeouts of a buy order', async () => {
    const { port } = await reader();
    const amount = (units: bigint) => ({ units, decimals: 7 });
    expect(await port.getEscrow(ref(0))).toEqual({
      ref: ref(0),
      externalRef: 'f2cf9d1c7104d3a1ce779d285e94303db023f2bb0a18ce811300f5ee9e764b09',
      status: 'released',
      depositor: MERCHANT,
      recipient: USER,
      merchant: MERCHANT,
      recipientAmount: amount(30_000_000n),
      reward: amount(450_000n),
      insurance: amount(30_000n),
      paymentDeadline: expect.stringMatching(/^2026-12-25T.*Z$/),
      confirmationTimeoutSecs: expect.any(Number),
    });
  });

  it('returns the merchant as the recipient of a sell order', async () => {
    const { port } = await reader();
    expect(await port.getEscrow(ref(5))).toMatchObject({
      depositor: USER,
      recipient: MERCHANT,
      merchant: MERCHANT,
      recipientAmount: { units: 19_680_000n },
    });
  });

  it('maps every final status', async () => {
    const { port } = await reader();
    const found = await Promise.all([1, 2, 3, 4].map((id) => port.getEscrow(ref(id))));
    expect(found.map((e) => e?.status)).toEqual(['cancelled', 'expired', 'released', 'cancelled']);
  });

  it('finds an escrow by its depositor and reference', async () => {
    const { port } = await reader();
    for (const id of [0, 5]) {
      const escrow = (await port.getEscrow(ref(id)))!;
      expect(await port.findEscrow(escrow.depositor, escrow.externalRef)).toEqual(escrow);
      expect(await port.findEscrow(escrow.recipient, escrow.externalRef)).toBeNull();
      expect(await port.findEscrow(escrow.depositor, 'ab'.repeat(32))).toBeNull();
    }
  });

  it('fails to find an escrow when the RPC fails or the input is of another network', async () => {
    const { port, state } = await reader();
    await expect(port.findEscrow(USER, 'ab')).rejects.toThrow(TypeError);
    const solana = 'solana:devnet:4RyKxGo8CewK2jM3SevZza8sncTX9R3UZVJWg3DS3Uhf' as never;
    await expect(port.findEscrow(solana, 'ab'.repeat(32))).rejects.toThrow();
    state.failNext = 1;
    await expect(port.findEscrow(USER, 'ab'.repeat(32))).rejects.toThrow();
  });

  it('returns null for an escrow that does not exist', async () => {
    const { port } = await reader();
    expect(await port.getEscrow(ref(6))).toBeNull();
  });

  it('reads the deferred reward and insurance payments still owed by an escrow', async () => {
    const { port, state } = await reader();
    expect(await port.getDeferredPayments(ref(0))).toEqual([]);
    state.deferredPayments['0:Reward'] = deferredValue({
      orderId: 0n,
      kind: 'Reward',
      recipient: MERCHANT,
      amount: 450_000n,
    });
    state.deferredPayments['0:Insurance'] = deferredValue({
      orderId: 0n,
      kind: 'Insurance',
      recipient: USER,
      amount: 30_000n,
    });
    expect(await port.getDeferredPayments(ref(0))).toEqual([
      { kind: 'reward', recipient: MERCHANT, amount: { units: 450_000n, decimals: 7 } },
      { kind: 'insurance', recipient: USER, amount: { units: 30_000n, decimals: 7 } },
    ]);
    await expect(port.getDeferredPayments({ chain: CHAIN, escrowId: 'bad:0' })).rejects.toThrow(
      TypeError,
    );
    // A deployed escrow from before deferred payouts has no get_deferred_payment: nothing is owed.
    state.deferredError = 'HostError: Error(WasmVm, MissingValue)';
    expect(await port.getDeferredPayments(ref(0))).toEqual([]);
    // Any other contract error is not hidden.
    state.deferredError = 'HostError: Error(Contract, #7)';
    await expect(port.getDeferredPayments(ref(0))).rejects.toThrow('Error(Contract, #7)');
    state.deferredError = null;
    state.failNext = 1;
    await expect(port.getDeferredPayments(ref(0))).rejects.toThrow();
  });

  it('fails, instead of answering null, when the RPC fails', async () => {
    const { port, state } = await reader();
    state.failNext = 1;
    await expect(port.getEscrow(ref(0))).rejects.toThrow();
  });

  it('rejects a reference to another contract, another chain or no escrow', async () => {
    const { port } = await reader();
    const other = 'CBKPJ3FD7KN6OMY6LRAP7KYHFVOT5UPLTCRW4CQGBU7NC72JUKGUGD2Q:0';
    await expect(port.getEscrow({ chain: CHAIN, escrowId: other })).rejects.toThrow(TypeError);
    await expect(port.getEscrow({ ...ref(0), chain: 'stellar:pubnet' })).rejects.toThrow(TypeError);
    for (const id of ['', '-1', '1.5', '0x1', String(2n ** 64n)])
      await expect(port.getEscrow(ref(id))).rejects.toThrow(TypeError);
  });
});

describe('canReceive', () => {
  const usdc = (units: bigint) => ({ units, decimals: 7 });

  it('is true up to the room the USDC trustline has left', async () => {
    const { port, state } = await reader();
    state.ledgerEntries[USDC_TRUSTLINE_KEY] = trustline({ balance: 300n, limit: 1_000n });
    expect(await port.canReceive(USER, usdc(700n))).toBe(true);
    expect(await port.canReceive(USER, usdc(701n))).toBe(false);
    // Open offers that buy USDC already hold part of the room.
    state.ledgerEntries[USDC_TRUSTLINE_KEY] = trustline({
      balance: 300n,
      limit: 1_000n,
      buying: 200n,
    });
    expect(await port.canReceive(USER, usdc(500n))).toBe(true);
    expect(await port.canReceive(USER, usdc(501n))).toBe(false);
  });

  it('is false without a USDC trustline or when the issuer has not authorized it', async () => {
    const { port, state } = await reader();
    expect(await port.canReceive(USER, usdc(0n))).toBe(false);
    // 2 = authorized to maintain liabilities only: it cannot receive.
    for (const flags of [0, 2]) {
      state.ledgerEntries[USDC_TRUSTLINE_KEY] = trustline({ flags });
      expect(await port.canReceive(USER, usdc(1n))).toBe(false);
    }
  });

  it('throws when the RPC fails instead of answering false', async () => {
    const { port, state } = await reader();
    state.failNext = 1;
    await expect(port.canReceive(USER, usdc(1n))).rejects.toThrow();
  });

  it('rejects accounts and amounts of another network', async () => {
    const { port } = await reader();
    const address = USER.split(':')[2];
    for (const account of [`stellar:pubnet:${address}`, 'stellar:testnet:nope'] as const)
      await expect(port.canReceive(account, usdc(1n))).rejects.toThrow(TypeError);
    await expect(port.canReceive(USER, { units: 1n, decimals: 6 })).rejects.toThrow(TypeError);
  });
});

describe('poll', () => {
  it('reads what is new once, resumes from the cursor, and then has nothing to do', async () => {
    const cursor = memoryCursor();
    const { port, state } = await reader({ cursor });
    state.pageSize = 3;
    const events: SettlementEvent[] = [];
    const handler = async (event: SettlementEvent) => void events.push(event);
    await port.poll(handler);
    expect(byOrder(events)).toEqual(HISTORY);
    expect(cursor.value).toBe(endOf(LATEST));
    const next = await reader({ cursor });
    await next.port.poll(handler);
    expect(events).toHaveLength(TOTAL);
  });

  it('starts again when the network drops its oldest ledger between the two requests', async () => {
    const { port, state } = await reader();
    state.dropsAfterHealth = 2;
    const events: SettlementEvent[] = [];
    await port.poll(async (event) => void events.push(event));
    expect(byOrder(events)).toEqual(HISTORY);
    expect(state.requests.getHealth).toBe(3);
  });

  it('does not repeat a first read that failed for another reason', async () => {
    const { port, state } = await reader();
    state.pageSize = -1;
    await expect(port.poll(async () => {})).rejects.toThrow('limit must be positive');
    expect(state.requests.getEvents).toBe(1);
  });

  it('does not repeat a first read that failed for another reason while the oldest ledger moved', async () => {
    const { port, state } = await reader();
    state.dropsAfterHealth = 20;
    state.failEvents = () => ({ code: -32603, message: 'request timed out' });
    await expect(port.poll(async () => {})).rejects.toMatchObject({ message: 'request timed out' });
    expect(state.requests.getEvents).toBe(1);
  });

  it('gives up after three first reads outside the ledger range', async () => {
    const { port, state } = await reader();
    state.dropsAfterHealth = 20;
    await expect(port.poll(async () => {})).rejects.toMatchObject({
      message: expect.stringContaining('ledger range'),
    });
    expect(state.requests.getEvents).toBe(3);
  });

  it('does not start again after it is aborted', async () => {
    const { port, state } = await reader();
    const stop = new AbortController();
    state.dropsAfterHealth = 20;
    state.failEvents = () => {
      stop.abort();
      return { code: -32600, message: 'startLedger must be within the ledger range: 2 - 3' };
    };
    await expect(port.poll(async () => {}, { signal: stop.signal })).rejects.toMatchObject({
      message: expect.stringContaining('ledger range'),
    });
    expect(state.requests.getEvents).toBe(1);
  });

  it('reads an escrow at most once, and none whose lock is among the events', async () => {
    const first = await reader();
    await first.port.poll(async () => {});
    expect(first.state.requests.simulateTransaction).toBeUndefined();

    // After the lock of order 0, which has two more events.
    const resumed = await reader({ cursor: memoryCursor(recorded.events[0]!.id) });
    const events: SettlementEvent[] = [];
    await resumed.port.poll(async (event) => void events.push(event));
    expect(events).toHaveLength(TOTAL - 1);
    expect(resumed.state.requests.simulateTransaction).toBe(1);
    const reference = (await resumed.port.getEscrow(ref(0)))!.externalRef;
    expect(events.slice(0, 2).map((e) => e.externalRef)).toEqual([reference, reference]);
  });

  it('rejects when the handler or the RPC fails, and the next run retries that event', async () => {
    const { port, state } = await reader();
    const events: SettlementEvent[] = [];
    let fail = true;
    const handler = async (event: SettlementEvent) => {
      if (events.length === 4 && fail) throw new Error('database down');
      events.push(event);
    };
    await expect(port.poll(handler)).rejects.toThrow('database down');
    fail = false;
    state.failNext = 1;
    await expect(port.poll(handler)).rejects.toThrow();
    await port.poll(handler);
    expect(byOrder(events)).toEqual(HISTORY);
  });

  it('stops between events when it is aborted, and loses none', async () => {
    const { port } = await reader();
    const stop = new AbortController();
    const events: SettlementEvent[] = [];
    await port.poll(
      async (event) => {
        events.push(event);
        if (events.length === 5) stop.abort();
      },
      { signal: stop.signal },
    );
    expect(events).toHaveLength(5);
    await port.poll(async (event) => void events.push(event));
    expect(byOrder(events)).toEqual(HISTORY);
  });

  it('keeps its position until the loss of events was handled', async () => {
    const oldestLedger = recorded.events.at(-1)!.ledger;
    const kept = recorded.events.filter((e) => e.ledger >= oldestLedger).length;
    const old = recorded.events[0]!.id;
    const cursor = memoryCursor(old);
    const reported: unknown[] = [];
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onError = (error: unknown) => {
      reported.push(error);
      throw new Error('logger down');
    };
    const { port } = await reader({ cursor, oldestLedger, onError });
    const events: SettlementEvent[] = [];
    const handler = async (event: SettlementEvent) => void events.push(event);
    const failing = async () => {
      throw new Error('database down');
    };
    await expect(port.poll(handler, { onMissedEvents: failing })).rejects.toThrow('database down');
    expect(cursor.value).toBe(old);
    expect(events).toEqual([]);

    const onMissedEvents = vi.fn(async () => expect(events).toEqual([]));
    await port.poll(handler, { onMissedEvents });
    await port.poll(handler, { onMissedEvents });
    expect(onMissedEvents).toHaveBeenCalledTimes(1);
    // Each failed or accepted loss is reported with its ledgers, even if the callback for errors throws.
    expect(reported).toHaveLength(2);
    for (const gap of reported) {
      expect(gap).toBeInstanceOf(EventHistoryGapError);
      expect(String(gap)).toMatch(/from ledger \d+ to \d+ are lost/);
    }
    expect(logged).toHaveBeenCalledTimes(2);
    logged.mockRestore();
    expect(events).toHaveLength(kept);
  });
});

describe('watch', () => {
  it('emits the recorded history once, in order, with the reference of each order', async () => {
    const { port, watch, errors } = await reader();
    const events: SettlementEvent[] = [];
    watch(async (event) => void events.push(event));
    await vi.waitFor(() => expect(events).toHaveLength(TOTAL));
    await new Promise((resolve) => setTimeout(resolve, 40)); // several more polls
    expect(events).toHaveLength(TOTAL);
    expect(byOrder(events)).toEqual(HISTORY);
    expect(events[0]).toEqual({
      txHash: 'ae39466213d1f3fb374ea6e294d39f0d39a600f19bf0d594cb8dd0fc4c5cc3a9',
      eventIndex: 1,
      escrow: ref(0),
      externalRef: 'f2cf9d1c7104d3a1ce779d285e94303db023f2bb0a18ce811300f5ee9e764b09',
      status: 'escrow_locked',
      at: '2026-12-25T17:19:44.000Z',
    });
    for (const event of events)
      expect(event.externalRef).toBe((await port.getEscrow(event.escrow))?.externalRef);
    expect(new Set(events.map((e) => `${e.txHash}:${e.eventIndex}`)).size).toBe(TOTAL);
    expect(errors).toEqual([]);
  });

  it('reads every page without waiting for the next poll', async () => {
    const { port, state } = await reader({ pollIntervalMs: 60_000 });
    state.pageSize = 3;
    const events: SettlementEvent[] = [];
    cleanups.push(port.watch(async (event) => void events.push(event)));
    await vi.waitFor(() => expect(events).toHaveLength(TOTAL));
    expect(byOrder(events)).toEqual(HISTORY);
  });

  it('retries a rejected event before any later one', async () => {
    const { watch, errors } = await reader();
    const events: SettlementEvent[] = [];
    let failures = 2;
    watch(async (event) => {
      if (events.length === 4 && failures-- > 0) throw new Error('database down');
      events.push(event);
    });
    await vi.waitFor(() => expect(events).toHaveLength(TOTAL));
    expect(byOrder(events)).toEqual(HISTORY);
    expect(errors).toHaveLength(2);
  });

  it('resumes after the last accepted event', async () => {
    const cursor = memoryCursor();
    const first = await reader({ cursor });
    const before: SettlementEvent[] = [];
    const stop = first.watch(async (event) => {
      before.push(event);
      if (before.length === 5) stop();
    });
    await vi.waitFor(() => expect(before).toHaveLength(5));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(before).toHaveLength(5);

    const second = await reader({ cursor });
    const after: SettlementEvent[] = [];
    second.watch(async (event) => void after.push(event));
    await vi.waitFor(() => expect(after).toHaveLength(TOTAL - 5));
    expect(byOrder([...before, ...after])).toEqual(HISTORY);
  });

  it('moves the cursor forward while there are no events, so it stays inside the RPC history', async () => {
    const cursor = memoryCursor(recorded.events.at(-1)!.id);
    const { watch } = await reader({ cursor });
    watch(async () => {});
    await vi.waitFor(() => expect(cursor.value).toBe(endOf(LATEST)));
  });

  it('reports a cursor older than the RPC history and continues with what is left', async () => {
    const oldestLedger = recorded.events.at(-1)!.ledger;
    const kept = recorded.events.filter((e) => e.ledger >= oldestLedger).length;
    const cursor = memoryCursor(recorded.events[0]!.id);
    const { watch, errors } = await reader({ cursor, oldestLedger });
    const events: SettlementEvent[] = [];
    watch(async (event) => void events.push(event));
    await vi.waitFor(() => expect(events).toHaveLength(kept));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(EventHistoryGapError);
    expect(errors[0]).toMatchObject({
      fromLedger: recorded.events[0]!.ledger,
      toLedger: oldestLedger,
    });
  });

  it('keeps watching when the error callback throws', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { watch, state } = await reader({
      onError: () => {
        throw new Error('broken callback');
      },
    });
    state.failNext = 3;
    const events: SettlementEvent[] = [];
    watch(async (event) => void events.push(event));
    await vi.waitFor(() => expect(events).toHaveLength(TOTAL));
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it('continues after a history gap when the error callback throws', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const oldestLedger = recorded.events.at(-1)!.ledger;
    const { watch } = await reader({
      cursor: memoryCursor(recorded.events[0]!.id),
      oldestLedger,
      onError: () => {
        throw new Error('broken callback');
      },
    });
    const events: SettlementEvent[] = [];
    watch(async (event) => void events.push(event));
    await vi.waitFor(() => expect(events.length).toBeGreaterThan(0));
    logged.mockRestore();
  });

  it('recovers when the RPC fails for a while', async () => {
    const { watch, errors, state } = await reader();
    state.failNext = 3;
    const events: SettlementEvent[] = [];
    watch(async (event) => void events.push(event));
    await vi.waitFor(() => expect(events).toHaveLength(TOTAL));
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e instanceof EventHistoryGapError)).toBe(false);
  });

  it('does not emit an event whose escrow the RPC node does not have yet', async () => {
    // The lock names the order by itself, and later events need its escrow.
    const { watch, errors, state } = await reader({ cursor: memoryCursor(recorded.events[0]!.id) });
    state.orders = {};
    const events: SettlementEvent[] = [];
    watch(async (event) => void events.push(event));
    await vi.waitFor(() => expect(errors.length).toBeGreaterThan(0));
    expect(events).toEqual([]);
    state.orders = recorded.orders;
    await vi.waitFor(() => expect(events).toHaveLength(TOTAL - 1));
  });

  it('decodes deferred payout and retry events, adding no status of their own', async () => {
    const last = recorded.events.at(-1)!;
    const ledger = last.ledger + 1;
    const prefix = String(BigInt(ledger) << 32n).padStart(19, '0');
    const rawEvent = (
      index: number,
      name: 'payout_deferred' | 'payout_retried',
      kind: 'Reward' | 'Insurance',
      recipient: string,
      amount: bigint,
    ) => ({
      type: 'contract',
      ledger,
      ledgerClosedAt: '2026-12-25T18:00:00Z',
      contractId: recorded.contractId,
      id: `${prefix}-${String(index).padStart(10, '0')}`,
      operationIndex: 0,
      transactionIndex: 0,
      txHash: `${name}-${index}`.padEnd(64, '0'),
      topic: [
        xdr.ScVal.scvSymbol(name).toXDR('base64'),
        nativeToScVal(0n, { type: 'u64' }).toXDR('base64'),
      ],
      value: deferredValue({ kind, recipient, amount }),
    });
    const { port, state } = await reader({
      cursor: memoryCursor(last.id),
    });
    state.events = [
      rawEvent(0, 'payout_deferred', 'Reward', MERCHANT, 450_000n),
      rawEvent(1, 'payout_retried', 'Reward', MERCHANT, 450_000n),
      rawEvent(2, 'payout_deferred', 'Insurance', USER, 30_000n),
    ];
    const events: SettlementEvent[] = [];
    await port.poll(async (event) => void events.push(event));
    expect(events).toEqual([
      expect.objectContaining({
        txHash: 'payout_deferred-0'.padEnd(64, '0'),
        eventIndex: 0,
        escrow: ref(0),
        status: 'released',
        payout: {
          outcome: 'deferred',
          kind: 'reward',
          recipient: MERCHANT,
          amount: { units: 450_000n, decimals: 7 },
        },
      }),
      expect.objectContaining({
        eventIndex: 1,
        payout: {
          outcome: 'paid',
          kind: 'reward',
          recipient: MERCHANT,
          amount: { units: 450_000n, decimals: 7 },
        },
      }),
      expect.objectContaining({
        eventIndex: 2,
        payout: {
          outcome: 'deferred',
          kind: 'insurance',
          recipient: USER,
          amount: { units: 30_000n, decimals: 7 },
        },
      }),
    ]);
  });
});
