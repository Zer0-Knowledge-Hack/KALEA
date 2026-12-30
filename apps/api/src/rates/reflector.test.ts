import { DEMO_CORRIDOR_PRICING } from '@kalea/shared';
import type { ReflectorReader, ReflectorRate } from '@kalea/rates-reflector';
import { describe, expect, it, vi } from 'vitest';
import { createReflectorRates } from './reflector.js';

const T0 = Date.UTC(2026, 11, 28, 16, 0, 0);
const AS_OF = new Date(T0 - 30_000).toISOString();
/** Values recorded from REFLECTOR_TESTNET on 28 December 2026 around 16:00 UTC. */
const RECORDED: Record<string, ReflectorRate> = {
  BRL: { midRate: 5.649, asOf: AS_OF },
  MXN: { midRate: 19.924, asOf: AS_OF },
};

function harness(
  reader: ReflectorReader,
  options: Partial<Parameters<typeof createReflectorRates>[0]> = {},
) {
  const errors: string[] = [];
  const rates = createReflectorRates({
    reader,
    pricing: DEMO_CORRIDOR_PRICING,
    now: () => T0,
    onError: (message) => errors.push(message),
    ...options,
  });
  return { rates, errors };
}

describe('createReflectorRates', () => {
  it('serves BRL and MXN from Reflector with the time of the older feed', async () => {
    const { rates, errors } = harness({ get: async (c) => RECORDED[c] ?? null });
    await expect(rates.get('BR')).resolves.toEqual({
      midRate: 5.649,
      source: 'reflector',
      asOf: AS_OF,
      degraded: false,
    });
    await expect(rates.get('MX')).resolves.toMatchObject({
      midRate: 19.924,
      source: 'reflector',
      asOf: AS_OF,
      degraded: false,
    });
    expect(errors).toEqual([]);
  });

  it('returns the demo rate without degrading for currencies Reflector does not publish', async () => {
    const get = vi.fn(async () => null);
    const { rates } = harness({ get });
    await expect(rates.get('BO')).resolves.toEqual({
      midRate: 11.87,
      source: 'demo',
      asOf: new Date(T0).toISOString(),
      degraded: false,
    });
    expect(get).not.toHaveBeenCalled();
  });

  it('degrades a covered currency when Reflector is missing, stale or fails', async () => {
    for (const reader of [
      { get: async () => null },
      {
        get: async () => ({ ...RECORDED.BRL!, asOf: new Date(T0 - 15 * 60_000 - 1).toISOString() }),
      },
      {
        get: async () => {
          throw new Error('rpc down');
        },
      },
    ] satisfies ReflectorReader[]) {
      const { rates, errors } = harness(reader);
      await expect(rates.get('BR')).resolves.toMatchObject({
        midRate: 5.4,
        source: 'demo',
        degraded: true,
      });
      expect(errors.length).toBeGreaterThan(0);
    }
  });

  it('rejects a rate more than 30% from the demo value and a future feed', async () => {
    const high = harness({ get: async () => ({ midRate: 5.4 * 1.31, asOf: AS_OF }) });
    expect(await high.rates.get('BR')).toMatchObject({ source: 'demo', degraded: true });
    expect(high.errors).toContain('Reflector BRL rate rejected: more than 30% from the demo rate');
    const future = harness({
      get: async () => ({ midRate: 5.649, asOf: new Date(T0 + 120_000).toISOString() }),
    });
    expect(await future.rates.get('BR')).toMatchObject({ source: 'demo', degraded: true });
    expect(future.errors).toContain('Reflector BRL rate rejected: asOf is out of range');
  });

  it('keeps the last accepted rate after a failure until it is 15 minutes old', async () => {
    let clock = T0;
    let current: ReflectorRate | null = RECORDED.BRL!;
    const { rates, errors } = harness(
      {
        get: async () => current,
      },
      { now: () => clock },
    );
    expect(await rates.get('BR')).toMatchObject({ source: 'reflector', midRate: 5.649 });
    current = null;
    clock = T0 + 60_000;
    expect(await rates.get('BR')).toMatchObject({ source: 'reflector', midRate: 5.649 });
    expect(errors).toContain('Reflector returned no current BRL rate');
    clock = T0 + 15 * 60_000 + 1;
    expect(await rates.get('BR')).toMatchObject({ source: 'demo', degraded: true });
  });

  it('never replaces a newer accepted rate with an older reading', async () => {
    let clock = T0;
    let asOf = AS_OF;
    const { rates } = harness(
      { get: async () => ({ midRate: 5.649, asOf }) },
      { now: () => clock },
    );
    await rates.get('BR');
    asOf = new Date(T0 - 60_000).toISOString();
    clock = T0 + 1_000;
    expect(await rates.get('BR')).toMatchObject({ asOf: AS_OF });
  });

  it('rejects a country without configured pricing', async () => {
    const { rates } = harness({ get: async () => null });
    await expect(rates.get('CL')).rejects.toThrow('No reference rate configured for CL');
  });
});
