import { REFLECTOR_CURRENCIES, type ReflectorReader } from '@kalea/rates-reflector';
import { COUNTRY_CATALOG, type CorridorPricing, type Country } from '@kalea/shared';
import type { RateSource, ReferenceRate } from './port.js';

export interface ReflectorRateOptions {
  /** Reads local currency per 1 USDC from the Reflector oracles. */
  reader: ReflectorReader;
  pricing: readonly CorridorPricing[];
  now?: () => number;
  /** A reading older than this is rejected. Default 15 minutes, like Yadio. */
  maxAgeMs?: number;
  /** A rate further than this fraction from the demo value is rejected. Default 0.3. */
  maxDeviation?: number;
  /** Receives failures and rejected rates. Default `console.warn`. */
  onError?: (message: string) => void;
}

/** Clock skew tolerated for a feed time slightly ahead of the server clock. */
const FUTURE_SKEW_MS = 60_000;

/**
 * BRL and MXN reference rates from the Reflector oracles on Stellar, through the chain-neutral reader in
 * `packages/rates-reflector`. It uses the same freshness and deviation rules as the other live adapters: a reading
 * is accepted only when it is finite, positive, within `maxDeviation` of the demo value and no older than
 * `maxAgeMs`. A failed or rejected read keeps the last accepted rate until it is `maxAgeMs` old; a covered currency
 * with no acceptable rate is served from the demo value with `degraded: true`, so integrator quotes answer 503.
 */
export function createReflectorRates({
  reader,
  pricing,
  now = Date.now,
  maxAgeMs = 15 * 60_000,
  maxDeviation = 0.3,
  onError = (message) => console.warn(message),
}: ReflectorRateOptions): RateSource {
  const demo = new Map<Country, number>(pricing.map((p) => [p.country, p.midRate]));
  const covered = new Map<string, number>();
  for (const p of pricing) {
    const currency = COUNTRY_CATALOG[p.country].currency;
    if (REFLECTOR_CURRENCIES.has(currency)) covered.set(currency, p.midRate);
  }
  const accepted = new Map<string, { midRate: number; asOf: string }>();

  return {
    async get(country) {
      const demoRate = demo.get(country);
      if (demoRate === undefined) throw new Error(`No reference rate configured for ${country}`);
      const currency = COUNTRY_CATALOG[country].currency;
      const fallback = (degraded: boolean): ReferenceRate => ({
        midRate: demoRate,
        source: 'demo',
        asOf: new Date(now()).toISOString(),
        degraded,
      });
      const demoForCurrency = covered.get(currency);
      if (demoForCurrency === undefined) return fallback(false);

      let reading: { midRate: number; asOf: string } | null = null;
      try {
        reading = await reader.get(currency);
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown error';
        onError(`Reflector reference rates unavailable (${reason})`);
      }
      if (reading === null) {
        onError(`Reflector returned no current ${currency} rate`);
      } else {
        const age = now() - Date.parse(reading.asOf);
        if (
          typeof reading.midRate !== 'number' ||
          !Number.isFinite(reading.midRate) ||
          reading.midRate <= 0
        )
          onError(`Reflector returned no usable ${currency} rate`);
        else if (Math.abs(reading.midRate / demoForCurrency - 1) > maxDeviation)
          onError(
            `Reflector ${currency} rate rejected: more than ${maxDeviation * 100}% from the demo rate`,
          );
        else if (!Number.isFinite(age) || age > maxAgeMs || age < -FUTURE_SKEW_MS)
          onError(`Reflector ${currency} rate rejected: asOf is out of range`);
        else {
          const previous = accepted.get(currency);
          if (!previous || Date.parse(reading.asOf) >= Date.parse(previous.asOf))
            accepted.set(currency, reading);
        }
      }

      const live = accepted.get(currency);
      if (live && now() - Date.parse(live.asOf) <= maxAgeMs)
        return { midRate: live.midRate, source: 'reflector', asOf: live.asOf, degraded: false };
      return fallback(true);
    },
  };
}
