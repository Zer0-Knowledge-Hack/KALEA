import { COUNTRY_CATALOG, type CorridorPricing, type RateCheckedBy } from '@kalea/shared';
import type { RateSource } from './port.js';

/** A second, independent reference rate for a fiat currency, in local units per 1 USDC; null if none is fresh. */
export interface CrossCheckReader {
  get(currency: string): Promise<{ midRate: number; asOf: string } | null>;
}

export interface CrossCheckOptions {
  /** Largest accepted relative difference between the two sources, for example 0.02 for 2%. */
  maxDivergence: number;
  /** Demo values served, degraded, when the sources diverge (like a live adapter's fallback). */
  pricing: readonly CorridorPricing[];
  /** Value reported in `checkedBy` when the second source agrees. Default `reflector`. */
  checkedBy?: RateCheckedBy;
  /** Name of the second source in the warning. Defaults to the capitalized `checkedBy`. */
  checkName?: string;
  now?: () => number;
  /** Called once per diverging reading, not once per request. */
  onDivergence?: (currency: string, primary: number, check: number) => void;
}

/**
 * Wraps a live rate source with a second source. It applies to every quote, whatever network the order settles on:
 * pricing is the same on every network (ADR 0001).
 *
 * - Within the bound, the primary rate is served with `checkedBy`.
 * - Beyond the bound, the corridor's demo value is served `degraded`, so integrator quotes answer
 *   `503 reference_rate_unavailable` and the public demo never shows the rejected rate as a live one.
 * - Without a fresh second rate, the primary rate is served unchecked: the second source never blocks a quote.
 * - Demo and already degraded rates pass through untouched.
 */
export function createCrossCheckedRates(
  primary: RateSource,
  reader: CrossCheckReader,
  options: CrossCheckOptions,
): RateSource {
  const { maxDivergence, pricing } = options;
  if (!(maxDivergence > 0 && maxDivergence < 1))
    throw new RangeError(`maxDivergence must be between 0 and 1, got ${maxDivergence}`);
  const checkedBy = options.checkedBy ?? 'reflector';
  const checkName = options.checkName ?? `${checkedBy[0]!.toUpperCase()}${checkedBy.slice(1)}`;
  const now = options.now ?? Date.now;
  const onDivergence =
    options.onDivergence ??
    ((currency, a, b) =>
      console.warn(
        `Reference rate for ${currency} diverges from ${checkName}: ${a} vs ${b}; corridor degraded.`,
      ));
  const warned = new Map<string, string>();

  return {
    async get(country) {
      const rate = await primary.get(country);
      if (rate.degraded || rate.source === 'demo') return rate;
      const currency = COUNTRY_CATALOG[country].currency;
      const check = await reader.get(currency);
      if (!check || !(check.midRate > 0)) return rate;
      if (Math.abs(rate.midRate - check.midRate) / check.midRate <= maxDivergence)
        return { ...rate, checkedBy };

      if (warned.get(currency) !== check.asOf) {
        warned.set(currency, check.asOf);
        onDivergence(currency, rate.midRate, check.midRate);
      }
      const demo = pricing.find((p) => p.country === country);
      if (!demo) throw new Error(`No reference rate configured for ${country}`);
      return {
        midRate: demo.midRate,
        source: 'demo',
        asOf: new Date(now()).toISOString(),
        degraded: true,
      };
    },
  };
}
