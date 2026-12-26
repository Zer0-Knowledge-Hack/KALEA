import { describe, expect, it, vi } from 'vitest';
import worker from './worker.js';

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
});
