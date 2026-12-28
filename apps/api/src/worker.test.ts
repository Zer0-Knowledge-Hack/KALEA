import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SettlementSyncOptions } from './settlement-sync.js';
import worker from './worker.js';

// Covered in worker.scheduled.test.ts: here nothing listens on the database.
const timeouts = vi.hoisted(() => vi.fn(async () => ({ failed: [] as string[] })));
vi.mock('./timeouts.js', () => ({
  runOrderTimeouts: timeouts,
  createPgTimeoutClaimStore: () => ({}),
}));

// Nothing listens here, so a request that reaches the database fails instead of answering.
const HYPERDRIVE = { connectionString: 'postgres://postgres:postgres@127.0.0.1:1/postgres' };
const ctx = { waitUntil: () => {} };
const request = (path: string) =>
  new Request(`https://api.test${path}`, { headers: { 'CF-Connecting-IP': '203.0.113.7' } });

describe('Worker entry', () => {
  it('answers 429 before touching the database once the client is over the limit', async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const env = { HYPERDRIVE, LIMITER: { limit }, WEB_ORIGIN: 'https://web.test' };
    const res = await worker.fetch(request('/v1/balance'), env, ctx);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('60');
    // Without it the website could not read the error from another origin.
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://web.test');
    expect(await res.json()).toEqual({
      error: { code: 'rate_limited', message: 'Too many requests, try again later' },
    });
    expect(limit).toHaveBeenCalledWith({ key: '203.0.113.7' });
  });

  it('serves a request within the limit', async () => {
    const limit = async () => ({ success: true });
    const res = await worker.fetch(request('/health'), { HYPERDRIVE, LIMITER: { limit } }, ctx);
    expect(res.status).toBe(200);
  });

  describe('scheduled', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });
    const env = { HYPERDRIVE, LIMITER: { limit: async () => ({ success: true }) } };

    it('runs only the timeouts without an escrow contract', async () => {
      await expect(worker.scheduled({ scheduledTime: 0 }, env)).resolves.toBeUndefined();
      expect(timeouts).toHaveBeenCalledTimes(1);
      expect(timeouts.mock.calls[0]).not.toHaveProperty('0.escrows');
    });

    it('checks the open orders every tenth minute, within the limits of a run', async () => {
      const sync = vi.fn(async () => {});
      vi.doMock('./settlement-live.js', async (original) => ({
        ...(await original<typeof import('./settlement-live.js')>()),
        liveSettlementSync: () => sync,
        liveEscrowLookup: () => undefined,
        liveTimeoutActions: () => undefined,
      }));
      vi.resetModules();
      const configured = (await import('./worker.js')).default;
      vi.doUnmock('./settlement-live.js');
      for (const minute of [10, 11, 19, 20])
        await configured.scheduled({ scheduledTime: minute * 60_000 + 500 }, env);
      const calls = sync.mock.calls as unknown as [SettlementSyncOptions][];
      expect(calls.map(([options]) => options.reconcile)).toEqual([true, false, false, true]);
      for (const [options] of calls)
        expect(options).toMatchObject({ limit: 15, signal: expect.any(AbortSignal) });
    }, 30_000);

    it('leaves part of the request limit to the timeouts it submits', async () => {
      const sync = vi.fn(async () => {});
      vi.doMock('./settlement-live.js', async (original) => ({
        ...(await original<typeof import('./settlement-live.js')>()),
        liveSettlementSync: () => sync,
        liveEscrowLookup: () => undefined,
        liveTimeoutActions: () => ({}),
      }));
      vi.resetModules();
      const configured = (await import('./worker.js')).default;
      vi.doUnmock('./settlement-live.js');
      await configured.scheduled({ scheduledTime: 0 }, env);
      expect(sync).toHaveBeenCalledWith(expect.objectContaining({ limit: 8 }));
    }, 30_000);

    it('fails when the pass fails, so that Cloudflare marks the run as an error', async () => {
      vi.stubEnv('ESCROW_CONTRACT_ID', 'CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH');
      vi.resetModules();
      const configured = (await import('./worker.js')).default;
      await expect(configured.scheduled({ scheduledTime: 0 }, env)).rejects.toThrow();
    }, 30_000);
  });
});
