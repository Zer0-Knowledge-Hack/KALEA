import { describe, expect, it } from 'vitest';
import { DEMO_CORRIDOR_PRICING } from '@kalea/shared';
import { createCoinGeckoRates, type CoinGeckoOptions } from './coingecko.js';

const KEY = 'cg-test-key-not-a-secret';
const T0 = Date.UTC(2026, 11, 12, 12, 0, 0);
const SECONDS = (ms: number) => Math.floor(ms / 1000);

/** A CoinGecko `simple/price` body. Demo values: BR 5.4, MX 18.5. */
const body = (rates: Record<string, unknown>, updatedAt = SECONDS(T0)) => ({
  'usd-coin': { ...rates, last_updated_at: updatedAt },
});

function harness(responses: (() => Promise<Response>)[], options: Partial<CoinGeckoOptions> = {}) {
  let clock = T0;
  const calls: { url: URL; headers: Record<string, string> }[] = [];
  const errors: string[] = [];
  const fetch = (async (url: URL, init?: RequestInit) => {
    calls.push({ url, headers: init?.headers as Record<string, string> });
    const next = responses.shift();
    if (!next) throw new Error('no more responses');
    return next();
  }) as typeof globalThis.fetch;
  const rates = createCoinGeckoRates({
    apiKey: KEY,
    plan: 'demo',
    pricing: DEMO_CORRIDOR_PRICING,
    fetch,
    now: () => clock,
    onError: (m) => errors.push(m),
    ...options,
  });
  return {
    rates,
    calls,
    errors,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const ok = (b: unknown) => async () => Response.json(b);
const live = { brl: 5.75, mxn: 19.95 };

describe('createCoinGeckoRates', () => {
  it('serves live BRL and MXN rates with CoinGecko time, and sends the key only in a header', async () => {
    const { rates, calls } = harness([ok(body(live, SECONDS(T0) - 30))]);
    await expect(rates.get('BR')).resolves.toEqual({
      midRate: 5.75,
      source: 'coingecko',
      asOf: new Date((SECONDS(T0) - 30) * 1000).toISOString(),
      degraded: false,
    });
    expect((await rates.get('MX')).midRate).toBe(19.95);
    expect(calls).toHaveLength(1);
    const { url, headers } = calls[0];
    expect(url.origin + url.pathname).toBe('https://api.coingecko.com/api/v3/simple/price');
    expect(url.searchParams.get('ids')).toBe('usd-coin');
    expect(url.searchParams.get('vs_currencies')).toBe('brl,mxn');
    expect(url.searchParams.get('include_last_updated_at')).toBe('true');
    expect(url.toString()).not.toContain(KEY);
    expect(headers['x-cg-demo-api-key']).toBe(KEY);
  });

  it('uses the pro endpoint and header on the pro plan', async () => {
    const { rates, calls } = harness([ok(body(live))], { plan: 'pro' });
    await rates.get('BR');
    expect(calls[0].url.origin).toBe('https://pro-api.coingecko.com');
    expect(calls[0].headers['x-cg-pro-api-key']).toBe(KEY);
    expect(calls[0].headers['x-cg-demo-api-key']).toBeUndefined();
  });

  it('serves uncovered currencies from the demo rate, never degraded, without a request', async () => {
    const { rates, calls } = harness([]);
    await expect(rates.get('BO')).resolves.toEqual({
      midRate: 11.87,
      source: 'demo',
      asOf: new Date(T0).toISOString(),
      degraded: false,
    });
    expect((await rates.get('PE')).degraded).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('rejects a country without configured pricing', async () => {
    const { rates } = harness([]);
    await expect(rates.get('CL')).rejects.toThrow('No reference rate configured for CL');
  });

  it('reuses one request for 60 s and shares it between concurrent callers', async () => {
    const { rates, calls, advance } = harness([ok(body(live)), ok(body(live, SECONDS(T0) + 60))]);
    await Promise.all([rates.get('BR'), rates.get('MX'), rates.get('BR')]);
    expect(calls).toHaveLength(1);
    advance(59_999);
    await rates.get('BR');
    expect(calls).toHaveLength(1);
    advance(1);
    await rates.get('BR');
    expect(calls).toHaveLength(2);
  });

  it('caches a failed request for 60 s, so an outage does not trigger a call per request', async () => {
    const { rates, calls, errors, advance } = harness([
      async () => {
        throw new Error('network down');
      },
      ok(body(live, SECONDS(T0) + 60)),
    ]);
    expect(await rates.get('BR')).toMatchObject({ source: 'demo', midRate: 5.4, degraded: true });
    await rates.get('MX');
    expect(calls).toHaveLength(1);
    expect(errors).toEqual(['CoinGecko reference rates unavailable (network down)']);
    advance(60_000);
    expect(await rates.get('BR')).toMatchObject({ source: 'coingecko', degraded: false });
    expect(calls).toHaveLength(2);
  });

  it('keeps the last accepted rate after a failure until it is 10 minutes old', async () => {
    const down = async () => new Response('busy', { status: 503 });
    const { rates, errors, advance } = harness([ok(body(live)), down, down]);
    await rates.get('BR');
    advance(60_000);
    expect(await rates.get('BR')).toMatchObject({ source: 'coingecko', midRate: 5.75 });
    expect(errors).toEqual(['CoinGecko reference rates unavailable (HTTP 503)']);
    advance(9 * 60_000);
    expect(await rates.get('BR')).toMatchObject({ source: 'coingecko', midRate: 5.75 });
    advance(1);
    expect(await rates.get('BR')).toMatchObject({ source: 'demo', midRate: 5.4, degraded: true });
  });

  it('never replaces an accepted rate with an older one', async () => {
    const { rates, advance } = harness([
      ok(body({ brl: 5.75, mxn: 19.95 }, SECONDS(T0))),
      ok(body({ brl: 5.7, mxn: 19.9 }, SECONDS(T0) - 30)),
    ]);
    await rates.get('BR');
    advance(60_000);
    expect(await rates.get('BR')).toMatchObject({
      midRate: 5.75,
      asOf: new Date(T0).toISOString(),
    });
  });

  it('rejects a rate more than 30% from the demo value and keeps the others', async () => {
    const { rates, errors } = harness([ok(body({ brl: 5.4 * 1.31, mxn: 18.5 * 0.72 }))]);
    expect(await rates.get('BR')).toMatchObject({ source: 'demo', degraded: true });
    expect(await rates.get('MX')).toMatchObject({ source: 'coingecko', midRate: 18.5 * 0.72 });
    expect(errors).toEqual(['CoinGecko BRL rate rejected: more than 30% from the demo rate']);
  });

  it('rejects a last_updated_at older than 10 minutes or in the future', async () => {
    const old = harness([ok(body(live, SECONDS(T0 - 10 * 60_000) - 1))]);
    expect(await old.rates.get('BR')).toMatchObject({ source: 'demo', degraded: true });
    const future = harness([ok(body(live, SECONDS(T0 + 2 * 60_000)))]);
    expect(await future.rates.get('BR')).toMatchObject({ source: 'demo', degraded: true });
    expect(future.errors).toContain('CoinGecko BRL rate rejected: last_updated_at is out of range');
  });

  it('treats missing, non-numeric and non-positive rates as unavailable', async () => {
    const { rates } = harness([ok(body({ brl: '5.7', mxn: 0 }))]);
    expect((await rates.get('BR')).degraded).toBe(true);
    expect((await rates.get('MX')).degraded).toBe(true);
    for (const bad of [{}, { 'usd-coin': null }, body(live, 0), 'text']) {
      const h = harness([ok(bad)]);
      expect((await h.rates.get('BR')).degraded).toBe(true);
    }
  });

  it('gives up after the request timeout', async () => {
    const hang = (_url: URL, init?: RequestInit) =>
      new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('timed out'))),
      );
    const rates = createCoinGeckoRates({
      apiKey: KEY,
      plan: 'demo',
      pricing: DEMO_CORRIDOR_PRICING,
      fetch: hang as typeof globalThis.fetch,
      timeoutMs: 20,
      onError: () => {},
    });
    expect((await rates.get('BR')).degraded).toBe(true);
  });

  it('never logs the key', async () => {
    const { rates, errors } = harness([async () => new Response('', { status: 401 })]);
    await rates.get('BR');
    expect(errors.join('\n')).not.toContain(KEY);
  });
});
