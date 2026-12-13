import type { CorridorPricing } from '@kalea/shared';
import type { RateSource } from './port.js';

/**
 * Serves each corridor's configured `midRate` (today's behavior). These are demo values, not market quotes, so
 * they are labelled `demo`; they are never `degraded`, because no live rate was expected.
 */
export function createStaticRates(
  pricing: readonly CorridorPricing[],
  now: () => number = Date.now,
): RateSource {
  return {
    async get(country) {
      const corridor = pricing.find((p) => p.country === country);
      if (!corridor) throw new Error(`No reference rate configured for ${country}`);
      return {
        midRate: corridor.midRate,
        source: 'demo',
        asOf: new Date(now()).toISOString(),
        degraded: false,
      };
    },
  };
}
