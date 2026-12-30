import { describe, expect, it } from 'vitest';
import type { Country } from '@kalea/shared';
import { createRatesByCurrency } from './by-currency.js';
import type { RateSource, ReferenceRate } from './port.js';

const source = (name: ReferenceRate['source']): RateSource => ({
  get: async () => ({
    midRate: 1,
    source: name,
    asOf: '2026-12-27T21:20:00.000Z',
    degraded: false,
  }),
});
const all = {
  coingecko: source('coingecko'),
  yadio: source('yadio'),
  demo: source('demo'),
};
const sources = async (options: Parameters<typeof createRatesByCurrency>[0]) => {
  const rates = createRatesByCurrency(options);
  const countries: Country[] = ['BR', 'MX', 'BO', 'PE', 'AR'];
  return Promise.all(countries.map(async (c) => (await rates.get(c)).source));
};

describe('createRatesByCurrency', () => {
  it('keeps BRL and MXN on CoinGecko and reads the other currencies from Yadio', async () => {
    expect(await sources(all)).toEqual(['coingecko', 'coingecko', 'yadio', 'yadio', 'yadio']);
  });

  it('serves the demo rate for the currencies of a source that is off, never another source', async () => {
    const { coingecko, yadio, demo } = all;
    expect(await sources({ yadio, demo })).toEqual(['demo', 'demo', 'yadio', 'yadio', 'yadio']);
    expect(await sources({ coingecko, demo })).toEqual([
      'coingecko',
      'coingecko',
      'demo',
      'demo',
      'demo',
    ]);
  });
});
