import { describe, expect, it } from 'vitest';
import { DEMO_CORRIDOR_PRICING } from '@kalea/shared';
import { createStaticRates } from './static.js';

describe('createStaticRates', () => {
  const now = () => Date.UTC(2026, 11, 12, 12, 0, 0);

  it('serves the configured mid rate as a demo rate that is never degraded', async () => {
    const rates = createStaticRates(DEMO_CORRIDOR_PRICING, now);
    for (const p of DEMO_CORRIDOR_PRICING) {
      await expect(rates.get(p.country)).resolves.toEqual({
        midRate: p.midRate,
        source: 'demo',
        asOf: '2026-12-12T12:00:00.000Z',
        degraded: false,
      });
    }
  });

  it('rejects a country without configured pricing', async () => {
    const rates = createStaticRates(
      DEMO_CORRIDOR_PRICING.filter((p) => p.country !== 'BR'),
      now,
    );
    await expect(rates.get('BR')).rejects.toThrow('No reference rate configured for BR');
  });
});
