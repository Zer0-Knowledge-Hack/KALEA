import { SEEDED } from './test-helpers.js';
import { fileURLToPath } from 'node:url';
import { unstable_readConfig } from 'wrangler';
import { PGlite } from '@electric-sql/pglite';
import { DEMO_INTEGRATORS, DEMO_MERCHANTS, type Order } from '@kalea/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Database, Sql } from './persistence/database.js';
import { createPostgresPersistence } from './persistence/postgres.js';
import { applyTransition } from './lifecycle.js';
import worker from './worker.js';

const readConfig = (): { triggers: { crons: string[] } } =>
  unstable_readConfig({
    config: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)),
  }) as any;

/** What the watched network answers. */
const network = vi.hoisted(() => ({
  sync: (async () => {}) as () => Promise<void>,
  escrow: null as { ref: { escrowId: string } } | null,
  expired: [] as string[],
  sent: [] as string[],
}));

vi.mock('./webhook-send.js', () => ({
  fetchSender:
    () =>
    async ({ url }: { url: string }) => {
      network.sent.push(url);
      return 200;
    },
}));

vi.mock('./settlement-live.js', async (original) => ({
  ...(await original<typeof import('./settlement-live.js')>()),
  liveSettlementSync: () => () => network.sync(),
  liveEscrowLookup: () => ({
    chain: 'stellar:testnet',
    findEscrow: async () => network.escrow,
  }),
  liveTimeoutActions: () => ({
    handles: () => true,
    submitExpire: async ({ id }: { id: string }) => {
      network.expired.push(id);
    },
    submitDispute: async () => {},
  }),
}));

// A configured fee sponsor, so the cron also checks its balance on Horizon.
vi.mock('./env.js', async (original) => {
  const { env } = await original<typeof import('./env.js')>();
  const { createStellarKeypair } = await import('@kalea/chain-stellar');
  return {
    env: {
      ...env,
      escrow: {
        chain: 'stellar:testnet',
        contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM',
        rpcUrl: 'https://rpc.invalid',
      },
      feeSponsorSecret: createStellarKeypair().secret,
    },
  };
});

const horizon = vi.fn<typeof fetch>();
const balance = (xlm: string) => async () =>
  Response.json({ balances: [{ asset_type: 'native', balance: xlm }] });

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
const scheduled = (scheduledTime: number) => worker.scheduled({ scheduledTime }, env);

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
    horizon.mockImplementation(balance('100'));
    vi.stubGlobal('fetch', horizon);
    persistence = await createPostgresPersistence(database);
    await persistence.seed({
      integrators: DEMO_INTEGRATORS,
      merchants: DEMO_MERCHANTS,
      integratorKeys: [],
      merchantAccounts: [],
    });
  }, 30_000);
  afterAll(() => {
    vi.unstubAllGlobals();
    return raw.close();
  });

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

  const accounts = {
    endUserAccount:
      'stellar:testnet:GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ' as const,
    merchantAccount:
      'stellar:testnet:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' as const,
  };

  it('reads the events before the timeouts, so a lock already on the network is kept', async () => {
    await persistence.orders.save({ ...order('ord_e'), ...accounts }, SEEDED);
    // The event of a lock made at 4:50.
    network.sync = async () => {
      const locked = (await persistence.orders.get('ord_e'))!;
      await persistence.orders.save(
        { ...locked, status: 'escrow_locked', escrowId: 'CC:1' },
        SEEDED,
      );
    };

    await scheduled(T0 + 300_000);
    expect((await persistence.orders.get('ord_e'))?.status).toBe('escrow_locked');
  });

  it('keeps an order whose lock event was lost', async () => {
    await persistence.orders.save({ ...order('ord_f'), ...accounts }, SEEDED);
    network.sync = async () => {};
    network.escrow = { ref: { escrowId: 'CC:2' } };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await scheduled(T0 + 300_000);
    expect((await persistence.orders.get('ord_f'))?.status).toBe('created');

    network.escrow = null;
    await scheduled(T0 + 360_000);
    expect((await persistence.orders.get('ord_f'))?.status).toBe('expired');
    warn.mockRestore();
  });

  it('submits expire once for a locked order past its payment deadline', async () => {
    await persistence.orders.save(
      {
        ...order('ord_h'),
        ...accounts,
        status: 'escrow_locked',
        escrowId: 'CC:3',
        paymentDeadline: new Date(T0 + 600_000).toISOString(),
      },
      SEEDED,
    );
    network.sync = async () => {};

    await scheduled(T0 + 600_000);
    await scheduled(T0 + 660_000);
    expect(network.expired).toEqual(['ord_h']);
  });

  it('delivers the webhooks in their own trigger, which does nothing else', async () => {
    const { crons } = readConfig().triggers;
    expect(crons).toHaveLength(2);
    const locked = (await persistence.orders.get('ord_e'))!;
    await persistence.webhooks.setEndpoint('int_wallet', {
      url: 'https://a.example',
      secret: 'whsec_',
    });
    await persistence.transaction((repos) =>
      applyTransition(repos, locked, 'cancelled', T0, SEEDED),
    );
    network.sync = async () => {
      throw new Error('not in this trigger');
    };

    await worker.scheduled({ scheduledTime: T0, cron: crons[1]! }, env);
    expect(network.sent).toEqual(['https://a.example']);
    network.sync = async () => {};
    await worker.scheduled({ scheduledTime: T0, cron: crons[0]! }, env);
    expect(network.sent).toHaveLength(1);
  });

  it('expires no order of the network when its events cannot be read', async () => {
    await persistence.orders.save({ ...order('ord_g'), ...accounts }, SEEDED);
    network.sync = async () => {
      throw new Error('RPC down');
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(scheduled(T0 + 300_000)).rejects.toThrow('RPC down');
    expect((await persistence.orders.get('ord_g'))?.status).toBe('created');

    // A pass stopped by its signal resolves, and counts as not read.
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    network.sync = async () => {};
    await scheduled(T0 + 360_000);
    expect((await persistence.orders.get('ord_g'))?.status).toBe('created');
    timeout.mockRestore();
    warn.mockRestore();
  });

  it('warns when the fee sponsor balance is low, only on every tenth run', async () => {
    horizon.mockClear();
    horizon.mockImplementation(balance('1'));
    network.sync = async () => {};
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    for (let minute = 1; minute < 10; minute++) await scheduled(T0 + minute * 60_000);
    expect(horizon).not.toHaveBeenCalled();

    await scheduled(T0 + 600_000);
    expect(horizon).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      'Fee sponsor balance is low:',
      expect.objectContaining({ balanceXlm: 1, low: true }),
    );
    horizon.mockImplementation(balance('100'));
    warn.mockRestore();
  });

  it('applies the order timeouts when Horizon fails', async () => {
    await persistence.orders.save(order('ord_i'), SEEDED);
    horizon.mockRejectedValueOnce(new Error('Horizon down'));
    network.sync = async () => {};
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await scheduled(T0 + 600_000);
    expect((await persistence.orders.get('ord_i'))?.status).toBe('expired');
    expect(warn).toHaveBeenCalledWith('Fee sponsor balance check failed:', expect.any(Error));
    warn.mockRestore();
  });
});
