import { DEMO_CORRIDOR_PRICING } from '@kalea/shared';
import { describe, expect, it, vi } from 'vitest';
import { createCrossCheckedRates, type CrossCheckReader } from './cross-check.js';
import type { RateSource, ReferenceRate } from './port.js';

const AS_OF = '2026-12-20T00:45:00.000Z';
const live = (midRate: number, over: Partial<ReferenceRate> = {}): RateSource => ({
  get: async () => ({ midRate, source: 'coingecko', asOf: AS_OF, degraded: false, ...over }),
});
const reflector = (rates: Record<string, number | null>): CrossCheckReader => ({
  get: async (currency) => {
    const midRate = rates[currency];
    return midRate == null ? null : { midRate, asOf: AS_OF };
  },
});

describe('createCrossCheckedRates', () => {
  it('serves the primary rate marked as cross-checked when Reflector agrees within the bound', async () => {
    const rates = createCrossCheckedRates(live(5.68), reflector({ BRL: 5.671 }), {
      maxDivergence: 0.02,
      pricing: DEMO_CORRIDOR_PRICING,
    });
    expect(await rates.get('BR')).toEqual({
      midRate: 5.68,
      source: 'coingecko',
      asOf: AS_OF,
      degraded: false,
      checkedBy: 'reflector',
    });
  });

  it('serves the demo value, degraded, when the two sources diverge beyond the bound', async () => {
    const onDivergence = vi.fn();
    const rates = createCrossCheckedRates(live(6.0), reflector({ BRL: 5.671 }), {
      maxDivergence: 0.02,
      pricing: DEMO_CORRIDOR_PRICING,
      now: () => Date.parse(AS_OF),
      onDivergence,
    });
    const demoRate = DEMO_CORRIDOR_PRICING.find((p) => p.country === 'BR')!.midRate;
    expect(await rates.get('BR')).toEqual({
      midRate: demoRate,
      source: 'demo',
      asOf: AS_OF,
      degraded: true,
    });
    await rates.get('BR');
    expect(onDivergence).toHaveBeenCalledTimes(1); // once per Reflector reading, not per request
    expect(onDivergence).toHaveBeenCalledWith('BRL', 6.0, 5.671);
  });

  it('serves the primary rate unchecked when Reflector has no fresh rate', async () => {
    const rates = createCrossCheckedRates(live(20.11), reflector({ MXN: null }), {
      maxDivergence: 0.02,
      pricing: DEMO_CORRIDOR_PRICING,
    });
    const rate = await rates.get('MX');
    expect(rate).toMatchObject({ midRate: 20.11, degraded: false });
    expect(rate.checkedBy).toBeUndefined();
  });

  it('leaves demo and already degraded rates untouched, without reading Reflector', async () => {
    const get = vi.fn(async () => ({ midRate: 1, asOf: AS_OF }));
    const demo = createCrossCheckedRates(
      live(6.96, { source: 'demo' }),
      { get },
      { maxDivergence: 0.02, pricing: DEMO_CORRIDOR_PRICING },
    );
    expect(await demo.get('BO')).toMatchObject({ source: 'demo', degraded: false });
    const down = createCrossCheckedRates(
      live(5.68, { degraded: true }),
      { get },
      { maxDivergence: 0.02, pricing: DEMO_CORRIDOR_PRICING },
    );
    expect(await down.get('BR')).toMatchObject({ degraded: true });
    expect(get).not.toHaveBeenCalled();
  });

  it('checks Reflector rates against Yadio and reports checkedBy: yadio', async () => {
    const reflectorPrimary: RateSource = {
      get: async () => ({
        midRate: 5.649,
        source: 'reflector',
        asOf: AS_OF,
        degraded: false,
      }),
    };
    const rates = createCrossCheckedRates(
      reflectorPrimary,
      { get: async (currency) => (currency === 'BRL' ? { midRate: 5.693, asOf: AS_OF } : null) },
      { maxDivergence: 0.02, pricing: DEMO_CORRIDOR_PRICING, checkedBy: 'yadio' },
    );
    expect(await rates.get('BR')).toEqual({
      midRate: 5.649,
      source: 'reflector',
      asOf: AS_OF,
      degraded: false,
      checkedBy: 'yadio',
    });
    const unchecked = await rates.get('MX');
    expect(unchecked).toMatchObject({ source: 'reflector', midRate: 5.649, degraded: false });
    expect(unchecked.checkedBy).toBeUndefined();
  });

  it('degrades when Reflector and Yadio differ beyond the bound', async () => {
    const onDivergence = vi.fn();
    const rates = createCrossCheckedRates(
      {
        get: async () => ({
          midRate: 5.649,
          source: 'reflector',
          asOf: AS_OF,
          degraded: false,
        }),
      },
      { get: async () => ({ midRate: 5.9, asOf: AS_OF }) },
      {
        maxDivergence: 0.02,
        pricing: DEMO_CORRIDOR_PRICING,
        checkedBy: 'yadio',
        now: () => Date.parse(AS_OF),
        onDivergence,
      },
    );
    expect(await rates.get('BR')).toMatchObject({ source: 'demo', degraded: true });
    expect(onDivergence).toHaveBeenCalledWith('BRL', 5.649, 5.9);
  });

  it('rejects a bound outside (0, 1)', () => {
    expect(() =>
      createCrossCheckedRates(live(1), reflector({}), {
        maxDivergence: 0,
        pricing: DEMO_CORRIDOR_PRICING,
      }),
    ).toThrow();
    expect(() =>
      createCrossCheckedRates(live(1), reflector({}), {
        maxDivergence: 1,
        pricing: DEMO_CORRIDOR_PRICING,
      }),
    ).toThrow();
  });
});
