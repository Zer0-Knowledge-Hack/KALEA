import { SEEDED } from './test-helpers.js';
import { PGlite } from '@electric-sql/pglite';
import { DEMO_INTEGRATORS, DEMO_MERCHANTS, type Order } from '@kalea/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Database, Sql } from './persistence/database.js';
import { createPostgresPersistence } from './persistence/postgres.js';
import worker from './worker.js';

const raw = new PGlite();
const toSql = (client: Pick<PGlite, 'query'>): Sql => ({
  query: (text, params) => client.query<any>(text, params),
});
const state = { failWrites: false, closed: 0 };
const database: Database = {
  ...toSql(raw),
  transaction: (work) =>
    state.failWrites
      ? Promise.reject(new Error('database down'))
      : (raw.transaction((tx) => work(toSql(tx as unknown as PGlite))) as any),
  close: async () => {
    state.closed += 1;
  },
};

vi.mock('./persistence/database.js', async (original) => ({
  ...(await original<object>()),
  createPgDatabase: () => database,
}));

const T0 = Date.parse('2026-12-26T12:00:00.000Z');
const env = {
  HYPERDRIVE: { connectionString: 'postgres://unused' },
  LIMITER: { limit: async () => ({ success: true }) },
};
const ctx = { waitUntil: () => {} };
const scheduled = (scheduledTime: number) =>
  worker.scheduled({ cron: '* * * * *', scheduledTime }, env, ctx);

const order = (id: string): Order => ({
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
  paymentDeadline: null,
  escrowId: null,
  status: 'created',
  createdAt: new Date(T0).toISOString(),
  updatedAt: new Date(T0).toISOString(),
});

describe('Worker scheduled handler', () => {
  let persistence: Awaited<ReturnType<typeof createPostgresPersistence>>;

  beforeAll(async () => {
    persistence = await createPostgresPersistence(database);
    await persistence.seed({
      integrators: DEMO_INTEGRATORS,
      merchants: DEMO_MERCHANTS,
      integratorKeys: [],
      merchantAccounts: [],
    });
  }, 30_000);
  afterAll(() => raw.close());

  it('expires an overdue created order at the scheduled time and closes the database', async () => {
    await persistence.orders.save(order('ord_c'), SEEDED);

    await scheduled(T0 + 299_999);
    expect((await persistence.orders.get('ord_c'))?.status).toBe('created');
    await scheduled(T0 + 300_000);
    expect((await persistence.orders.get('ord_c'))?.status).toBe('expired');
    expect(state.closed).toBe(2);
  });

  it('fails the invocation when an order could not be processed', async () => {
    await persistence.orders.save(order('ord_d'), SEEDED);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    state.failWrites = true;

    await expect(scheduled(T0 + 300_000)).rejects.toThrow('ord_d');
    expect(state.closed).toBe(3);

    state.failWrites = false;
    warn.mockRestore();
  });
});
