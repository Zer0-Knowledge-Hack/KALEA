import { describe, expect, it } from 'vitest';
import { DEMO_CORRIDOR_PRICING } from '@kalea/shared';
import { YADIO_CURRENCIES, createYadioRates, readYadioRates, type YadioOptions } from './yadio.js';

const T0 = Date.UTC(2026, 11, 27, 21, 20, 0);

/** Values recorded from `GET https://api.yadio.io/exrates/USD` on 2026-12-27. */
const RECORDED = {
  ARS: 1759.990908,
  BOB: 11.866941,
  BRL: 5.716375,
  CLP: 1022.741343,
  COP: 3389.821612,
  CRC: 440.979175,
  CUP: 970,
  DOP: 61.128079,
  GTQ: 7.617884,
  HNL: 27.099031,
  MXN: 19.877582,
  NIO: 36.853324,
  PAB: 1,
  PEN: 3.49694,
  PYG: 6182.291754,
  UYU: 43.567123,
  VES: 1104.121364,
};
const body = (rates: Record<string, unknown> = RECORDED, timestamp: unknown = T0) => ({
  USD: rates,
  BTC: 87_000,
  base: 'USD',
  timestamp,
});
const ok = (b: unknown) => async () => Response.json(b);

function harness(responses: (() => Promise<Response>)[], options: Partial<YadioOptions> = {}) {
  let clock = T0;
  const calls: string[] = [];
  const errors: string[] = [];
  const rates = createYadioRates({
    pricing: DEMO_CORRIDOR_PRICING,
    fetch: (async (url: string | URL) => {
      calls.push(String(url));
      const next = responses.shift();
      if (!next) throw new Error('no more responses');
      return next();
    }) as typeof globalThis.fetch,
    now: () => clock,
    onError: (m) => errors.push(m),
    ...options,
  });
  return { rates, calls, errors, advance: (ms: number) => (clock += ms) };
}

describe('createYadioRates', () => {
  it('serves BOB and PEN with the time of the source, sharing one request for 60 s', async () => {
    const { rates, calls, advance } = harness([ok(body()), ok(body())]);
    const [bo, pe] = await Promise.all([rates.get('BO'), rates.get('PE')]);
    expect(bo).toEqual({
      midRate: 11.866941,
      source: 'yadio',
      asOf: new Date(T0).toISOString(),
      degraded: false,
    });
    expect(pe).toMatchObject({ midRate: 3.49694, source: 'yadio' });
    advance(59_999);
    await rates.get('BO');
    expect(calls).toEqual(['https://api.yadio.io/exrates/USD']);
    advance(1);
    await rates.get('BO');
    expect(calls).toHaveLength(2);
  });

  it('degrades a missing, non-numeric, non-positive or out-of-bound rate, and keeps the others', async () => {
    for (const BOB of [undefined, '11.8', 0, -1, 11.87 * 1.31]) {
      const { rates } = harness([ok(body({ ...RECORDED, BOB }))]);
      expect(await rates.get('BO')).toMatchObject({ source: 'demo', degraded: true });
      expect(await rates.get('PE')).toMatchObject({ source: 'yadio', degraded: false });
    }
  });

  it('degrades on an outage, an unexpected answer or a base other than USD', async () => {
    const down = async () => new Response('busy', { status: 503 });
    const bad = [{}, null, 'text', body(RECORDED, null), { ...body(), base: 'EUR' }];
    for (const response of [down, ...bad.map(ok)]) {
      const { rates, errors } = harness([response]);
      expect(await rates.get('BO')).toMatchObject({ source: 'demo', degraded: true });
      expect(errors).toHaveLength(1);
    }
  });

  it('serves a rate until it is 15 minutes old, since the source updates every 5', async () => {
    const { rates, advance } = harness([ok(body()), ok(body()), ok(body())]);
    await rates.get('BO');
    advance(15 * 60_000);
    expect(await rates.get('BO')).toMatchObject({ source: 'yadio', degraded: false });
    advance(1);
    expect(await rates.get('BO')).toMatchObject({ source: 'demo', degraded: true });
  });
});

describe('readYadioRates', () => {
  it('reads every currency of the list from one answer', async () => {
    const read = await readYadioRates(ok(body()) as typeof globalThis.fetch);
    expect(read.updatedAt).toBe(T0);
    expect([...YADIO_CURRENCIES].sort()).toEqual(Object.keys(RECORDED).sort());
    for (const [currency, rate] of Object.entries(RECORDED))
      expect(read.values[currency]).toBe(rate);
  });
});
