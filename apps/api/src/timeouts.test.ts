import { TransactionUnknownError } from '@kalea/settlement';
import { SEEDED } from './test-helpers.js';
import { PGlite } from '@electric-sql/pglite';
import { DEMO_INTEGRATORS, DEMO_MERCHANTS, type Order, type OrderStatus } from '@kalea/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Database, Sql } from './persistence/database.js';
import { createMemoryPersistence } from './persistence/memory.js';
import { createPostgresPersistence } from './persistence/postgres.js';
import {
  CLAIM_LEASE_MS,
  MAX_SUBMISSIONS,
  createPgTimeoutClaimStore,
  MAX_ESCROW_LOOKUPS,
  runOrderTimeouts,
  type TimeoutActionPort,
  type TimeoutClaimStore,
} from './timeouts.js';

const T0 = Date.parse('2026-12-26T12:00:00.000Z');
const LOCK_TIMEOUT_SECS = 300;
const iso = (ms: number) => new Date(ms).toISOString();

function makeOrder(id: string, status: OrderStatus, overrides: Partial<Order> = {}): Order {
  return {
    id,
    quoteId: `q_${id}`,
    integratorId: 'int_wallet',
    endUserRef: `user_${id}`,
    merchantId: 'mer_andes',
    chain: 'stellar:testnet',
    side: 'buy',
    country: 'BO',
    fiatCurrency: 'BOB',
    rail: 'qr_simple',
    fiatAmount: 960,
    usdcAmount: 100,
    rate: 9.6,
    breakdown: {
      midRate: 9.6,
      merchantRewardUsdc: 1.5,
      insuranceUsdc: 0.1,
      escrowUsdc: 101.6,
      recipientUsdc: 100,
      integratorFeeUsdc: 0.3,
    },
    paymentTimeoutSecs: 600,
    confirmationTimeoutSecs: 1200,
    paymentDeadline: status === 'created' ? null : iso(T0 + 600_000),
    escrowId: status === 'created' ? null : `escrow_${id}`,
    status,
    createdAt: iso(T0),
    updatedAt: iso(T0),
    ...overrides,
  };
}

const memory = () =>
  createMemoryPersistence({
    integrators: DEMO_INTEGRATORS,
    merchants: DEMO_MERCHANTS,
    integratorKeys: [],
    merchantAccounts: [],
  });

function claimStore(): TimeoutClaimStore {
  const claimed = new Set<string>();
  return {
    async claim(key) {
      if (claimed.has(key)) return null;
      claimed.add(key);
      return key;
    },
    async release(key) {
      claimed.delete(key);
    },
  };
}

const actions = () => ({
  handles: vi.fn<TimeoutActionPort['handles']>(() => true),
  submitExpire: vi.fn<TimeoutActionPort['submitExpire']>(async () => {}),
  submitDispute: vi.fn<TimeoutActionPort['submitDispute']>(async () => {}),
});

const databases: PGlite[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
});

async function postgres() {
  const raw = new PGlite();
  databases.push(raw);
  const toSql = (client: Pick<PGlite, 'query'>): Sql => ({
    query: (text, params) => client.query<any>(text, params),
  });
  const db: Database = {
    ...toSql(raw),
    transaction: (work) => raw.transaction((tx) => work(toSql(tx as unknown as PGlite))) as any,
    close: async () => {},
  };
  const persistence = await createPostgresPersistence(db);
  return { db, persistence };
}

describe('runOrderTimeouts', () => {
  const run = (
    persistence: ReturnType<typeof memory>,
    now: number,
    settlement?: { actions: TimeoutActionPort; claims: TimeoutClaimStore },
    report?: (problem: { orderId: string; error: unknown }) => void,
  ) =>
    runOrderTimeouts({
      persistence,
      lockTimeoutSecs: LOCK_TIMEOUT_SECS,
      now: () => now,
      ...(settlement ? { settlement } : {}),
      ...(report ? { report } : {}),
    });

  it('expires a created order past lock_timeout and releases its capacity and fee', async () => {
    const persistence = memory();
    await persistence.orders.save(makeOrder('ord_c', 'created'), SEEDED);

    expect((await run(persistence, T0 + 299_999)).expiredCreated).toEqual([]);
    expect((await run(persistence, T0 + 300_000)).expiredCreated).toEqual(['ord_c']);

    expect(await persistence.orders.get('ord_c')).toMatchObject({
      status: 'expired',
      updatedAt: iso(T0 + 300_000),
    });
    expect((await persistence.history.ofOrder('ord_c'))[1]).toMatchObject({
      from: 'created',
      to: 'expired',
      actor: 'system',
      reason: 'lock_timeout',
    });
    expect(await persistence.orders.committedUsdc('mer_andes')).toBe(0);
    expect(await persistence.orders.reservedFeesUsdc('int_wallet')).toBe(0);
  });

  it('submits expire from the payment deadline of the order', async () => {
    const persistence = memory();
    await persistence.orders.save(
      makeOrder('ord_e', 'escrow_locked', { paymentDeadline: iso(T0 + 100_000) }),
      SEEDED,
    );
    const port = actions();
    const settlement = { actions: port, claims: claimStore() };

    await run(persistence, T0 + 99_999, settlement);
    expect(port.submitExpire).not.toHaveBeenCalled();
    expect((await run(persistence, T0 + 100_000, settlement)).expireSubmitted).toEqual(['ord_e']);
    expect((await run(persistence, T0 + 100_000, settlement)).expireSubmitted).toEqual([]);
    expect(port.submitExpire).toHaveBeenCalledTimes(1);
  });

  it('submits dispute after the confirmation timeout of the order', async () => {
    const persistence = memory();
    await persistence.orders.save(
      makeOrder('ord_f', 'fiat_sent', { confirmationTimeoutSecs: 60 }),
      SEEDED,
    );
    const port = actions();
    const settlement = { actions: port, claims: claimStore() };

    await run(persistence, T0 + 59_999, settlement);
    expect(port.submitDispute).not.toHaveBeenCalled();
    expect((await run(persistence, T0 + 60_000, settlement)).disputeSubmitted).toEqual(['ord_f']);
  });

  it('claims nothing while there is nothing to submit with', async () => {
    const persistence = memory();
    await persistence.orders.save(makeOrder('ord_e', 'escrow_locked'), SEEDED);
    await persistence.orders.save(makeOrder('ord_f', 'fiat_sent'), SEEDED);

    expect(await run(persistence, T0 + 3_600_000)).toEqual({
      expiredCreated: [],
      expireSubmitted: [],
      disputeSubmitted: [],
      failed: [],
    });

    const port = actions();
    const later = await run(persistence, T0 + 3_600_000, { actions: port, claims: claimStore() });
    expect(later.expireSubmitted).toEqual(['ord_e']);
    expect(later.disputeSubmitted).toEqual(['ord_f']);
  });

  it('continues after an order that fails, reports it and retries it', async () => {
    const persistence = memory();
    await persistence.orders.save(makeOrder('ord_bad', 'escrow_locked'), SEEDED);
    await persistence.orders.save(makeOrder('ord_good', 'escrow_locked'), SEEDED);
    const port = actions();
    port.submitExpire.mockRejectedValueOnce(new Error('rpc down'));
    const report = vi.fn();
    const settlement = { actions: port, claims: claimStore() };

    const first = await run(persistence, T0 + 600_000, settlement, report);
    expect(first.failed).toEqual(['ord_bad']);
    expect(first.expireSubmitted).toEqual(['ord_good']);
    expect(report).toHaveBeenCalledWith({ orderId: 'ord_bad', error: expect.any(Error) });

    const second = await run(persistence, T0 + 600_000, settlement, report);
    expect(second.expireSubmitted).toEqual(['ord_bad']);
  });

  it('keeps the claim of a submission that may have run', async () => {
    const persistence = memory();
    await persistence.orders.save(makeOrder('ord_e', 'escrow_locked'), SEEDED);
    const port = actions();
    port.submitExpire.mockRejectedValueOnce(new TransactionUnknownError('ab'.repeat(32)));
    const settlement = { actions: port, claims: claimStore() };

    expect((await run(persistence, T0 + 600_000, settlement, vi.fn())).failed).toEqual(['ord_e']);
    await run(persistence, T0 + 600_000, settlement);
    expect(port.submitExpire).toHaveBeenCalledTimes(1);
  });

  it('claims and submits nothing for an order without an escrow it handles', async () => {
    const persistence = memory();
    await persistence.orders.save(makeOrder('ord_e', 'escrow_locked'), SEEDED);
    const port = actions();
    port.handles.mockReturnValue(false);
    const claims = claimStore();
    const claim = vi.spyOn(claims, 'claim');

    await run(persistence, T0 + 600_000, { actions: port, claims });
    expect(claim).not.toHaveBeenCalled();
    expect(port.submitExpire).not.toHaveBeenCalled();
  });

  it('submits a limited number of actions in one pass, and the rest in the next', async () => {
    const persistence = memory();
    const ids = Array.from({ length: MAX_SUBMISSIONS + 1 }, (_, i) => `ord_${i}`);
    for (const id of ids) await persistence.orders.save(makeOrder(id, 'escrow_locked'), SEEDED);
    const port = actions();
    const settlement = { actions: port, claims: claimStore() };

    await run(persistence, T0 + 600_000, settlement);
    expect(port.submitExpire).toHaveBeenCalledTimes(MAX_SUBMISSIONS);
    await run(persistence, T0 + 600_000, settlement);
    expect(port.submitExpire).toHaveBeenCalledTimes(ids.length);
  });

  it('submits once when two passes overlap', async () => {
    const persistence = memory();
    await persistence.orders.save(makeOrder('ord_c', 'created'), SEEDED);
    await persistence.orders.save(makeOrder('ord_e', 'escrow_locked'), SEEDED);
    const port = actions();
    const settlement = { actions: port, claims: claimStore() };

    const [a, b] = await Promise.all([
      run(persistence, T0 + 600_000, settlement),
      run(persistence, T0 + 600_000, settlement),
    ]);

    expect([...a.expiredCreated, ...b.expiredCreated]).toEqual(['ord_c']);
    expect([...a.expireSubmitted, ...b.expireSubmitted]).toEqual(['ord_e']);
    expect(port.submitExpire).toHaveBeenCalledTimes(1);
  });

  it('reads only the open orders, of every network', async () => {
    const persistence = memory();
    await persistence.orders.save(makeOrder('ord_s', 'created'), SEEDED);
    await persistence.orders.save(
      makeOrder('ord_o', 'created', { chain: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1' }),
      SEEDED,
    );
    const byMerchant = vi.spyOn(persistence.orders, 'byMerchant');

    const result = await run(persistence, T0 + 300_000);
    expect(result.expiredCreated.sort()).toEqual(['ord_o', 'ord_s']);
    expect(byMerchant).not.toHaveBeenCalled();
  });

  it('opens no transaction for a created order that is not due', async () => {
    const persistence = memory();
    await persistence.orders.save(makeOrder('ord_c', 'created'), SEEDED);
    const transaction = vi.spyOn(persistence, 'transaction');

    await run(persistence, T0 + 299_999);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('does not report as expired an order whose commit fails', async () => {
    const persistence = memory();
    await persistence.orders.save(makeOrder('ord_c', 'created'), SEEDED);
    const transaction = persistence.transaction.bind(persistence);
    vi.spyOn(persistence, 'transaction').mockImplementation(async (work) => {
      await transaction(work);
      throw new Error('commit failed');
    });

    const result = await run(persistence, T0 + 300_000, undefined, vi.fn());
    expect(result.expiredCreated).toEqual([]);
    expect(result.failed).toEqual(['ord_c']);
  });

  it('reports a locked order that has no payment deadline', async () => {
    const persistence = memory();
    await persistence.orders.save(
      makeOrder('ord_n', 'escrow_locked', { paymentDeadline: null }),
      SEEDED,
    );
    const port = actions();
    const report = vi.fn();

    const settlement = { actions: port, claims: claimStore() };
    const result = await run(persistence, T0 + 3_600_000, settlement, report);
    expect(report).toHaveBeenCalledWith({ orderId: 'ord_n', error: expect.any(Error) });
    expect(port.submitExpire).not.toHaveBeenCalled();
    // It cannot be retried into success, so it does not fail every pass.
    expect(result.failed).toEqual([]);
  });

  it('submits again only after the lease, while the order has not followed the event', async () => {
    const persistence = memory();
    await persistence.orders.save(makeOrder('ord_e', 'escrow_locked'), SEEDED);
    const { db } = await postgres();
    const port = actions();
    let now = T0 + 600_000;
    const settlement = { actions: port, claims: createPgTimeoutClaimStore(db, () => now) };

    await run(persistence, now, settlement);
    now += CLAIM_LEASE_MS;
    await run(persistence, now, settlement);
    expect(port.submitExpire).toHaveBeenCalledTimes(1);

    now += 1;
    await run(persistence, now, settlement);
    expect(port.submitExpire).toHaveBeenCalledTimes(2);
  }, 30_000);
});

describe('PostgreSQL claims', () => {
  it('keeps a claim for its lease, so a stopped pass does not lose the action', async () => {
    const { db } = await postgres();
    let now = T0;
    const first = createPgTimeoutClaimStore(db, () => now);
    const second = createPgTimeoutClaimStore(db, () => now);

    expect(await first.claim('a')).toBeTruthy();
    expect(await second.claim('a')).toBeNull();
    now = T0 + CLAIM_LEASE_MS;
    expect(await second.claim('a')).toBeNull();
    now = T0 + CLAIM_LEASE_MS + 1;
    const taken = await second.claim('a');
    expect(taken).toBeTruthy();
    expect(await first.claim('a')).toBeNull();

    // A pass that outlived its lease cannot release the claim of the next one.
    await first.release('a', new Date(T0).toISOString());
    expect(await first.claim('a')).toBeNull();

    await second.release('a', taken!);
    expect(await first.claim('a')).toBeTruthy();
  }, 30_000);

  it('expires and submits over a real schema', async () => {
    const { db, persistence } = await postgres();
    await persistence.seed({
      integrators: DEMO_INTEGRATORS,
      merchants: DEMO_MERCHANTS,
      integratorKeys: [],
      merchantAccounts: [],
    });
    await persistence.orders.save(makeOrder('ord_c', 'created'), SEEDED);
    await persistence.orders.save(makeOrder('ord_e', 'escrow_locked'), SEEDED);

    const result = await runOrderTimeouts({
      persistence,
      lockTimeoutSecs: LOCK_TIMEOUT_SECS,
      now: () => T0 + 600_000,
      settlement: { actions: actions(), claims: createPgTimeoutClaimStore(db, () => T0) },
    });

    expect(result.expiredCreated).toEqual(['ord_c']);
    expect(result.expireSubmitted).toEqual(['ord_e']);
  }, 30_000);
});

describe('created orders that can have an escrow', () => {
  const accounts = {
    endUserAccount:
      'stellar:testnet:GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ' as const,
    merchantAccount:
      'stellar:testnet:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' as const,
  };
  const due = T0 + LOCK_TIMEOUT_SECS * 1000;
  const found = (escrowId: string, status = 'escrow_locked') => ({
    ref: { chain: 'stellar:testnet', escrowId },
    status,
  });
  const lookup = (answer: () => Promise<unknown> = async () => null) => ({
    chain: 'stellar:testnet' as const,
    findEscrow: vi.fn(answer) as any,
  });
  const run = async (
    orders: Order[],
    escrows: { lookup: ReturnType<typeof lookup>; eventsRead: boolean },
  ) => {
    const persistence = memory();
    for (const order of orders) await persistence.orders.save(order, SEEDED);
    const problems: string[] = [];
    const result = await runOrderTimeouts({
      persistence,
      lockTimeoutSecs: LOCK_TIMEOUT_SECS,
      escrows,
      now: () => due,
      report: ({ orderId }) => problems.push(orderId),
    });
    const statusOf = async (id: string) => (await persistence.orders.get(id))?.status;
    return { result, problems, statusOf };
  };
  const order = (id: string, overrides: Partial<Order> = {}) =>
    makeOrder(id, 'created', { ...accounts, ...overrides });

  it('keeps an order whose escrow exists, and reports it', async () => {
    const chain = lookup(async () => found('CC:1'));
    const { result, problems, statusOf } = await run([order('a')], {
      lookup: chain,
      eventsRead: true,
    });
    expect(await statusOf('a')).toBe('created');
    expect(problems).toEqual(['a']);
    expect(result).toMatchObject({ expiredCreated: [], failed: [] });
    expect(chain.findEscrow).toHaveBeenCalledWith(
      accounts.merchantAccount,
      expect.stringMatching(/^[0-9a-f]{64}$/),
    );
  });

  it.each(['expired', 'cancelled'])(
    'expires an order whose escrow is %s, which holds no funds',
    async (status) => {
      const { result, statusOf } = await run([order('a')], {
        lookup: lookup(async () => found('CC:1', status)),
        eventsRead: true,
      });
      expect(await statusOf('a')).toBe('expired');
      expect(result).toMatchObject({ expiredCreated: ['a'], failed: [] });
    },
  );

  it('expires an order without an escrow, or whose escrow was rejected', async () => {
    const none = await run([order('a')], { lookup: lookup(), eventsRead: true });
    expect(await none.statusOf('a')).toBe('expired');

    const rejected = await run([order('b', { rejectedEscrowId: 'CC:1' })], {
      lookup: lookup(async () => found('CC:1')),
      eventsRead: true,
    });
    expect(await rejected.statusOf('b')).toBe('expired');
  });

  it('keeps an order while the network cannot be read, and fails it', async () => {
    const { result, statusOf } = await run([order('a')], {
      lookup: lookup(async () => {
        throw new Error('RPC down');
      }),
      eventsRead: true,
    });
    expect(await statusOf('a')).toBe('created');
    expect(result.failed).toEqual(['a']);
  });

  it('expires nothing on that network while its events were not read', async () => {
    const chain = lookup();
    const { statusOf } = await run(
      [order('a'), order('b', { chain: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1' })],
      {
        lookup: chain,
        eventsRead: false,
      },
    );
    expect(await statusOf('a')).toBe('created');
    // Another network has no events to wait for.
    expect(await statusOf('b')).toBe('expired');
    expect(chain.findEscrow).not.toHaveBeenCalled();
  });

  it('expires an order without accounts without looking it up', async () => {
    const chain = lookup(async () => found('CC:1'));
    const { statusOf } = await run([makeOrder('a', 'created')], {
      lookup: chain,
      eventsRead: true,
    });
    expect(await statusOf('a')).toBe('expired');
    expect(chain.findEscrow).not.toHaveBeenCalled();
  });

  it('looks up a limited number of orders in one pass', async () => {
    const chain = lookup();
    const orders = Array.from({ length: MAX_ESCROW_LOOKUPS + 2 }, (_, i) => order(`o${i}`));
    const { result } = await run(orders, { lookup: chain, eventsRead: true });
    expect(chain.findEscrow).toHaveBeenCalledTimes(MAX_ESCROW_LOOKUPS);
    expect(result.expiredCreated).toHaveLength(MAX_ESCROW_LOOKUPS);
  });
});
