import { DEMO_CORRIDOR_PRICING, type Country } from '@kalea/shared';
import type { ReflectorReader, ReflectorRate } from '@kalea/rates-reflector';
import { describe, expect, it } from 'vitest';
import { createLiveRates } from './live.js';
import type { RateSource } from './port.js';

const T0 = Date.UTC(2026, 11, 28, 16, 0, 0);
const AS_OF = new Date(T0 - 30_000).toISOString();
const RECORDED: Record<string, ReflectorRate> = {
  BRL: { midRate: 5.649, asOf: AS_OF },
  MXN: { midRate: 19.924, asOf: AS_OF },
};
const YADIO: Record<Country, number | undefined> = {
  BO: 11.866941,
  BR: 5.693,
  PE: 3.49694,
  MX: 19.914,
  AR: 1759.990908,
  CL: 1022.741343,
  CO: 3389.821612,
  EC: undefined,
};
const yadioSource = (
  rates: Partial<Record<Country, number | null>> = YADIO as Partial<Record<Country, number>>,
): RateSource => ({
  get: async (country) => {
    const midRate = rates[country];
    return typeof midRate === 'number'
      ? { midRate, source: 'yadio', asOf: AS_OF, degraded: false }
      : { midRate: 1, source: 'demo', asOf: AS_OF, degraded: true };
  },
});
const reflectorReader = (
  rates: Record<string, ReflectorRate | null> = RECORDED,
): ReflectorReader => ({
  get: async (currency) => rates[currency] ?? null,
});

const live = (options: Partial<Parameters<typeof createLiveRates>[0]> = {}) =>
  createLiveRates({
    pricing: DEMO_CORRIDOR_PRICING,
    reflector: { reader: reflectorReader(), maxDivergence: 0.02 },
    yadio: yadioSource(),
    now: () => T0,
    onError: () => {},
    ...options,
  })!;

describe('createLiveRates', () => {
  it('prices BRL and MXN from Reflector, checked by Yadio, and BOB/PEN from Yadio', async () => {
    const rates = live();
    await expect(rates.get('BR')).resolves.toEqual({
      midRate: 5.649,
      source: 'reflector',
      asOf: AS_OF,
      degraded: false,
      checkedBy: 'yadio',
    });
    await expect(rates.get('MX')).resolves.toMatchObject({
      midRate: 19.924,
      source: 'reflector',
      checkedBy: 'yadio',
    });
    await expect(rates.get('BO')).resolves.toMatchObject({ source: 'yadio', degraded: false });
    await expect(rates.get('PE')).resolves.toMatchObject({ source: 'yadio', degraded: false });
  });

  it('still prices BRL and MXN unchecked when Yadio fails', async () => {
    const rates = live({ yadio: yadioSource({}) });
    const br = await rates.get('BR');
    expect(br).toMatchObject({ midRate: 5.649, source: 'reflector', degraded: false });
    expect(br.checkedBy).toBeUndefined();
  });

  it('degrades a corridor when Reflector and Yadio diverge beyond 2%', async () => {
    const rates = live({ yadio: yadioSource({ ...YADIO, BR: 5.9 } as never) });
    expect(await rates.get('BR')).toMatchObject({ source: 'demo', degraded: true });
    expect(await rates.get('MX')).toMatchObject({
      source: 'reflector',
      checkedBy: 'yadio',
      degraded: false,
    });
  });

  it('degrades BRL and MXN when Reflector is missing or stale, never pricing them on demo', async () => {
    const rates = live({ reflector: { reader: reflectorReader({}), maxDivergence: 0.02 } });
    expect(await rates.get('BR')).toMatchObject({ source: 'demo', degraded: true });
    expect(await rates.get('MX')).toMatchObject({ source: 'demo', degraded: true });
    expect(await rates.get('BO')).toMatchObject({ source: 'yadio', degraded: false });
  });

  it('returns undefined only when both live sources are off', () => {
    expect(createLiveRates({ pricing: DEMO_CORRIDOR_PRICING })).toBeUndefined();
    expect(live({ yadio: undefined }).get).toBeTypeOf('function');
    expect(live({ reflector: undefined }).get).toBeTypeOf('function');
  });
});
