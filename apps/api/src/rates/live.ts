import {
  DEMO_CORRIDOR_PRICING,
  COUNTRY_CATALOG,
  type CorridorPricing,
  type Country,
} from '@kalea/shared';
import {
  REFLECTOR_TESTNET,
  createReflectorReader,
  sorobanLastPrice,
  type ReflectorReader,
} from '@kalea/rates-reflector';
import { env } from '../env.js';
import { createRatesByCurrency } from './by-currency.js';
import { createCrossCheckedRates, type CrossCheckReader } from './cross-check.js';
import type { RateSource } from './port.js';
import { createReflectorRates } from './reflector.js';
import { createStaticRates } from './static.js';
import { createYadioRates } from './yadio.js';

export interface LiveRatesConfig {
  pricing: readonly CorridorPricing[];
  /** Reads BRL and MXN from Reflector, with the maximum accepted divergence against Yadio. */
  reflector?: { reader: ReflectorReader; maxDivergence: number } | undefined;
  yadio?: RateSource | undefined;
  now?: () => number;
  onError?: (message: string) => void;
}

/** Serves the Yadio rate for a currency when it is fresh and accepted, as a cross-check source. */
function yadioCrossCheck(yadio: RateSource): CrossCheckReader {
  return {
    async get(currency) {
      const country = (Object.keys(COUNTRY_CATALOG) as Country[]).find(
        (candidate) => COUNTRY_CATALOG[candidate].currency === currency,
      );
      if (!country) return null;
      const rate = await yadio.get(country);
      if (rate.source !== 'yadio' || rate.degraded) return null;
      return { midRate: rate.midRate, asOf: rate.asOf };
    },
  };
}

/**
 * Composes the live sources: BRL and MXN from Reflector, cross-checked against Yadio within the bound; every other
 * currency, including BOB and PEN, from Yadio. A source that is off falls back to the demo value for its
 * currencies only. Pricing is the same on every settlement network (ADR 0001).
 */
export function createLiveRates({
  pricing,
  reflector,
  yadio,
  now,
  onError,
}: LiveRatesConfig): RateSource | undefined {
  if (!reflector && !yadio) return undefined;
  const reflectorBase = reflector
    ? createReflectorRates({
        reader: reflector.reader,
        pricing,
        ...(now ? { now } : {}),
        ...(onError ? { onError } : {}),
      })
    : undefined;
  const reflectorSource =
    reflectorBase && yadio
      ? createCrossCheckedRates(reflectorBase, yadioCrossCheck(yadio), {
          maxDivergence: reflector!.maxDivergence,
          pricing,
          checkedBy: 'yadio',
          ...(now ? { now } : {}),
        })
      : reflectorBase;
  return createRatesByCurrency({
    reflector: reflectorSource,
    yadio,
    demo: createStaticRates(pricing, now),
  });
}

/** The composition root: only here does the API pick its live sources. */
export function liveRates(): RateSource | undefined {
  const pricing = DEMO_CORRIDOR_PRICING;
  const reflector = env.reflector
    ? {
        maxDivergence: env.reflector.maxDivergence,
        reader: createReflectorReader({
          ...REFLECTOR_TESTNET,
          lastPrice: sorobanLastPrice({ ...REFLECTOR_TESTNET, rpcUrl: env.reflector.rpcUrl }),
        }),
      }
    : undefined;
  const yadio = env.yadio ? createYadioRates({ pricing }) : undefined;
  return createLiveRates({ pricing, reflector, yadio });
}
