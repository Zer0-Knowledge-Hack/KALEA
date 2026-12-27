import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it, vi } from 'vitest';
import { DEMO_INTEGRATORS, DEMO_MERCHANTS, type Order, type OrderStatus } from '@kalea/shared';
import {
  DEFAULT_CONFIRMATION_TIMEOUT_SECONDS,
  DEFAULT_LOCK_TIMEOUT_SECONDS,
  DEFAULT_PAYMENT_TIMEOUT_SECONDS,
  positiveIntEnv,
} from './env.js';
import type { Database, Sql } from './persistence/database.js';
import { createMemoryPersistence } from './persistence/memory.js';
import { createPostgresPersistence } from './persistence/postgres.js';
import {
  createPgTimeoutClaimStore,
  noopTimeoutActions,
  runOrderTimeouts,
  type RunWithLock,
  type TimeoutActionPort,
  type TimeoutClaimStore,
  type TimeoutConfig,
} from './timeouts.js';

const BASE_TIME = Date.parse('2026-12-26T12:00:00.000Z');
const CONFIG: TimeoutConfig = {
  lockTimeoutSeconds: DEFAULT_LOCK_TIMEOUT_SECONDS,
  paymentTimeoutSeconds: DEFAULT_PAYMENT_TIMEOUT_SECONDS,
  confirmationTimeoutSeconds: DEFAULT_CONFIRMATION_TIMEOUT_SECONDS,
};

function makeOrder(
  id: string,
  status: OrderStatus,
  overrides: { createdAt?: string; updatedAt?: string } = {},
): Order {
  const createdAt = overrides.createdAt ?? new Date(BASE_TIME).toISOString();
  const updatedAt = overrides.updatedAt ?? createdAt;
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
    escrowId: status === 'created' ? null : `sim_escrow_${id}`,
    status,
    createdAt,
    updatedAt,
  };
}

function makeMemoryPersistence() {
  return createMemoryPersistence({
    integrators: DEMO_INTEGRATORS,
    merchants: DEMO_MERCHANTS,
    integratorKeys: [],
    merchantAccounts: [],
  });
}

function makeSharedLock(): RunWithLock {
  const held = new Set<string>();
  return async (key, work) => {
    if (held.has(key)) return { acquired: false };
    held.add(key);
    try {
      return { acquired: true, value: await work() };
    } finally {
      held.delete(key);
    }
  };
}

function makeSharedClaims(): TimeoutClaimStore {
  const claimed = new Set<string>();
  return {
    async claim(key) {
      if (claimed.has(key)) return false;
      claimed.add(key);
      return true;
    },
    async release(key) {
      claimed.delete(key);
    },
  };
}

describe('timeout env validation', () => {
  it('uses documented testnet defaults when unset or blank', () => {
    expect(DEFAULT_LOCK_TIMEOUT_SECONDS).toBe(300);
    expect(DEFAULT_PAYMENT_TIMEOUT_SECONDS).toBe(300);
    expect(DEFAULT_CONFIRMATION_TIMEOUT_SECONDS).toBe(900);
    expect(positiveIntEnv('LOCK_TIMEOUT_SECONDS', undefined, 300)).toBe(300);
    expect(positiveIntEnv('PAYMENT_TIMEOUT_SECONDS', '   ', 300)).toBe(300);
    expect(positiveIntEnv('CONFIRMATION_TIMEOUT_SECONDS', '600', 900)).toBe(600);
  });

  it('rejects zero, negative, fractional, and non-numeric values', () => {
    for (const bad of ['0', '-5', '12.5', '300.0', '1e3', 'abc']) {
      expect(() => positiveIntEnv('LOCK_TIMEOUT_SECONDS', bad, 300)).toThrow(
        'LOCK_TIMEOUT_SECONDS: expected a positive integer (seconds)',
      );
    }
  });
});

describe('runOrderTimeouts', () => {
  it('expires created orders past lock_timeout and releases reserved capacity and fee', async () => {
    const persistence = makeMemoryPersistence();
    const order = makeOrder('ord_lock', 'created');
    await persistence.orders.save(order);

    expect(await persistence.orders.committedUsdc('mer_andes')).toBe(101.6);
    expect(await persistence.orders.reservedFeesUsdc('int_wallet')).toBe(0.3);

    const actions: TimeoutActionPort = {
      submitExpire: vi.fn(async () => {}),
      submitDispute: vi.fn(async () => {}),
    };

    const result = await runOrderTimeouts({
      persistence,
      config: CONFIG,
      actions,
      now: () => BASE_TIME + CONFIG.lockTimeoutSeconds * 1000,
    });

    expect(result.expiredCreated).toEqual(['ord_lock']);
    expect(result.expireSubmitted).toEqual([]);
    expect(result.disputeSubmitted).toEqual([]);
    expect(actions.submitExpire).not.toHaveBeenCalled();
    expect(actions.submitDispute).not.toHaveBeenCalled();

    const updated = await persistence.orders.get('ord_lock');
    expect(updated?.status).toBe('expired');
    expect(updated?.updatedAt).toBe(new Date(BASE_TIME + 300_000).toISOString());
    expect(await persistence.orders.committedUsdc('mer_andes')).toBe(0);
    expect(await persistence.orders.reservedFeesUsdc('int_wallet')).toBe(0);
  });

  it('calls submitExpire for escrow_locked orders past payment_timeout', async () => {
    const persistence = makeMemoryPersistence();
    const lockedAt = new Date(BASE_TIME).toISOString();
    const order = makeOrder('ord_pay', 'escrow_locked', { updatedAt: lockedAt });
    await persistence.orders.save(order);

    const submitExpire = vi.fn(async () => {});
    const submitDispute = vi.fn(async () => {});

    const result = await runOrderTimeouts({
      persistence,
      config: CONFIG,
      actions: { submitExpire, submitDispute },
      now: () => BASE_TIME + CONFIG.paymentTimeoutSeconds * 1000,
    });

    expect(result.expiredCreated).toEqual([]);
    expect(result.expireSubmitted).toEqual(['ord_pay']);
    expect(result.disputeSubmitted).toEqual([]);
    expect(submitExpire).toHaveBeenCalledTimes(1);
    expect(submitExpire).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord_pay' }));
    expect(submitDispute).not.toHaveBeenCalled();
  });

  it('calls submitDispute for fiat_sent orders past confirmation_timeout', async () => {
    const persistence = makeMemoryPersistence();
    const sentAt = new Date(BASE_TIME).toISOString();
    const order = makeOrder('ord_confirm', 'fiat_sent', { updatedAt: sentAt });
    await persistence.orders.save(order);

    const submitExpire = vi.fn(async () => {});
    const submitDispute = vi.fn(async () => {});

    const result = await runOrderTimeouts({
      persistence,
      config: CONFIG,
      actions: { submitExpire, submitDispute },
      now: () => BASE_TIME + CONFIG.confirmationTimeoutSeconds * 1000,
    });

    expect(result.expiredCreated).toEqual([]);
    expect(result.expireSubmitted).toEqual([]);
    expect(result.disputeSubmitted).toEqual(['ord_confirm']);
    expect(submitDispute).toHaveBeenCalledTimes(1);
    expect(submitDispute).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord_confirm' }));
    expect(submitExpire).not.toHaveBeenCalled();
  });

  it('leaves orders that have not yet reached their timeout untouched', async () => {
    const persistence = makeMemoryPersistence();
    await persistence.orders.save(makeOrder('ord_c', 'created'));
    await persistence.orders.save(makeOrder('ord_e', 'escrow_locked'));
    await persistence.orders.save(makeOrder('ord_f', 'fiat_sent'));

    const actions: TimeoutActionPort = {
      submitExpire: vi.fn(async () => {}),
      submitDispute: vi.fn(async () => {}),
    };

    const result = await runOrderTimeouts({
      persistence,
      config: CONFIG,
      actions,
      now: () => BASE_TIME + CONFIG.lockTimeoutSeconds * 1000 - 1,
    });

    expect(result).toEqual({
      expiredCreated: [],
      expireSubmitted: [],
      disputeSubmitted: [],
      skipped: [],
    });
    expect((await persistence.orders.get('ord_c'))?.status).toBe('created');
    expect((await persistence.orders.get('ord_e'))?.status).toBe('escrow_locked');
    expect((await persistence.orders.get('ord_f'))?.status).toBe('fiat_sent');
    expect(actions.submitExpire).not.toHaveBeenCalled();
    expect(actions.submitDispute).not.toHaveBeenCalled();
  });

  it('is idempotent across repeated sequential runs', async () => {
    const persistence = makeMemoryPersistence();
    await persistence.orders.save(makeOrder('ord_c', 'created'));
    await persistence.orders.save(makeOrder('ord_e', 'escrow_locked'));
    await persistence.orders.save(makeOrder('ord_f', 'fiat_sent'));

    const actions: TimeoutActionPort = {
      submitExpire: vi.fn(async () => {}),
      submitDispute: vi.fn(async () => {}),
    };
    const now = () => BASE_TIME + CONFIG.confirmationTimeoutSeconds * 1000;

    const first = await runOrderTimeouts({ persistence, config: CONFIG, actions, now });
    const second = await runOrderTimeouts({ persistence, config: CONFIG, actions, now });

    expect(first.expiredCreated).toEqual(['ord_c']);
    expect(first.expireSubmitted).toEqual(['ord_e']);
    expect(first.disputeSubmitted).toEqual(['ord_f']);

    expect(second.expiredCreated).toEqual([]);
    expect(second.expireSubmitted).toEqual([]);
    expect(second.disputeSubmitted).toEqual([]);
    expect(actions.submitExpire).toHaveBeenCalledTimes(1);
    expect(actions.submitDispute).toHaveBeenCalledTimes(1);
  });

  it('prevents duplicate actions when two instances run concurrently', async () => {
    const persistence = makeMemoryPersistence();
    await persistence.orders.save(makeOrder('ord_c', 'created'));
    await persistence.orders.save(makeOrder('ord_e', 'escrow_locked'));
    await persistence.orders.save(makeOrder('ord_f', 'fiat_sent'));

    const sharedLock = makeSharedLock();
    const sharedClaims = makeSharedClaims();
    const actions: TimeoutActionPort = {
      submitExpire: vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 10));
      }),
      submitDispute: vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 10));
      }),
    };
    const now = () => BASE_TIME + CONFIG.confirmationTimeoutSeconds * 1000;

    const [a, b] = await Promise.all([
      runOrderTimeouts({
        persistence,
        config: CONFIG,
        actions,
        now,
        withLock: sharedLock,
        claims: sharedClaims,
      }),
      runOrderTimeouts({
        persistence,
        config: CONFIG,
        actions,
        now,
        withLock: sharedLock,
        claims: sharedClaims,
      }),
    ]);

    expect([...a.expiredCreated, ...b.expiredCreated]).toEqual(['ord_c']);
    expect([...a.expireSubmitted, ...b.expireSubmitted]).toEqual(['ord_e']);
    expect([...a.disputeSubmitted, ...b.disputeSubmitted]).toEqual(['ord_f']);
    expect(actions.submitExpire).toHaveBeenCalledTimes(1);
    expect(actions.submitDispute).toHaveBeenCalledTimes(1);
  });

  it('supports default no-op actions safely and releases claim on transient failure', async () => {
    const persistence = makeMemoryPersistence();
    await persistence.orders.save(makeOrder('ord_e', 'escrow_locked'));

    // Default no-op path
    const noopRun = await runOrderTimeouts({
      persistence,
      config: CONFIG,
      actions: noopTimeoutActions,
      now: () => BASE_TIME + CONFIG.paymentTimeoutSeconds * 1000,
    });
    expect(noopRun.expireSubmitted).toEqual(['ord_e']);

    // Separate order verifies failed submission releases claim for retry
    const retryPersistence = makeMemoryPersistence();
    await retryPersistence.orders.save(makeOrder('ord_retry', 'escrow_locked'));

    const submitExpire = vi
      .fn(async () => {})
      .mockRejectedValueOnce(new Error('rpc down'))
      .mockResolvedValueOnce(undefined);

    const now = () => BASE_TIME + CONFIG.paymentTimeoutSeconds * 1000;
    await expect(
      runOrderTimeouts({
        persistence: retryPersistence,
        config: CONFIG,
        actions: { submitExpire, submitDispute: async () => {} },
        now,
      }),
    ).rejects.toThrow('rpc down');

    const retry = await runOrderTimeouts({
      persistence: retryPersistence,
      config: CONFIG,
      actions: { submitExpire, submitDispute: async () => {} },
      now,
    });
    expect(retry.expireSubmitted).toEqual(['ord_retry']);
    expect(submitExpire).toHaveBeenCalledTimes(2);
  });

  it('persists claims in PostgreSQL across separate instances/restarts and releases on failure', async () => {
    const raw = new PGlite();
    const toSql = (client: Pick<PGlite, 'query'>): Sql => ({
      query: (text, params) => client.query<any>(text, params),
    });
    const db: Database = {
      ...toSql(raw),
      transaction: (work) => raw.transaction((tx) => work(toSql(tx as unknown as PGlite))) as any,
      close: async () => raw.close(),
    };
    try {
      // Simulate two independent instances/restarts with separate Persistence wrappers over the same DB.
      const instanceA = await createPostgresPersistence(db);
      const instanceB = await createPostgresPersistence(db);
      await instanceA.seed({
        integrators: DEMO_INTEGRATORS,
        merchants: DEMO_MERCHANTS,
        integratorKeys: [],
        merchantAccounts: [],
      });
      await instanceA.orders.save(makeOrder('ord_pg_c', 'created'));
      await instanceA.orders.save(makeOrder('ord_pg_e', 'escrow_locked'));
      await instanceA.orders.save(makeOrder('ord_pg_f', 'fiat_sent'));
      await instanceA.orders.save(makeOrder('ord_pg_retry', 'escrow_locked'));

      const now = () => BASE_TIME + CONFIG.confirmationTimeoutSeconds * 1000;
      const submitExpire = vi.fn(async () => {});
      const submitDispute = vi.fn(async () => {});

      // Instance A runs first
      const first = await runOrderTimeouts({
        persistence: instanceA,
        config: CONFIG,
        actions: { submitExpire, submitDispute },
        now,
        claims: createPgTimeoutClaimStore(db, now),
      });
      expect(first.expiredCreated).toEqual(['ord_pg_c']);
      expect(first.expireSubmitted).toEqual(expect.arrayContaining(['ord_pg_e', 'ord_pg_retry']));
      expect(first.disputeSubmitted).toEqual(['ord_pg_f']);

      // Instance B (separate Persistence wrapper, fresh in-memory state) runs later
      const second = await runOrderTimeouts({
        persistence: instanceB,
        config: CONFIG,
        actions: { submitExpire, submitDispute },
        now,
        claims: createPgTimeoutClaimStore(db, now),
      });
      expect(second.expiredCreated).toEqual([]);
      expect(second.expireSubmitted).toEqual([]);
      expect(second.disputeSubmitted).toEqual([]);
      expect(submitExpire).toHaveBeenCalledTimes(2);
      expect(submitDispute).toHaveBeenCalledTimes(1);

      // Verify release() deletes the durable claim so a failed action can be retried by another instance
      const claimStore = createPgTimeoutClaimStore(db, now);
      await claimStore.release('kalea:order-timeout:ord_pg_retry:expire');
      const third = await runOrderTimeouts({
        persistence: instanceB,
        config: CONFIG,
        actions: { submitExpire, submitDispute },
        now,
        claims: claimStore,
      });
      expect(third.expireSubmitted).toEqual(['ord_pg_retry']);
      expect(submitExpire).toHaveBeenCalledTimes(3);
    } finally {
      await db.close();
    }
  }, 20_000);
});
